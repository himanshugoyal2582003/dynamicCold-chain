"""Risk explanation utilities. Model attributions are advisory, not causal."""

from itertools import combinations
import math
from typing import Callable, Sequence

import numpy as np
import torch


DISCLAIMER = "Feature contributions indicate model influence, not causation."

FEATURES = {
    "spoilage_risk": {
        "temperature_deviation_scaled": ("Signed temperature deviation", "normalized", "Check the refrigeration unit and restore the target temperature."),
        "absolute_temperature_deviation_scaled": ("Absolute temperature deviation", "normalized", "Check the refrigeration unit and restore the target temperature."),
        "humidity_scaled": ("Humidity level", "normalized", "Review humidity-control operation and verify the sensor reading."),
        "door_open": ("Door-open indicator", "0/1", "Reduce door-open time and review loading procedures."),
        "speed_scaled": ("Vehicle speed", "normalized", None),
        "temperature_tolerance_scaled": ("Product temperature tolerance", "normalized", None),
        "temperature_tolerance_c": ("Product temperature tolerance", "°C", None),
        "baseline_shelf_life_scaled": ("Configured baseline shelf life", "normalized", None),
        "spoilage_rate_multiplier_scaled": ("Configured product sensitivity", "normalized", None),
        "absolute_temperature_deviation_c": ("Absolute temperature deviation", "°C", "Check the refrigeration unit and restore the target temperature."),
    },
    "insurance_risk_score": {
        "recent_spoilage_risk": ("Recent spoilage-risk signal", "0-1", "Review recent spoilage-risk alerts and resolve outstanding temperature excursions."),
        "temperature_deviation_scaled": ("Temperature deviation", "normalized", "Review temperature excursions and refrigeration performance."),
        "door_open": ("Door-open indicator", "0/1", "Reduce door-open time and review loading procedures."),
        "temperature_excursion": ("Temperature-excursion indicator", "0/1", "Investigate recorded temperature excursions and verify refrigeration controls."),
        "incident_count_scaled": ("Incident history", "normalized", "Review recorded incidents and address unresolved operational issues."),
        "trip_count_scaled": ("Trip history", "normalized", None),
        "months_in_service_scaled": ("Time in service", "normalized", None),
        "temperature_excursion_count": ("Temperature excursions", "count", "Investigate recorded temperature excursions and verify refrigeration controls."),
        "average_temperature_deviation": ("Average temperature deviation", "°C", "Review temperature excursions and refrigeration performance."),
        "door_open_incidents": ("Door-open incidents", "count", "Reduce door-open time and review loading procedures."),
        "incident_count": ("Recorded incidents", "count", "Review recorded incidents and address unresolved operational issues."),
        "trip_count": ("Trip history", "count", None),
        "months_in_service": ("Time in service", "months", None),
        "temperature_excursion_count": ("Temperature excursion count", "count", "Investigate recorded excursions and refrigeration performance."),
        "average_temperature_deviation_c": ("Average temperature deviation", "C", "Review temperature excursions and refrigeration performance."),
        "maximum_temperature_deviation_c": ("Maximum temperature deviation", "C", "Investigate the maximum temperature deviation."),
        "door_open_event_count": ("Door-open events", "count", "Review loading procedures and reduce door-open duration."),
        "prior_operational_incident_count": ("Prior operational incidents", "count", "Review prior operational incidents."),
        "prior_completed_trip_count": ("Prior completed trips", "count", None),
        "vehicle_age_months": ("Vehicle age", "months", None),
        "sensor_observation_count": ("Sensor observation count", "count", None),
        "sensor_missing_rate": ("Missing sensor reading rate", "rate", "Inspect sensor coverage and repair missing telemetry."),
        "sensor_stale_rate": ("Stale sensor reading rate", "rate", "Inspect telemetry freshness and sensor connectivity."),
        "route_risk_score": ("Route risk score", "score", "Review route exposure and transit planning."),
        "shipment_value": ("Insured shipment value", "currency units", None),
        "estimated_transit_hours": ("Estimated transit duration", "hours", "Review transit duration and delivery planning."),
        "maintenance_score": ("Vehicle maintenance score", "score", "Review refrigeration and vehicle maintenance records."),
    },
}


class SpoilageRiskOutput(torch.nn.Module):
    """Single output adapter matching the LSTM risk score and safety guardrails."""

    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, sequence):
        raw_risk = self.model(sequence)[:, 0]
        last = sequence[:, -1, :]
        absolute_deviation = last[:, 1] * 25.0
        tolerance = last[:, 5] * 5.0
        door_open = last[:, 3] >= 0.5
        guardrail = torch.where(
            absolute_deviation > tolerance * 3.0,
            torch.full_like(raw_risk, 0.85),
            torch.where(
                absolute_deviation > tolerance * 2.0,
                torch.full_like(raw_risk, 0.55),
                torch.where(door_open, torch.full_like(raw_risk, 0.35), torch.zeros_like(raw_risk)),
            ),
        )
        return torch.maximum(raw_risk, guardrail).clamp(0.04, 0.99).unsqueeze(-1)


class InsuranceRiskOutput(torch.nn.Module):
    """Maps the trained model's risk head to the API's 5-95 score scale."""

    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, sequence):
        return (5.0 + self.model(sequence)[:, 0] * 90.0).clamp(5.0, 95.0).unsqueeze(-1)


class ExplainabilityService:
    def __init__(self, shap_samples: int = 64):
        self.shap_samples = max(16, min(int(shap_samples), 256))
        self._explainers = {}

    @staticmethod
    def unavailable(model_type: str, explained_output: str, score: float, status="unavailable") -> dict:
        return {
            "status": status,
            "method": None,
            "explainer_type": None,
            "model_type": model_type,
            "explained_output": explained_output,
            "prediction_score": float(score),
            "base_value": None,
            "top_factors": [],
            "top_positive_contributors": [],
            "top_negative_contributors": [],
            "recommended_actions": [],
            "approximate": None,
            "disclaimer": DISCLAIMER,
        }

    def explain_sequence(
        self, model_key: str, output_model: torch.nn.Module, sequence: np.ndarray,
        background: np.ndarray, feature_names: Sequence[str], score: float,
        model_type: str, explained_output: str, unit: str,
    ) -> dict:
        try:
            values = np.asarray(sequence, dtype=np.float32)
            reference = np.asarray(background, dtype=np.float32)
            if values.ndim != 3 or values.shape[0] != 1 or reference.ndim != 3:
                raise ValueError("Expected one sequence and a sequence background")
            if values.shape[2] != len(feature_names) or reference.shape[1:] != values.shape[1:]:
                raise ValueError("Feature order or background shape does not match model input")

            base_value = float(output_model(torch.from_numpy(reference)).detach().mean().item())
            attributions = None
            method = "Feature ablation fallback"
            try:
                import shap

                cache_key = (model_key, id(output_model), reference.tobytes())
                explainer = self._explainers.get(cache_key)
                if explainer is None:
                    explainer = shap.GradientExplainer(output_model, torch.from_numpy(reference))
                    self._explainers[cache_key] = explainer
                raw = explainer.shap_values(torch.from_numpy(values), nsamples=self.shap_samples)
                if isinstance(raw, list):
                    raw = raw[0]
                raw = np.asarray(raw)
                if raw.ndim == 4 and raw.shape[-1] == 1:
                    raw = raw[..., 0]
                if raw.ndim == 3 and raw.shape[0] == 1:
                    raw = raw[0]
                if raw.shape != values.shape[1:]:
                    raise ValueError("SHAP returned unexpected attribution dimensions")
                attributions = raw.sum(axis=0)
                method = "SHAP GradientExplainer"
            except Exception:
                # A single-feature occlusion fallback is explicit and not called SHAP.
                attributions = np.zeros(len(feature_names), dtype=np.float64)
                for index in range(len(feature_names)):
                    occluded = values.copy()
                    occluded[:, :, index] = reference[0, :, index]
                    with torch.no_grad():
                        changed = float(output_model(torch.from_numpy(occluded)).reshape(-1)[0].item())
                    actual = float(output_model(torch.from_numpy(values)).reshape(-1)[0].item())
                    attributions[index] = actual - changed

            feature_values = values[0, -1, :]
            return self._build(
                attributions, feature_values, feature_names, score, base_value,
                model_type, explained_output, unit, method, approximate=True,
            )
        except Exception:
            return self.unavailable(model_type, explained_output, score, status="failed")

    def explain_rule(
        self, model_type: str, explained_output: str, score: float,
        feature_names: Sequence[str], feature_values: Sequence[float],
        baseline: Sequence[float], predict: Callable[[np.ndarray], float], unit: str,
    ) -> dict:
        try:
            values = np.asarray(feature_values, dtype=np.float64)
            reference = np.asarray(baseline, dtype=np.float64)
            if values.ndim != 1 or values.shape != reference.shape or len(values) != len(feature_names):
                raise ValueError("Rule attribution features are not aligned")
            count = len(values)
            base_value = float(predict(reference))
            attributions = np.zeros(count, dtype=np.float64)
            factorial = math.factorial
            for feature in range(count):
                others = [i for i in range(count) if i != feature]
                for size in range(count):
                    weight = factorial(size) * factorial(count - size - 1) / factorial(count)
                    for subset in combinations(others, size):
                        before = reference.copy()
                        after = reference.copy()
                        before[list(subset)] = values[list(subset)]
                        after[list((*subset, feature))] = values[list((*subset, feature))]
                        attributions[feature] += weight * (float(predict(after)) - float(predict(before)))
            return self._build(
                attributions, values, feature_names, score, base_value,
                model_type, explained_output, unit, "Exact Shapley (rule fallback)", approximate=False,
            )
        except Exception:
            return self.unavailable(model_type, explained_output, score, status="failed")

    def explain_tabular(self, predict_fn, values, background, feature_names, score,
                        model_type, explained_output, unit="probability"):
        """Approximate Shapley values for the exact supplied tabular output."""
        try:
            import shap

            inputs = np.asarray(values, dtype=np.float64).reshape(1, -1)
            reference = np.asarray(background, dtype=np.float64)
            if inputs.shape[1] != len(feature_names) or reference.ndim != 2 or reference.shape[1] != inputs.shape[1]:
                raise ValueError("Feature order or background dimensions do not match")
            explainer = shap.Explainer(predict_fn, reference, algorithm="permutation")
            explanation = explainer(inputs, max_evals=max(2 * len(feature_names) + 1, 4 * len(feature_names)))
            contributions = np.asarray(explanation.values, dtype=np.float64).reshape(-1)
            base = float(np.asarray(explanation.base_values, dtype=np.float64).reshape(-1)[0])
            return self._build(
                contributions, inputs[0], feature_names, score, base,
                model_type, explained_output, unit, "SHAP PermutationExplainer", approximate=True,
            )
        except Exception:
            return self.unavailable(model_type, explained_output, score, status="unavailable")

    def _build(self, attributions, values, names, score, base_value,
               model_type, explained_output, default_unit, method, approximate):
        attributions = np.asarray(attributions, dtype=float).reshape(-1)
        values = np.asarray(values, dtype=float).reshape(-1)
        if len(attributions) != len(names) or len(values) != len(names):
            raise ValueError("Attribution features are not aligned")
        maximum = max((abs(v) for v in attributions if math.isfinite(v)), default=0.0)
        factors = []
        for feature, value, contribution in zip(names, values, attributions):
            if not math.isfinite(value) or not math.isfinite(contribution) or abs(contribution) <= 1e-9:
                continue
            meta = FEATURES.get(explained_output, {}).get(feature)
            label, feature_unit, _action = meta or (feature.replace("_", " ").title(), default_unit, None)
            ratio = abs(contribution) / maximum if maximum else 0.0
            level = "high" if ratio >= 0.5 else "medium" if ratio >= 0.2 else "low"
            factors.append({
                "feature": feature,
                "label": label,
                "value": float(value),
                "unit": feature_unit or default_unit,
                "attribution_value": float(contribution),
                "impact": "increases_risk" if contribution > 0 else "decreases_risk",
                "impact_level": level,
            })
            if method.startswith("SHAP "):
                factors[-1]["shap_value"] = float(contribution)
        factors.sort(key=lambda item: abs(item["attribution_value"]), reverse=True)
        positive = [item for item in factors if item["impact"] == "increases_risk"][:5]
        negative = [item for item in factors if item["impact"] == "decreases_risk"][:5]
        actions = []
        for item in positive:
            recommendation = FEATURES.get(explained_output, {}).get(item["feature"], (None, None, None))[2]
            if recommendation and recommendation not in actions:
                actions.append(recommendation)
            if len(actions) == 3:
                break
        if factors and not actions:
            actions.append("Review the contributing factors and follow the operating procedure.")
        return {
            "status": "available",
            "method": method,
            "explainer_type": method,
            "model_type": model_type,
            "explained_output": explained_output,
            "prediction_score": float(score),
            "base_value": float(base_value),
            "top_factors": factors[:5],
            "top_positive_contributors": positive,
            "top_negative_contributors": negative,
            "recommended_actions": actions,
            "approximate": bool(approximate),
            "disclaimer": DISCLAIMER,
        }
