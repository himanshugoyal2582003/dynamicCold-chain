const test = require('node:test');
const assert = require('node:assert/strict');
const { MlopsService } = require('../dist/admin/mlops.service.js');

const predictionId = 'f4e2f5ac-5961-4f21-9f12-ec581ca99ddb';
const actorId = '76403c53-a9d9-4a71-b7fb-25026c329c4f';

function serviceWith(handler) {
  return new MlopsService({ getSql: () => handler });
}

test('outcome only accepts matching, valid labels and persists with actor identity', async () => {
  let inserted;
  const service = serviceWith(async (query, values) => {
    if (query.includes('SELECT prediction_type')) return [{ prediction_type: 'spoilage_risk', prediction_timestamp: '2025-01-01T00:00:00Z' }];
    if (query.includes('INSERT INTO mlops_outcomes')) { inserted = values; return [{ id: 'outcome-1' }]; }
    throw new Error('Unexpected query');
  });
  const result = await service.recordOutcome(predictionId, actorId, {
    outcome_type: 'spoilage_risk', observed_value: 1,
    observed_at: '2025-01-02T00:00:00Z', evidence_reference: 'inspection-77',
  });
  assert.equal(result.success, true);
  assert.equal(inserted[0], predictionId);
  assert.equal(inserted[4], actorId);
  await assert.rejects(() => service.recordOutcome(predictionId, actorId, {
    outcome_type: 'spoilage_risk', observed_value: 2, observed_at: '2025-01-02T00:00:00Z',
  }));
});

test('summary marks performance unavailable without confirmed labels', async () => {
  const service = serviceWith(async (query) => {
    if (query.includes('AS prediction_count')) return [{ prediction_count: 5, predictions_24h: 2 }];
    if (query.includes('AS labeled_count')) return [{ labeled_count: 0, true_positive: 0, false_positive: 0, false_negative: 0, brier_score: null }];
    if (query.includes('AS sample_count')) return [{ sample_count: 0, mae: null, rmse: null, bias: null }];
    if (query.includes('AS telemetry_count')) return [{ telemetry_count: 20, telemetry_1h: 3 }];
    if (query.includes('stale_latest_sensors')) return [{ stale_latest_sensors: 1, trucks_with_latest_telemetry: 4 }];
    if (query.includes('FROM mlops_model_versions')) return [];
    if (query.includes('FROM mlops_alerts')) return [];
    throw new Error('Unexpected query');
  });
  const result = await service.monitoringSummary();
  assert.equal(result.labeled_evaluation.status, 'unavailable_no_confirmed_labels');
  assert.equal(result.labeled_evaluation.precision, null);
  assert.equal(result.telemetry.stale_latest_sensors, 1);
});

test('drift report requires minimum samples and reports PSI method', async () => {
  const now = Date.now();
  const rows = [];
  for (let i = 0; i < 35; i++) rows.push({ temperature: 3 + i % 4, humidity: 70 + i % 10, recorded_at: new Date(now - (10 + i / 100) * 86400000) });
  for (let i = 0; i < 35; i++) rows.push({ temperature: 8 + i % 4, humidity: 70 + i % 10, recorded_at: new Date(now - i * 1000) });
  const service = serviceWith(async (query) => query.includes('recorded_at FROM trip_telemetry_history') ? rows : []);
  const result = await service.driftReport();
  assert.match(result.method, /PSI/);
  assert.equal(result.calibrated, false);
  assert.equal(result.features.temperature_c.baseline_n, 35);
  assert.ok(result.features.temperature_c.psi > 0);
});
