# Cold-Chain Training Data Pipeline

## Audit findings

`train_lstm.py` currently generates spoilage sensor sequences and assigns risk/RSL targets using hand-authored scenario formulas (`risk_target`, `rsl_ratio`). Its training entry point previously wrote directly to the inference artifact. `evaluate_lstm.py` regenerates the synthetic set and randomly permutes individual generated sequences; it is not a shipment-held-out or real telemetry evaluation. `ai-ml/data/coldchain_sensor_data.csv` (about 220 KB) and `coldchain_insurance_data.csv` (about 6 KB) are simulator exports. The application's persisted telemetry is available in PostgreSQL through backend `trip_telemetry_history`/`truck_latest_telemetry`, but the repository has no joined, confirmed spoilage/quality outcome dataset. Existing sensor excursions and the Q10 deterioration estimate are not confirmed spoilage labels.

Therefore the existing trained artifacts and stored synthetic evaluation metrics are synthetic-only and are not evidence of real-world performance. No model was retrained as part of this pipeline change.

## Canonical CSV schema

Required columns: `timestamp`, `shipment_id`, `product_type`, `temperature_c`, `humidity_pct`, `door_open`, `data_source`, `data_quality_status`.

Optional identity/context: `batch_id`, `route_id`, `truck_id`, `sensor_id`, `speed_kmh`, `target_temperature_c`, `ambient_temperature_c`, `refrigeration_status`.

Optional targets: `remaining_shelf_life_hours`, `spoilage_confirmed`, `quality_measurement`. Any provided target requires `label_source`, timezone-parsable `label_timestamp`, and `label_quality_status`. The supported sources are `real_telemetry`, `validated_experimental`, and `simulated`. Label quality is `validated` or `simulated`; training sequences require `validated`, reject simulated sources, and currently require both binary spoilage and shelf-life labels because the deployed LSTM has two outputs. The reference point is each sequence's final reading; shelf-life is time from that observation until a declared quality/spoilage endpoint. Label time before observation, negative shelf-life, unsupported products, malformed values, and absent provenance are quarantined. Spoilage labels must be binary. Temperature is Celsius and humidity is percent. Canonical feature order is the existing 8-value LSTM encoding: signed/absolute target deviation, humidity, door-open, speed, product tolerance, baseline life and product rate multiplier. IDs, labels, timestamps and provenance do not enter the model input.

Duplicate shipment/sensor/timestamp readings are quarantined (first occurrence retained). Sensor bounds are -80..100 C, 0..100 percent humidity, and optional speed 0..250 km/h. The data-quality report includes counts, reasons remain in quarantine output, missing model features, and source/product breakdown. Raw input files are not modified.

## Sequence and evaluation policy

Sequences use the existing `SEQ_LEN=12`, are grouped by shipment and sorted by UTC timestamp, and labels are aligned to the final sequence row. They never cross shipment boundaries. Optional `max_gap_seconds` excludes discontinuous sequences; the default does not assume a sampling cadence. Splits order complete shipment groups by first timestamp into 70/15/15 chronological train/validation/test partitions and assert no shipment overlap/time reversal. Batch-level split enforcement can be enabled in `split_by_group_time`; it requires complete batch identifiers and rejects batches spanning splits. Small data that cannot provide three independent groups is rejected.

The current inference preprocessing uses bounded, product-aware feature encoding in `ColdChainLSTMEngine`; the dataset builder deliberately mirrors that encoding rather than fitting a different normalization. Dataset fingerprints, source proportions, quality report, split counts, sequence counts, seed, label/feature schema versions, and test MAE values are saved beside a candidate artifact. Candidate output never replaces the inference champion. The synthetic demo option is explicitly marked not eligible for production.

## Commands

From `ai-ml/`, install existing dependencies with `pip install -r requirements.txt`.

Prepare a canonical CSV while preserving a quarantine report:

```powershell
python prepare_dataset.py input.csv data/clean.csv --quarantine-csv data/quarantine.csv --report-json data/quality-report.json
```

Train a candidate from verified labels (training requires three or more shipment groups and labeled windows in all chronological splits):

```powershell
python train_lstm.py --dataset data/clean.csv --output artifacts/spoilage_lstm_candidate.pt
```

Synthetic development-only candidate, explicitly marked and kept separate from the deployed artifact:

```powershell
python train_lstm.py --synthetic-demo --output artifacts/spoilage_lstm_demo_candidate.pt
```

Run tests:

```powershell
python -m unittest discover -p "test_*.py"
```

## Remaining data required

Reliable production training requires shipment/batch-linked sensor readings plus independently measured quality or confirmed spoilage outcomes, product/endpoint definitions, observation and label timestamps, source/evidence provenance, and sufficient independent shipments across time. Measured remaining shelf-life labels must define the endpoint and be known to occur after the prediction snapshot. Without this dataset, the candidate-training path rejects data or produces no valid sequences; the existing synthetic artifacts remain for development compatibility only.
