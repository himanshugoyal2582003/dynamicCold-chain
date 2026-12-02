"""Validated-artifact loader and inference boundary for the structured model."""

import json
import math
import os

import joblib
import numpy as np
import pandas as pd

from insurance_features import FEATURE_NAMES, build_insurance_features

CORE_REQUIRED_FEATURES = (
    "temperature_excursion_count",
    "average_temperature_deviation_c",
)


class StructuredInsuranceRiskModel:
    def __init__(self, artifact_path=None):
        self.artifact_path = artifact_path or os.getenv(
            "INSURANCE_XGB_ARTIFACT",
            os.path.join(os.path.dirname(__file__), "artifacts", "insurance_xgb_candidate.joblib"),
        )
        self.bundle = None
        self.metadata = None
        self.inference_count = 0
        self.feature_snapshot_count = 0
        self.missing_feature_counts = {name: 0 for name in FEATURE_NAMES[:len(FEATURE_NAMES) // 2]}
        self.feature_statistics = {
            name: {"count": 0, "mean": 0.0, "min": None, "max": None}
            for name in FEATURE_NAMES[:len(FEATURE_NAMES) // 2]
        }
        self.last_error = None
        self.mean_probability = None
        self.outcome_count = 0
        self.brier_sum = 0.0
        self._load()

    def _load(self):
        metadata_path = self.artifact_path + ".metadata.json"
        try:
            with open(metadata_path, "r", encoding="utf-8") as stream:
                metadata = json.load(stream)
            if metadata.get("validated_for_prediction") is not True:
                self.last_error = "Candidate artifact has not passed independent prediction validation"
                return
            if metadata.get("candidate_selected") is not True:
                self.last_error = "Candidate did not pass the validation comparison against the legacy risk baseline"
                return
            if metadata.get("calibration_status") != "approved":
                self.last_error = "Approved probability calibration metadata is missing"
                return
            if metadata.get("feature_names") != list(FEATURE_NAMES):
                self.last_error = "Artifact feature schema does not match inference schema"
                return
            self.metadata = metadata
            if os.getenv("INSURANCE_ENABLE_VALIDATED_MODEL", "false").strip().lower() != "true":
                self.last_error = "Structured model deployment is disabled pending explicit validation approval"
                return
            bundle = joblib.load(self.artifact_path)
            if bundle.get("feature_names") != list(FEATURE_NAMES):
                self.last_error = "Artifact feature order does not match inference schema"
                return
            self.bundle = bundle
            self.last_error = None
        except FileNotFoundError:
            self.last_error = "No approved structured insurance artifact is installed"
        except Exception as exc:
            self.last_error = f"Structured insurance artifact could not be loaded: {type(exc).__name__}"

    def predict(self, snapshot):
        vector = build_insurance_features(snapshot)
        raw_values = vector[:len(FEATURE_NAMES) // 2]
        missing_mask = np.isnan(raw_values)
        missing_rate = float(missing_mask.mean())
        self.feature_snapshot_count += 1
        for name, missing in zip(self.missing_feature_counts, missing_mask):
            self.missing_feature_counts[name] += int(missing)
        for index, name in enumerate(self.feature_statistics):
            value = float(raw_values[index])
            if not math.isfinite(value):
                continue
            stats = self.feature_statistics[name]
            stats["count"] += 1
            stats["mean"] += (value - stats["mean"]) / stats["count"]
            stats["min"] = value if stats["min"] is None else min(stats["min"], value)
            stats["max"] = value if stats["max"] is None else max(stats["max"], value)
        result = {
            "status": "unavailable",
            "calibrated_claim_probability": None,
            "uncalibrated_claim_score": None,
            "model_version": self.metadata.get("model_version") if self.metadata else None,
            "missing_feature_rate": missing_rate,
            "missing_feature_rates": {
                name: count / self.feature_snapshot_count
                for name, count in self.missing_feature_counts.items()
            },
            "model_type": "xgboost_binary_classifier",
            "error": self.last_error,
        }
        if self.bundle is None:
            return result
        core_missing = [
            name for name in CORE_REQUIRED_FEATURES
            if not np.isfinite(vector[FEATURE_NAMES.index(name)])
        ]
        if core_missing:
            result["error"] = "Required quote-time telemetry features are unavailable: " + ", ".join(core_missing)
            return result
        try:
            model = self.bundle["model"]
            feature_row = pd.DataFrame(vector.reshape(1, -1), columns=FEATURE_NAMES)
            raw = float(model.predict_proba(feature_row)[0, 1])
            calibrator = self.bundle["calibrator"]
            clipped = min(1.0 - 1e-7, max(1e-7, raw))
            logit = math.log(clipped / (1.0 - clipped))
            calibrated = float(calibrator.predict_proba(np.asarray([[logit]]))[0, 1])
            if not math.isfinite(calibrated) or not 0 <= calibrated <= 1:
                raise ValueError("invalid calibrated probability")
            self.inference_count += 1
            self.mean_probability = (
                calibrated if self.mean_probability is None
                else self.mean_probability + (calibrated - self.mean_probability) / self.inference_count
            )
            result.update({
                "status": "available",
                "calibrated_claim_probability": calibrated,
                "uncalibrated_claim_score": raw,
                "error": None,
            })
            self.last_error = None
        except Exception as exc:
            self.last_error = f"Structured inference failed: {type(exc).__name__}"
            result["error"] = self.last_error
        return result

    def record_claim_outcome(self, calibrated_probability, claim_occurred):
        """Accept actual, horizon-mature outcomes for basic Brier drift tracking."""
        probability = float(calibrated_probability)
        if claim_occurred not in (0, 1, False, True):
            raise ValueError("Expected a finite probability and binary matured claim outcome")
        outcome = int(claim_occurred)
        if not math.isfinite(probability) or not 0 <= probability <= 1:
            raise ValueError("Expected a finite probability and binary matured claim outcome")
        self.outcome_count += 1
        self.brier_sum += (probability - outcome) ** 2

    def explain(self, snapshot, explainability, calibrated_probability):
        if self.bundle is None or self.bundle.get("background") is None:
            return None
        vector = build_insurance_features(snapshot)
        model = self.bundle["model"]
        calibrator = self.bundle["calibrator"]

        def predict_calibrated(rows):
            matrix = np.asarray(rows, dtype=np.float32)
            frame = pd.DataFrame(matrix, columns=FEATURE_NAMES)
            raw = np.clip(model.predict_proba(frame)[:, 1], 1e-7, 1 - 1e-7)
            logits = np.log(raw / (1 - raw)).reshape(-1, 1)
            return calibrator.predict_proba(logits)[:, 1]

        return explainability.explain_tabular(
            predict_calibrated, vector, self.bundle["background"], FEATURE_NAMES,
            calibrated_probability, self.metadata.get("model_version", "xgboost"),
            "calibrated_claim_probability", "probability",
        )

    def monitoring(self):
        return {
            "status": "available" if self.bundle is not None else "unavailable",
            "model_version": self.metadata.get("model_version") if self.metadata else None,
            "inference_count": self.inference_count,
            "snapshot_count": self.feature_snapshot_count,
            "missing_feature_rates": {
                name: count / self.feature_snapshot_count if self.feature_snapshot_count else None
                for name, count in self.missing_feature_counts.items()
            },
            "mean_calibrated_probability": self.mean_probability,
            "feature_statistics": self.feature_statistics,
            "matured_claim_outcome_count": self.outcome_count,
            "running_brier_score": self.brier_sum / self.outcome_count if self.outcome_count else None,
            "last_error": self.last_error,
        }
