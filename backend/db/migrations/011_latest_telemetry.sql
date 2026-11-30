CREATE TABLE IF NOT EXISTS truck_latest_telemetry (
  truck_id UUID PRIMARY KEY REFERENCES trucks(id) ON DELETE CASCADE,
  device_id VARCHAR(50),
  connection_number VARCHAR(50) NOT NULL,
  source VARCHAR(20) NOT NULL CHECK (source IN ('sensor', 'fallback')),
  telemetry_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
