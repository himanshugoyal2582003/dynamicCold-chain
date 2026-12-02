import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import numpy as np

from insurance_features import FEATURE_NAMES, NUMERIC_FEATURES, build_insurance_features
from insurance_model import StructuredInsuranceRiskModel
from insurance_pricing import illustrative_tier, price_from_validated_expected_loss
from train_insurance_xgb import time_group_split, train
from xai import ExplainabilityService


class TestInsuranceFeatures(unittest.TestCase):
    def test_schema_order_and_missingness_indicators(self):
        vector = build_insurance_features({
            "temperature_excursion_count": 3,
            "average_temperature_deviation_c": None,
        })
        self.assertEqual(len(vector), len(FEATURE_NAMES))
        self.assertEqual(vector[0], 3)
        self.assertTrue(np.isnan(vector[1]))
        self.assertEqual(vector[len(NUMERIC_FEATURES)], 0)
        self.assertEqual(vector[len(NUMERIC_FEATURES) + 1], 1)
        self.assertEqual(FEATURE_NAMES[:len(NUMERIC_FEATURES)], NUMERIC_FEATURES)

    def test_non_finite_and_invalid_values_stay_missing_not_zero(self):
        vector = build_insurance_features({"temperature_excursion_count": -1, "sensor_missing_rate": 1.2})
        self.assertTrue(np.isnan(vector[0]))
        self.assertEqual(vector[len(NUMERIC_FEATURES)], 1)
        self.assertTrue(np.isnan(vector[NUMERIC_FEATURES.index("sensor_missing_rate")]))


class TestInsurancePricing(unittest.TestCase):
    def test_demo_tiers_are_configurable_and_bounded(self):
        with patch.dict(os.environ, {
            "INSURANCE_DEMO_LOW_MULTIPLIER": "0.2",
            "INSURANCE_MULTIPLIER_MIN": "0.8",
            "INSURANCE_MULTIPLIER_MAX": "1.2",
        }, clear=False):
            result = illustrative_tier(10)
        self.assertEqual(result["risk_level"], "low")
        self.assertEqual(result["premium_multiplier"], 0.8)

    def test_production_pricing_stays_disabled_without_validated_inputs(self):
        result = price_from_validated_expected_loss(
            calibrated_claim_probability=0.2, conditional_claim_severity=None,
            insured_value=1000, base_premium=100, baseline_expected_loss_rate=0.1,
            model_validated=True, calibration_valid=True, severity_validated=False,
        )
        self.assertEqual(result["status"], "disabled_unvalidated")
        self.assertIsNone(result["estimated_premium"])

    def test_expected_loss_price_formula_and_bounds(self):
        with patch.dict(os.environ, {
            "INSURANCE_MULTIPLIER_MIN": "0.5",
            "INSURANCE_MULTIPLIER_MAX": "1.5",
        }, clear=False):
            result = price_from_validated_expected_loss(
                calibrated_claim_probability=0.2, conditional_claim_severity=500,
                insured_value=1000, base_premium=100, baseline_expected_loss_rate=0.1,
                model_validated=True, calibration_valid=True, severity_validated=True,
            )
        self.assertEqual(result["status"], "validated_expected_loss")
        self.assertAlmostEqual(result["premium_multiplier"], 1.0)
        self.assertAlmostEqual(result["estimated_premium"], 100.0)


class TestInsuranceTrainingAndInference(unittest.TestCase):
    def test_time_split_is_chronological_and_customer_disjoint(self):
        rows = []
        start = datetime(2025, 1, 1, tzinfo=timezone.utc)
        for index in range(100):
            rows.append({
                "shipment_id": f"s-{index}", "customer_id": f"c-{index}",
                "snapshot_at": start + timedelta(days=index),
                "claim_occurred": index % 2,
            })
        train, calibration, validation, test = time_group_split(__import__("pandas").DataFrame(rows))
        self.assertLess(train.snapshot_at.max(), calibration.snapshot_at.min())
        self.assertLess(calibration.snapshot_at.max(), validation.snapshot_at.min())
        self.assertLess(validation.snapshot_at.max(), test.snapshot_at.min())
        self.assertFalse(set(train.customer_id) & set(calibration.customer_id))
        self.assertFalse(set(calibration.customer_id) & set(validation.customer_id))
        self.assertFalse(set(validation.customer_id) & set(test.customer_id))

    def test_time_split_rejects_repeated_shipment_snapshots(self):
        rows = [{
            "shipment_id": f"s-{index}", "customer_id": f"c-{index}",
            "snapshot_at": index, "claim_occurred": index % 2,
        } for index in range(100)]
        rows[-1]["shipment_id"] = rows[0]["shipment_id"]
        with self.assertRaisesRegex(ValueError, "one quote-time snapshot"):
            time_group_split(__import__("pandas").DataFrame(rows))

    def test_candidate_training_requires_explicit_real_data_assertion(self):
        with self.assertRaisesRegex(ValueError, "assert-real-claims-data"):
            train("synthetic.csv", "candidate.joblib", 30, False)

    def test_candidate_metadata_is_never_loaded_for_live_inference(self):
        with tempfile.TemporaryDirectory() as directory:
            artifact = os.path.join(directory, "candidate.joblib")
            with open(artifact + ".metadata.json", "w", encoding="utf-8") as stream:
                json.dump({"validated_for_prediction": False}, stream)
            model = StructuredInsuranceRiskModel(artifact)
            result = model.predict({})
        self.assertEqual(result["status"], "unavailable")
        self.assertIsNone(result["calibrated_claim_probability"])
        self.assertEqual(result["missing_feature_rate"], 1.0)

    def test_approved_metadata_still_requires_explicit_runtime_gate(self):
        with tempfile.TemporaryDirectory() as directory:
            artifact = os.path.join(directory, "candidate.joblib")
            with open(artifact + ".metadata.json", "w", encoding="utf-8") as stream:
                json.dump({
                    "validated_for_prediction": True, "candidate_selected": True,
                    "calibration_status": "approved", "feature_names": list(FEATURE_NAMES),
                }, stream)
            with patch.dict(os.environ, {"INSURANCE_ENABLE_VALIDATED_MODEL": "false"}, clear=False):
                model = StructuredInsuranceRiskModel(artifact)
        self.assertIsNone(model.bundle)
        self.assertIn("deployment is disabled", model.last_error)

    def test_inference_returns_bounded_calibrated_probability_and_monitoring(self):
        class Model:
            def predict_proba(self, features):
                return np.asarray([[0.7, 0.3]])

        class Calibrator:
            def predict_proba(self, logits):
                return np.asarray([[0.6, 0.4]])

        model = StructuredInsuranceRiskModel("unused")
        model.bundle = {"model": Model(), "calibrator": Calibrator(), "feature_names": list(FEATURE_NAMES)}
        model.metadata = {"model_version": "test-v1"}
        result = model.predict({
            "temperature_excursion_count": 2,
            "average_temperature_deviation_c": 1.5,
        })
        self.assertEqual(result["status"], "available")
        self.assertEqual(result["calibrated_claim_probability"], 0.4)
        self.assertEqual(result["uncalibrated_claim_score"], 0.3)
        self.assertEqual(model.monitoring()["inference_count"], 1)
        self.assertEqual(model.monitoring()["feature_statistics"]["temperature_excursion_count"]["mean"], 2.0)
        model.record_claim_outcome(0.4, 1)
        self.assertAlmostEqual(model.monitoring()["running_brier_score"], 0.36)
        with self.assertRaises(ValueError):
            model.record_claim_outcome(0.4, 2)

    def test_structured_model_refuses_prediction_without_core_sensor_history(self):
        model = StructuredInsuranceRiskModel("unused")
        model.bundle = {"model": object(), "calibrator": object(), "feature_names": list(FEATURE_NAMES)}
        model.metadata = {"model_version": "test-v1"}
        result = model.predict({"temperature_excursion_count": 1})
        self.assertEqual(result["status"], "unavailable")
        self.assertIsNone(result["calibrated_claim_probability"])
        self.assertIn("average_temperature_deviation_c", result["error"])

    def test_structured_xai_uses_feature_order_and_risk_direction(self):
        class FakeExplanation:
            values = np.asarray([[0.2, -0.1]])
            base_values = np.asarray([0.3])

        class FakeExplainer:
            def __init__(self, predict_fn, background, algorithm):
                self.predict_fn = predict_fn
                self.background = background
                self.algorithm = algorithm

            def __call__(self, inputs, max_evals):
                return FakeExplanation()

        fake_shap = type("FakeShap", (), {"Explainer": FakeExplainer})
        from unittest.mock import patch as mock_patch
        with mock_patch.dict("sys.modules", {"shap": fake_shap}):
            result = ExplainabilityService().explain_tabular(
                lambda rows: rows[:, 0], [1.0, 2.0], [[0.0, 0.0]],
                ["temperature_excursion_count", "door_open_event_count"],
                0.4, "test-xgb", "calibrated_claim_probability",
            )
        self.assertEqual(result["status"], "available")
        self.assertEqual(result["method"], "SHAP PermutationExplainer")
        self.assertEqual(result["top_factors"][0]["feature"], "temperature_excursion_count")
        self.assertEqual(result["top_factors"][0]["impact"], "increases_risk")
        self.assertEqual(result["top_factors"][1]["impact"], "decreases_risk")


if __name__ == "__main__":
    unittest.main()
