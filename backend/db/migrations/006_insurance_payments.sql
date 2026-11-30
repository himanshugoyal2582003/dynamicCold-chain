-- 006: Stripe insurance premium checkout & payment ledger

CREATE TABLE IF NOT EXISTS insurance_payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id VARCHAR(255) UNIQUE NOT NULL,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  truck_id UUID NOT NULL REFERENCES trucks(id) ON DELETE CASCADE,
  plate_number VARCHAR(50),
  amount_inr NUMERIC(10,2) NOT NULL,
  currency VARCHAR(10) NOT NULL DEFAULT 'inr',
  status VARCHAR(30) NOT NULL DEFAULT 'pending',
  checkout_url TEXT,
  paid_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_insurance_payments_owner ON insurance_payments(owner_id, created_at DESC);
