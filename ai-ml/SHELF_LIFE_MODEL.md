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
