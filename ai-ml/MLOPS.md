# ML Monitoring and Lifecycle Status

## Current inference and monitoring flow

The FastAPI service loads the existing PyTorch spoilage and insurance weights on startup. The spoilage artifact SHA-256 is exposed as a version identifier; fallback rule models use explicit fallback version names. Enriched telemetry is persisted by NestJS into `trip_telemetry_history`, and the same ingestion writes a `mlops_predictions` snapshot containing the model/version, prediction time, truck, product, sensor feature snapshot, source, and data-quality fields. `mlops_model_versions` records observed inference versions and artifact checksums. It does not imply approval or a deployable artifact.

Run `cd backend; npm run db:migrate` before starting the backend. That applies `013_mlops_monitoring.sql` additively; it does not delete or rewrite existing operational records.

## Outcomes and metrics

An authenticated admin can record a confirmed spoilage label (0/1) or observed remaining shelf life for an individual stored prediction from `/admin/mlops`. The label is unique per prediction and target. A label must match the prediction target and occur after its prediction time. Only spoilage labels feed binary precision, recall, false-alarm, missed-event, and Brier metrics, using a fixed 0.5 risk threshold. The threshold is a monitoring convention, not a safety policy. Remaining-shelf-life outcomes are retained, but regression metrics are not currently shown.

Temperature excursions, sensor freshness, invalid readings, and confirmed spoilage are distinct. An excursion is not a spoilage label. The current spoilage training script generates synthetic labels; those labels are not considered real outcomes and are not used by production monitoring. Until inspection/claim outcome capture is populated, model-performance metrics correctly show unavailable.

## Drift and sensor monitoring

Telemetry health summaries count stored observations, current stale latest-sensor rows (older than 15 minutes), invalid temperature values, and readings more than 5 C from their recorded target. The latter are an operational screening count, not product-specific violation determinations.

The input monitoring endpoint compares the most recent 7 days with the preceding 30 days using PSI across five quantile bins defined by the reference window. Each feature reports its sample sizes. A window needs at least 30 observations on each side. PSI is marked uncalibrated and is only a distribution-shift signal; it does not establish sensor drift or model failure. No historical production baseline is silently fabricated.

## Registry and deployment limits

The registry currently records versions observed in inference, including SHA-256 checksums for PyTorch files. Candidate training, validation, approval, deployment, and rollback are intentionally unavailable in the UI. The existing spoilage trainer builds generated/synthetic labels, and the Python service has no atomic, metadata-validated candidate-switch protocol. The separate insurance training script requires asserted real claims data, but that does not provide a validated spoilage candidate. Do not promote models based on synthetic evaluation or register arbitrary artifact paths as trusted.

To enable controlled deployment, the next required infrastructure is a real labeled, time/group-separated training dataset and evaluation gates, plus an authenticated inference-service reload mechanism that validates an artifact against the feature schema/checksum and switches the in-memory champion atomically. Preserve the current startup-loaded champion until those controls exist.

## APIs and access control

Admin-only endpoints use the existing auth middleware and server-side role check:

- `GET /api/admin/mlops/summary`
- `GET /api/admin/mlops/drift`
- `GET /api/admin/mlops/predictions?limit=100`
- `POST /api/admin/mlops/predictions/:id/outcome`

Outcome creation is audited in `activity_log`; SQL values are parameterized and duplicate labels are rejected. The UI and APIs require the usual authenticated backend session. Run backend checks with `cd backend; npm run test:mlops`; run AI tests with `cd ai-ml; python -m unittest discover -p 'test_*.py'`.

These additions provide monitoring foundations, not production model validation, food-safety certification, or automatic model promotion.
