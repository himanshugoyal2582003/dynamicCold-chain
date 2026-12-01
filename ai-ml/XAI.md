# Risk Explanation (XAI)

## Models and explained outputs

Spoilage and insurance risk are separate PyTorch LSTMs. Spoilage receives the
same padded sequence used for inference (12 steps x 8 features); attribution
selects output index 0, wraps it with the same temperature/door risk guardrails,
and reports influence on the spoilage-risk probability. Insurance receives
the inference sequence (12 x 7), selects output index 0, and applies the API's
5-to-95 rescaling before explanation. The shelf-life physics tracker is not
part of either risk explanation.

When SHAP is installed and its PyTorch GradientExplainer supports the installed
LSTM/PyTorch combination, the service uses GradientExplainer and sums sequence
attributions across time for each actual model input feature. A fixed single
reference sequence is used: the existing good-environment profile sequence for
spoilage, and the neutral safe reference encoded by the insurance training
generator for insurance. These are engineering reference points from the
repository's synthetic model recipe, not field observations or a statistical
sample. Explanations are relative to that reference; model weights themselves
were trained on generated data.

The explainer is cached per model and reference, with a bounded configurable
sample count via XAI_SHAP_SAMPLES (default 64, clamped to 16-256). If SHAP is
missing or incompatible, single-feature sequence ablation is used and labeled
Feature ablation fallback; this is approximate and is not called SHAP. If
weights are absent, the exact current rule functions are explained through
Shapley coalitions over their small inputs and labeled Exact Shapley (rule
fallback), relative to a no-excursion/no-incident baseline. An unavailable
explanation never replaces or blocks the risk prediction.

## Reading the explanation

Positive attribution pushes the explained risk output higher than the
reference; negative attribution pushes it lower. Values are in risk probability
units for spoilage and points on the 5-95 scale for insurance, not percentages.
Features are ordered by absolute attribution. Impact levels compare each
feature's magnitude to the largest magnitude in that one prediction: high is at
least half, medium at least one fifth, otherwise low. These are display
categories, not calibrated importance probabilities.

Feature labels, units, and advisory actions are centralized in xai.py. The API
preserves original model feature keys. Actions are suggested only for positive
contributors with a configured mapping. Explanations do not establish
causation and are not insurance decisions. A prediction fallback is clearly
identified separately from a trained neural model.

## API and UI

Spoilage explanations are optional explanation fields on enriched telemetry.
Insurance explanations are optional on the existing insurance response. Owner
and admin users can inspect spoilage explanation alongside telemetry in the
Intelligence page. Insurance recalculation/explanation is an explicit user
action and may update the saved premium. Driver views do not expose these
internal model details.

Install dependencies from requirements.txt (includes shap>=0.45.0). Run tests
from ai-ml with python -m unittest discover -p "test_*.py".

SHAP can be slower on recurrent sequence models, and GradientExplainer support
varies by library version. This implementation caps samples and degrades to
clearly labeled feature ablation. The synthetic training data and fixed
reference sequence limit how well the explanations describe real fleets.
