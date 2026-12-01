from datetime import datetime, timedelta, timezone
import unittest

from prediction_uncertainty import (
    assess_sensor_data_quality,
    estimate_prediction_uncertainty,
)


class TestPredictionUncertainty(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.good_reading = {
            "temperature": 4.0,
            "humidity": 65.0,
            "target_temperature": 4.0,
            "door_open": False,
            "product_type": "Dairy (Pasteurized Milk & Cream)",
            "timestamp": self.now.isoformat(),
            "timestamp_provided": True,
        }

    def assess(self, **overrides):
        return assess_sensor_data_quality(**(self.good_reading | overrides), now=self.now)

    def test_fresh_complete_reading_is_good(self):
        quality = self.assess()
        self.assertEqual(quality["status"], "good")
        self.assertEqual(quality["missing_features"], [])
        self.assertEqual(quality["stale_sensors"], [])
        self.assertEqual(quality["last_valid_reading_age_seconds"], 0)

    def test_stale_sensor_reduces_data_quality_and_lowers_confidence(self):
        quality = self.assess(timestamp=(self.now - timedelta(seconds=420)).isoformat())
        self.assertEqual(quality["status"], "stale")
        self.assertIn("temperature", quality["stale_sensors"])
        result = estimate_prediction_uncertainty(12, "Physics-Q10-Experimental", quality)
        self.assertEqual(result["confidence"], "low")
        self.assertIn("stale", " ".join(result["reasons"]).lower())

    def test_missing_optional_readings_are_not_treated_as_normal(self):
        quality = self.assess(humidity=None, door_open=None)
        self.assertEqual(quality["status"], "degraded")
        self.assertIn("humidity", quality["missing_features"])
        self.assertIn("door_open", quality["missing_features"])

    def test_invalid_sensor_and_timestamp_are_identified(self):
        quality = self.assess(temperature=100, timestamp="not-a-time")
        self.assertEqual(quality["status"], "invalid")
        self.assertIn("temperature", quality["invalid_sensors"])
        self.assertIn("timestamp", quality["invalid_sensors"])
        self.assertIsNone(quality["last_valid_reading_age_seconds"])

    def test_thermal_gap_temperature_jump_and_unknown_product_are_reported(self):
        quality = self.assess(
            product_type="unseen product", thermal_data_gap=True,
            interval_seconds=60, temperature_change_c=10,
        )
        self.assertEqual(quality["status"], "degraded")
        self.assertIn("temperature", quality["inconsistent_sensors"])
        self.assertIn("product_type", quality["out_of_distribution_inputs"])
        self.assertTrue(any("gap" in reason.lower() for reason in quality["reasons"]))

    def test_missing_source_timestamp_is_degraded_not_current(self):
        quality = self.assess(timestamp=self.now.isoformat(), timestamp_provided=False)
        self.assertEqual(quality["status"], "degraded")
        self.assertIn("observation_timestamp", quality["missing_features"])
        self.assertIsNone(quality["last_valid_reading_age_seconds"])

    def test_uncalibrated_physics_has_no_fabricated_interval(self):
        quality = self.assess()
        result = estimate_prediction_uncertainty(
            12, "Physics-Q10-Experimental", quality,
            calibrated=False, model_validated=False,
        )
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(result["confidence"], "low")
        self.assertIsNone(result["lower_hours"])
        self.assertIsNone(result["upper_hours"])
        self.assertIsNone(result["coverage"])
        self.assertFalse(result["calibrated"])

    def test_supported_interval_is_ordered_and_has_explicit_coverage(self):
        result = estimate_prediction_uncertainty(
            12, "conformal-residual", self.assess(),
            lower_hours=11, upper_hours=13, coverage=0.9,
            calibrated=True, model_validated=True, interval_method="split-conformal",
        )
        self.assertEqual((result["lower_hours"], result["upper_hours"]), (11, 13))
        self.assertEqual(result["coverage"], 0.9)
        self.assertEqual(result["confidence"], "high")
        self.assertEqual(result["method"], "split-conformal")

    def test_degraded_quality_reduces_a_supported_interval_to_moderate(self):
        quality = self.assess(humidity=None)
        result = estimate_prediction_uncertainty(
            12, "conformal-residual", quality,
            lower_hours=10, upper_hours=14, coverage=0.9,
            calibrated=True, model_validated=True, interval_method="split-conformal",
        )
        self.assertEqual(result["confidence"], "moderate")

    def test_wide_supported_interval_is_low_confidence(self):
        result = estimate_prediction_uncertainty(
            12, "conformal-residual", self.assess(),
            lower_hours=4, upper_hours=20, coverage=0.9,
            calibrated=True, model_validated=True, interval_method="split-conformal",
        )
        self.assertEqual(result["confidence"], "low")

    def test_crossed_bounds_are_not_exposed(self):
        result = estimate_prediction_uncertainty(
            12, "conformal-residual", self.assess(),
            lower_hours=13, upper_hours=15, coverage=0.9,
            calibrated=True, model_validated=True, interval_method="split-conformal",
        )
        self.assertEqual(result["status"], "unavailable")
        self.assertIsNone(result["lower_hours"])
        self.assertIsNone(result["upper_hours"])


if __name__ == "__main__":
    unittest.main()
