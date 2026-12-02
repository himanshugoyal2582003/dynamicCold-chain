# Insurance Risk Model and Pricing

## Current state

The insurance LSTM and its existing explanation remain the backward-compatible
baseline risk score. Its training code and `data/coldchain_insurance_data.csv`
generate synthetic tiers, synthetic targets, and a multiplier derived from
rules. Those artifacts are not claim outcomes and are not used as evidence of
claim probability or actuarial performance. The former score-to-premium
discount/surcharge logic has been removed from inference.

No genuine historical claims table or claim labels are present in this
repository. Therefore the structured model is unavailable by default, claim
probability calibration is unavailable, `estimated_premium` and
`premium_multiplier` are null, and the API reports `disabled_unvalidated`.
Legacy `current_price` and `base_price` response fields remain for client
compatibility; with pricing disabled the returned current price equals the base
and is not a quote. Backend recalculation does not overwrite stored premium
values unless validated expected-loss pricing is explicitly approved. If the AI
service is unavailable, no synthetic risk or premium fallback is generated.

## Quote-time features

`insurance_features.py` is shared by candidate training and inference. Numeric
columns have a stable declared order, retain NaN for missing values, and get a
parallel missingness indicator. Current DB-derived inputs are temperature
excursion count, mean and maximum temperature deviation, door-open event count,
prior operational issue count, completed-trip count, sensor observation count,
and missing-temperature/humidity rate. Vehicle age, stale rate, route risk,
shipment value, transit duration, and maintenance score remain missing until
the application can source them reliably. Unknown features are not filled with
zero. Claims, claim severity, final spoilage outcome, and post-delivery data are
not model inputs.

Structured inference refuses to emit a claim probability when the quote-time
temperature excursion count or mean temperature deviation is missing/invalid;
the legacy baseline risk score remains available with pricing disabled.

Training requires one quote-time row per shipment, a customer ID used only for
split grouping, a timestamped binary claim target, claim report timestamp,
follow-up through the full target horizon, and the legacy LSTM risk score for
baseline ranking comparison. Chronological splits are 50/15/15/20 for train,
calibration, validation, and final test; customer groups crossing a boundary
are excluded. Candidate selection requires better validation PR-AUC and no
ROC-AUC regression versus the LSTM baseline; candidates that fail this check
cannot load. Positive claim events must occur after the quote
snapshot and within the declared horizon. The baseline LSTM is compared as a
risk ranking (ROC-AUC/PR-AUC and thresholded precision/recall), not as a
probability. XGBoost candidate outputs additionally report ROC-AUC, PR-AUC,
Brier score, log loss, threshold precision/recall, and a held-out reliability
curve.

Install AI dependencies from `requirements.txt`, then train only on approved
real claims exports:

```powershell
python train_insurance_xgb.py path\to\claims_snapshots.csv --target-horizon-days 90 --assert-real-claims-data
```

The flag is an operator assertion, not verification that the source is genuine.
The script requires at least 100 rows and 20 positive claims, uses chronological
50/15/15/20 partitions with customer grouping, fits Platt scaling on calibration
data only, and reserves the final partition for evaluation. It saves an XGBoost
candidate and JSON metadata under `artifacts/`; candidate metadata explicitly
sets `validated_for_prediction` and `validated_for_pricing` false. No model
training or performance result is claimed by this repository state.
Inference additionally requires `INSURANCE_ENABLE_VALIDATED_MODEL=true`;
persisted quote updates separately require
`INSURANCE_ENABLE_VALIDATED_PRICING=true` and the approved severity and
baseline-loss metadata. Both flags default off.

## Calibration, explainability, and pricing

Platt scaling is the implemented probability-calibration candidate. It is
fitted only on the dedicated calibration partition; Brier/log loss and the
reliability curve are computed on the untouched test partition. The current
candidate is not deployed until independent validation approval is recorded
and `INSURANCE_ENABLE_VALIDATED_MODEL=true` is explicitly enabled. Model
feature names and order must match exactly. Missingness rates, inference count,
running probability mean, model version, and load/inference errors are included
in monitoring metadata.

Insurance SHAP explanations use the current baseline LSTM output while that is
the active risk score. A validated structured model, if enabled, uses an
approximate SHAP PermutationExplainer over its calibrated claim probability
with a bounded background sample from the training partition. Explanation
failure does not block risk inference. Feature contributions describe model
influence and are not proof of causation.

Production premium pricing is separate from risk scoring and requires all of:
approved model, approved calibration, validated conditional claim severity,
insured value, approved baseline expected-loss rate, and explicit
`INSURANCE_ENABLE_VALIDATED_PRICING=true`. The multiplier is
`(claim_probability * conditional_severity) / (insured_value * baseline_loss_rate)`
and the estimated premium is base premium times the bounded multiplier. Defaults
for `INSURANCE_MULTIPLIER_MIN=0.5` and `INSURANCE_MULTIPLIER_MAX=2.0` are safety
guards only, not approved price limits; an actuary must set them. The present
binary-claim training script does not train severity, so it cannot currently
enable this formula.

An optional `INSURANCE_PRICING_MODE=demo` returns only a configured illustrative
tier multiplier. The default illustrative tier multipliers (0.90/1.00/1.25)
and score boundaries are configurable with `INSURANCE_DEMO_*` environment
variables, are not derived from claims, do not calculate an estimated premium,
and are never persisted. Demo mode is not a quote or financial offer.

## Limitations and tests

The current repository has no trustworthy claims labels, conditional severity
model, validated baseline loss rate, or actuarial approval. It also has no
reliable route risk, vehicle age, product value, stale-sensor rate, or
maintenance score available to this quote endpoint. Calibration or metrics on
the synthetic LSTM dataset would be misleading and are intentionally not
reported as insurance validation.

Run unit tests from `ai-ml` with:

```powershell
python -m unittest discover -p "test_*.py"
```
Inference monitoring records per-feature observed counts/ranges/means,
missingness rates, prediction count/mean, and inference errors. Once an
authenticated claims outcome source exists, matured horizon outcomes can be
fed to the monitor to track running Brier score; no such source exists today,
so calibration-drift monitoring has no real outcomes and remains unavailable.

