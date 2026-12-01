import sys
import unittest
from unittest.mock import patch

import numpy as np
import torch

from xai import ExplainabilityService, InsuranceRiskOutput, SpoilageRiskOutput


class LinearOutput(torch.nn.Module):
    def forward(self, sequence):
        weights = torch.tensor([1.0, -2.0])
        return (sequence[:, -1, :] * weights).sum(dim=1, keepdim=True)


class MultiHead(torch.nn.Module):
    def forward(self, sequence):
        value = sequence[:, -1, :].sum(dim=1)
        return torch.stack((torch.sigmoid(value), torch.sigmoid(-value)), dim=1)


class FakeShap:
    class GradientExplainer:
        def __init__(self, model, background):
            self.model = model
            self.background = background

        def shap_values(self, values, nsamples):
            self.nsamples = nsamples
            return np.asarray(values.detach()) * 0.1


class TestExplainabilityService(unittest.TestCase):
    def setUp(self):
        self.service = ExplainabilityService(shap_samples=32)

    def test_rule_shapley_sign_order_and_recommendations(self):
        result = self.service.explain_rule(
            "Rule-Fallback", "insurance_risk_score", 30,
            ["temperature_excursion_count", "trip_count"], [2, 4], [0, 0],
            lambda x: 15 + 4 * x[0] - 2 * x[1], "risk-score points",
        )
        self.assertEqual(result["status"], "available")
        self.assertEqual(result["method"], "Exact Shapley (rule fallback)")
        self.assertEqual([x["feature"] for x in result["top_factors"]],
                         ["temperature_excursion_count", "trip_count"])
        self.assertEqual(result["top_factors"][0]["impact"], "increases_risk")
        self.assertEqual(result["top_factors"][1]["impact"], "decreases_risk")
        self.assertTrue(result["recommended_actions"])
        self.assertAlmostEqual(sum(x["attribution_value"] for x in result["top_factors"]), 0)
        self.assertNotIn("shap_value", result["top_factors"][0])
        self.assertIn("not causation", result["disclaimer"])

    def test_missing_shap_uses_labeled_ablation_for_sequence(self):
        model = LinearOutput()
        current = np.asarray([[[0.0, 1.0], [1.0, 2.0]]], dtype=np.float32)
        baseline = np.zeros((1, 2, 2), dtype=np.float32)
        with patch.dict(sys.modules, {"shap": None}):
            result = self.service.explain_sequence(
                "test", model, current, baseline,
                ["temperature_deviation_scaled", "door_open"], 0.2,
                "TestNet", "spoilage_risk", "risk probability",
            )
        self.assertEqual(result["status"], "available")
        self.assertEqual(result["method"], "Feature ablation fallback")
        self.assertTrue(result["approximate"])
        self.assertEqual(result["top_factors"][0]["feature"], "door_open")
        self.assertEqual(result["top_factors"][0]["impact"], "decreases_risk")
        self.assertEqual(result["top_factors"][0]["value"], 2.0)

    def test_shap_runtime_failure_degrades_to_labeled_fallback(self):
        class BrokenShap:
            class GradientExplainer:
                def __init__(self, *args):
                    raise RuntimeError("unsupported recurrent operation")

        with patch.dict(sys.modules, {"shap": BrokenShap}):
            result = self.service.explain_sequence(
                "broken-shap", LinearOutput(),
                np.asarray([[[1.0, 2.0]]], dtype=np.float32),
                np.zeros((1, 1, 2), dtype=np.float32),
                ["temperature_deviation_scaled", "door_open"], -3,
                "TestNet", "spoilage_risk", "risk probability",
            )
        self.assertEqual(result["status"], "available")
        self.assertEqual(result["method"], "Feature ablation fallback")

    def test_gradient_explainer_is_used_when_available(self):
        model = LinearOutput()
        current = np.ones((1, 2, 2), dtype=np.float32)
        background = np.zeros_like(current)
        with patch.dict(sys.modules, {"shap": FakeShap}):
            result = self.service.explain_sequence(
                "test-shap", model, current, background,
                ["temperature_deviation_scaled", "door_open"], 0.2,
                "TestNet", "spoilage_risk", "risk probability",
            )
        self.assertEqual(result["method"], "SHAP GradientExplainer")
        self.assertTrue(result["approximate"])
        self.assertIn("shap_value", result["top_factors"][0])

    def test_model_output_adapters_select_risk_heads_and_guardrails(self):
        model = MultiHead()
        sequence = torch.zeros((1, 12, 8))
        sequence[:, :, 1] = 0.5
        sequence[:, :, 5] = 0.2
        sequence[:, :, 3] = 1.0
        spoilage = SpoilageRiskOutput(model)(sequence)
        insurance = InsuranceRiskOutput(model)(torch.zeros((1, 12, 7)))
        self.assertGreaterEqual(float(spoilage[0, 0]), 0.35)
        self.assertAlmostEqual(float(insurance[0, 0]), 50.0)

    def test_invalid_features_return_failed_without_fabricated_values(self):
        result = self.service.explain_rule(
            "bad", "insurance_risk_score", 42, ["a", "b"], [1], [0, 0],
            lambda x: 0, "points",
        )
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["top_factors"], [])
        self.assertIsNone(result["base_value"])


if __name__ == "__main__":
    unittest.main()
