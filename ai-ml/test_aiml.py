import unittest
from unittest.mock import patch

import main as aiml_main
from lstm_engine import lstm_engine
from models import InsurancePricingRequest, ShelfLifePredictionRequest
from models import ProcessedIoTTelemetry, RawIoTTelemetry
from datetime import datetime, timezone


class TestColdChainAIML(unittest.TestCase):
    def test_health_endpoint(self):
        data = aiml_main.health_check()
        self.assertEqual(data["status"], "healthy")
        self.assertIn("spoilage_lstm_loaded", data)
        self.assertIn("insurance_lstm_loaded", data)

    def test_service_token_enforcement(self):
        orig_token = aiml_main.SERVICE_TOKEN
        orig_prod = aiml_main.IS_PRODUCTION
        try:
            aiml_main.SERVICE_TOKEN = "super_secret_test_token_123"
            aiml_main.IS_PRODUCTION = True

            self.assertFalse(aiml_main.has_valid_service_token(None))
            self.assertFalse(aiml_main.has_valid_service_token("wrong"))
            self.assertTrue(aiml_main.has_valid_service_token("super_secret_test_token_123"))

            aiml_main.SERVICE_TOKEN = ""
            self.assertFalse(aiml_main.has_valid_service_token(None))
        finally:
            aiml_main.SERVICE_TOKEN = orig_token
            aiml_main.IS_PRODUCTION = orig_prod

    def test_spoilage_and_insurance_inference(self):
        sp = lstm_engine.predict_spoilage(
            truck_key="unit-test-truck",
            product_type="Dairy",
            temperature=3.8,
            target_temp=3.5,
            humidity=68.0,
            door_open=False,
            speed_kmh=50.0,
        )
        self.assertGreaterEqual(sp["spoilage_risk"], 0.0)
        self.assertLessEqual(sp["spoilage_risk"], 1.0)
        self.assertIn(sp["spoilage_risk_level"], ["LOW", "MODERATE", "HIGH", "CRITICAL"])
        self.assertEqual(sp["explanation"]["status"], "available")
        self.assertAlmostEqual(sp["explanation"]["prediction_score"], sp["spoilage_risk"])
        self.assertEqual(sp["explanation"]["explained_output"], "spoilage_risk")
        if sp["explanation"]["top_factors"]:
            self.assertEqual(
                all("shap_value" in item for item in sp["explanation"]["top_factors"]),
                sp["explanation"]["method"].startswith("SHAP "),
            )

        req = InsurancePricingRequest(
            truck_id="unit-test-truck",
            base_price=450.0,
            trip_count=5,
            incident_count=0,
            temp_excursion_count=0,
            avg_temp_deviation=0.2,
            door_open_incidents=0,
            months_in_service=6,
        )
        ins = aiml_main.predict_insurance_pricing(req)
        self.assertGreater(ins.current_price, 0)
        self.assertGreaterEqual(ins.risk_score, 5.0)
        self.assertLessEqual(ins.risk_score, 95.0)
        self.assertEqual(ins.explanation["status"], "available")
        self.assertAlmostEqual(ins.explanation["prediction_score"], ins.risk_score)
        self.assertEqual(ins.explanation["explained_output"], "insurance_risk_score")
        self.assertEqual(ins.pricing_status, "disabled_unvalidated")
        self.assertIsNone(ins.premium_multiplier)
        self.assertIsNone(ins.calibrated_claim_probability)
        self.assertIsNone(ins.estimated_premium)
        self.assertEqual(ins.current_price, ins.base_price)
        self.assertTrue(ins.warnings)
        if ins.explanation["top_factors"]:
            self.assertEqual(
                all("shap_value" in item for item in ins.explanation["top_factors"]),
                ins.explanation["method"].startswith("SHAP "),
            )
        self.assertEqual(sp["shelf_life_model_type"], "Physics-Q10-MissingShipmentId")
        self.assertIsNone(sp["ml_residual_hours"])
        self.assertTrue(sp["data_gap"])

    def test_insurance_demo_mode_is_explicit_and_never_calculates_quote(self):
        req = InsurancePricingRequest(truck_id="demo-test", base_price=500.0, trip_count=3)
        with patch.dict("os.environ", {"INSURANCE_PRICING_MODE": "demo"}, clear=False):
            result = aiml_main.predict_insurance_pricing(req)
        self.assertEqual(result.pricing_status, "illustrative_demo")
        self.assertIsNotNone(result.premium_multiplier)
        self.assertIsNone(result.estimated_premium)
        self.assertEqual(result.current_price, result.base_price)
        self.assertIn("not an insurance quote", result.warnings[0])

    def test_insurance_snapshot_requires_timezone_aware_timestamp(self):
        req = InsurancePricingRequest(truck_id="bad-snapshot", snapshot_at="2025-01-01T00:00:00")
        with self.assertRaises(aiml_main.HTTPException) as error:
            aiml_main.predict_insurance_pricing(req)
        self.assertEqual(error.exception.status_code, 422)

    def test_physics_only_prediction_and_response_compatibility(self):
        payload = RawIoTTelemetry(
            device_id="physics-test-device", connection_number="physics-test-link",
            truck_id="physics-test-truck", shipment_id="physics-test-shipment",
            product_type="Dairy", temperature=3.5, target_temp=3.5, humidity=65,
            timestamp=datetime(2025, 1, 1, tzinfo=timezone.utc).isoformat(),
        )
        result = aiml_main.process_telemetry(payload, record_history=False)
        self.assertEqual(result.shelf_life_model_type, "Physics-Q10-Experimental")
        self.assertEqual(result.physics_remaining_hours, result.shelf_life_remaining_hours)
        self.assertIsNone(result.ml_residual_hours)
        self.assertIn("model_type", result.model_dump())
        self.assertEqual(result.shipment_id, payload.shipment_id)
        self.assertIsNone(result.gps["lat"])
        self.assertIsNone(result.gps["lng"])
        self.assertIsInstance(result, ProcessedIoTTelemetry)
        self.assertEqual(result.explanation["status"], "available")
        self.assertAlmostEqual(result.explanation["prediction_score"], result.spoilage_risk)
        self.assertEqual(result.estimated_remaining_shelf_life_hours, result.shelf_life_remaining_hours)
        self.assertEqual(result.prediction_interval["calibrated"], False)
        self.assertIsNone(result.prediction_interval["lower_hours"])
        self.assertEqual(result.uncertainty["status"], "unavailable")
        self.assertEqual(result.uncertainty["confidence"], "low")
        self.assertEqual(result.data_quality["status"], "stale")
        self.assertEqual(result.prediction_method, result.shelf_life_model_type)

    def test_stateless_shelf_life_response_keeps_legacy_fields_and_no_fake_interval(self):
        result = aiml_main.predict_shelf_life(ShelfLifePredictionRequest(
            product_type="Dairy", average_temp=4, max_temp=5,
            humidity=65, transit_duration_hours=2,
        ))
        self.assertEqual(result.predicted_remaining_hours, result.estimated_remaining_shelf_life_hours)
        self.assertEqual(result.spoilage_risk_level, "UNASSESSED")
        self.assertIsNone(result.prediction_interval["coverage"])
        self.assertIsNone(result.prediction_interval["upper_hours"])
        self.assertEqual(result.uncertainty["confidence"], "low")


if __name__ == "__main__":
    unittest.main()
