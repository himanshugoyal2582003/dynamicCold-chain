CREATE TABLE IF NOT EXISTS mlops_model_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_name VARCHAR(100) NOT NULL,
  version VARCHAR(160) NOT NULL,
  model_type VARCHAR(80) NOT NULL,
  artifact_sha256 CHAR(64),
  artifact_reference VARCHAR(255),
  feature_schema_version VARCHAR(80),
  dataset_reference VARCHAR(255),
  evaluation_metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'observed'
    CHECK (status IN ('observed','candidate','validated','approved','deployed','archived','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deployed_at TIMESTAMPTZ,
  UNIQUE (model_name, version)
);

CREATE TABLE IF NOT EXISTS mlops_predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_name VARCHAR(100) NOT NULL,
  model_version VARCHAR(160) NOT NULL,
  prediction_type VARCHAR(60) NOT NULL,
  entity_type VARCHAR(30) NOT NULL,
  entity_id UUID,
  product_category VARCHAR(120),
  predicted_value DOUBLE PRECISION NOT NULL,
  prediction_timestamp TIMESTAMPTZ NOT NULL,
  features JSONB NOT NULL DEFAULT '{}'::jsonb,
  data_quality JSONB NOT NULL DEFAULT '{}'::jsonb,
  source VARCHAR(30) NOT NULL DEFAULT 'telemetry',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_type, entity_id, prediction_type, model_version, prediction_timestamp)
);
CREATE INDEX IF NOT EXISTS ix_mlops_predictions_type_time
  ON mlops_predictions(prediction_type, prediction_timestamp DESC);
CREATE INDEX IF NOT EXISTS ix_mlops_predictions_model_time
  ON mlops_predictions(model_name, model_version, prediction_timestamp DESC);

CREATE TABLE IF NOT EXISTS mlops_outcomes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prediction_id UUID NOT NULL REFERENCES mlops_predictions(id) ON DELETE RESTRICT,
  outcome_type VARCHAR(60) NOT NULL,
  observed_value DOUBLE PRECISION NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  evidence_reference VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (prediction_id, outcome_type)
);

CREATE TABLE IF NOT EXISTS mlops_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_key VARCHAR(180) NOT NULL UNIQUE,
  alert_type VARCHAR(60) NOT NULL,
  severity VARCHAR(20) NOT NULL CHECK (severity IN ('info','warning','critical')),
  message TEXT NOT NULL,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
