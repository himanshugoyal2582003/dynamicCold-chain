# Experimental Shelf-Life Model

## Physics calculation

The AI service integrates the Q10 deterioration rate, Q10 raised to
((temperature - reference_temperature) / 10), over intervals for each shipment.
Consecutive rates are trapezoid-integrated; repeated timestamps add no age, and
delayed/out-of-order observations do not rewind state. Gaps over six hours are
integrated from the bracketing observations and flagged because the unobserved
temperature path is unknown. The estimate is max(0, baseline - equivalent
thermal age).

The tracker is keyed only by shipment ID, not truck or device. It persists
equivalent-age state in the AI service's SQLite data directory and bounds active
state to 5,000 most recently updated shipment IDs. The first
reading establishes a baseline and contributes no elapsed age. If shipment ID
is missing, the legacy numeric result is conservatively zero, thermal fields
are unavailable, and data_gap is true. Integrate a real shipment ID into
telemetry producers before relying on this output.
The first reading without an explicit shipment-start event is also marked as
a data gap because prior thermal history cannot be inferred.

## Parameters and calibration

Existing product baselines were present in the repository. Product-specific Q10
values were added as experimental configuration and are not scientifically
validated. Neither the baseline shelf lives nor Q10 values are a food-safety
limit, certification, or guarantee. Calibrate per product and packaging using
controlled stability studies, product-specific reference temperatures, measured
temperature profiles, and observed quality/remaining-life labels. Obtain
qualified food-science review before operational decisions.

## ML and output provenance

The trained/synthetic-data LSTM remains responsible for spoilage risk; its
remaining-life head is not used as the final shelf-life value. No genuine
observed-remaining-life labels were found in the repository, so no residual
model is trained and ml_residual_hours is null. Telemetry reports the risk
engine in model_type, and shelf-life provenance separately in
shelf_life_model_type (Physics-Q10-Experimental when shipment identity and
timestamps are present). data_gap indicates an out-of-order reading, long
interval, or missing shipment identity. Simulator data is demo-only and should
not be confused with physical sensor data.

When validated labels become available, provide a CSV using the feature and
label names declared in train_residual.py, then run
python train_residual.py labels.csv --output artifacts/shelf_life_residual.joblib.
The script requires at least 20 distinct shipments, holds out shipments rather
than individual observations, and reports held-out MAE. This artifact is a
training result only; deployment inference is intentionally disabled pending
feature-pipeline and validation review.

Define residual labels as observed
remaining shelf life minus the physics estimate, use shipment-separated
train/validation/test sets, and evaluate calibration/error by product and
excursion regime before enabling a residual model. Never generate residual
labels from the simulator or the existing LSTM's own predictions.

## Prediction uncertainty and sensor quality

The API preserves its existing point-estimate fields and adds an optional
`prediction_interval`, `uncertainty`, `data_quality`, `prediction_method`, and
`prediction_timestamp`. The current deployment reports no numeric prediction
bounds and no coverage percentage: repository training data is synthetic, and
there are no genuine shipment-level observed-remaining-life labels or held-out
calibration data. `calibrated` is therefore false, interval bounds and coverage
are null, and confidence is qualitatively `low`. This is not an assertion that
the shelf-life point estimate is safe or likely to be correct.

The separate uncertainty utility only allows an interval to be exposed when a
calibrated, validated method, its coverage, and ordered bounds containing the
point estimate are all explicitly supplied. For such a future interval, good
sensor quality and a range width no greater than 25% of the estimate (with a
one-hour floor) maps to `high`; widths below 50% map to `moderate`; wider ranges
map to `low`. Any non-good data quality caps confidence at moderate, while
invalid or stale data caps it at low. These are user-interface policy
thresholds, not statistically calibrated confidence probabilities.

Data quality is assessed only from the current observation and already-seen
thermal state. The provisional defaults mark readings older than 300 seconds
stale, flag a temperature change over 8 C in at most 300 seconds as potentially
inconsistent, and flag a temperature-target deviation over 50 C as outside the
configured input range. They are configurable with
`SHELF_LIFE_TELEMETRY_STALE_SECONDS`, `SHELF_LIFE_MAX_TEMP_JUMP_C`,
`SHELF_LIFE_TEMP_JUMP_WINDOW_SECONDS`, and
`SHELF_LIFE_MAX_TRAINING_DEVIATION_C`. These defaults need validation against
the deployed sensor sampling cadence and product-specific operating ranges.
Missing door-open history is reported, but the legacy risk model still accepts
its backward-compatible default; it does not have a missingness feature.
Multiple independent sensors are not available in this inference payload, so
cross-device disagreement cannot currently be assessed. The range-based checks
are simple safeguards, not a formal out-of-distribution detector.

Do not treat a positive point estimate, a qualitative confidence category, or
the experimental Q10 calculation as evidence of food safety. A prediction
interval is a range for an individual outcome at its stated calibrated
coverage; it is distinct from a confidence interval for a population/model
parameter. Explanation output describes model influence and does not establish
causation.

To support calibrated intervals, collect timestamped, quality-controlled
observations with genuine remaining-life outcomes. Split data by shipment and
time before model fitting/calibration, reserve an untouched evaluation set,
and report empirical coverage and interval width across products and excursion
conditions. Do not calibrate with simulator output or reuse base-model training
samples as calibration data. No calibration/training procedure is currently
enabled for prediction intervals.

## Running

From ai-ml, install requirements.txt, then run
uvicorn main:app --host 0.0.0.0 --port 8000. Run tests with
python -m unittest discover -p "test_*.py".

## Limitations

Thermal-age state survives AI-service restarts, but historical sensor readings
are not replayed from backend telemetry. A shipment first seen by this version
or evicted after exceeding the bounded state limit starts a new thermal-age
baseline; clients must treat that as incomplete history. Q10 assumes a simplified
temperature-dependent deterioration process and does not model humidity,
product formulation, packaging, microbial dynamics, or freeze/thaw behavior.
