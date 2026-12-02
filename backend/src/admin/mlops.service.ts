import { BadRequestException, Injectable } from '@nestjs/common';
import { NeonService } from '../neon/neon.service';

@Injectable()
export class MlopsService {
  constructor(private readonly neon: NeonService) {}

  private get sql() {
    const sql = this.neon.getSql();
    if (!sql) throw new Error('Database is unavailable.');
    return sql;
  }

  async monitoringSummary() {
    const [counts, labels, shelfLifeLabels, readings, freshness, registry, alerts] = await Promise.all([
      this.sql(`SELECT count(*)::int AS prediction_count,
        count(*) FILTER (WHERE prediction_timestamp >= now() - interval '24 hours')::int AS predictions_24h,
        max(prediction_timestamp) AS latest_prediction_at FROM mlops_predictions`),
      this.sql(`SELECT count(*) FILTER (WHERE p.prediction_type = 'spoilage_risk')::int AS labeled_count,
        count(*) FILTER (WHERE p.prediction_type = 'spoilage_risk' AND o.observed_value >= 0.5
          AND p.predicted_value >= 0.5)::int AS true_positive,
        count(*) FILTER (WHERE p.prediction_type = 'spoilage_risk' AND o.observed_value < 0.5
          AND p.predicted_value >= 0.5)::int AS false_positive,
        count(*) FILTER (WHERE p.prediction_type = 'spoilage_risk' AND o.observed_value >= 0.5
          AND p.predicted_value < 0.5)::int AS false_negative,
        avg((p.predicted_value - o.observed_value)^2) FILTER (WHERE p.prediction_type = 'spoilage_risk') AS brier_score
        FROM mlops_predictions p JOIN mlops_outcomes o ON o.prediction_id = p.id
          AND o.outcome_type = p.prediction_type WHERE p.prediction_type = 'spoilage_risk'`),
      this.sql(`SELECT count(*)::int AS sample_count,
        avg(abs(p.predicted_value-o.observed_value)) AS mae,
        sqrt(avg((p.predicted_value-o.observed_value)^2)) AS rmse,
        avg(p.predicted_value-o.observed_value) AS bias
        FROM mlops_predictions p JOIN mlops_outcomes o ON o.prediction_id=p.id
        WHERE p.prediction_type='remaining_shelf_life' AND o.outcome_type='remaining_shelf_life'`),
      this.sql(`SELECT count(*)::int AS telemetry_count,
        count(*) FILTER (WHERE recorded_at >= now() - interval '1 hour')::int AS telemetry_1h,
        count(*) FILTER (WHERE temperature IS NULL OR temperature NOT BETWEEN -50 AND 80)::int AS invalid_temperature,
        count(*) FILTER (WHERE abs(temperature-target_temp) > 5)::int AS temperature_excursions_5c
        FROM trip_telemetry_history`),
      this.sql(`SELECT count(*) FILTER (WHERE telemetry_at < now() - interval '15 minutes')::int AS stale_latest_sensors,
        count(*)::int AS trucks_with_latest_telemetry FROM truck_latest_telemetry`),
      this.sql(`SELECT model_name, version, model_type, artifact_sha256, feature_schema_version,
        dataset_reference, evaluation_metrics, status, created_at, deployed_at
        FROM mlops_model_versions ORDER BY created_at DESC LIMIT 100`),
      this.sql(`SELECT id, alert_type, severity, message, evidence, status, detected_at
        FROM mlops_alerts WHERE status <> 'resolved' ORDER BY detected_at DESC LIMIT 50`),
    ]);
    const metric = labels[0] || {};
    const denominator = Number(metric.true_positive || 0) + Number(metric.false_positive || 0);
    const recallDenominator = Number(metric.true_positive || 0) + Number(metric.false_negative || 0);
    return {
      generated_at: new Date().toISOString(),
      predictions: counts[0] || { prediction_count: 0, predictions_24h: 0, latest_prediction_at: null },
      labeled_evaluation: {
        status: Number(metric.labeled_count || 0) ? 'available' : 'unavailable_no_confirmed_labels',
        label_count: Number(metric.labeled_count || 0),
        threshold: 0.5,
        false_alarms: Number(metric.false_positive || 0),
        missed_events: Number(metric.false_negative || 0),
        precision: denominator ? Number(metric.true_positive || 0) / denominator : null,
        recall: recallDenominator ? Number(metric.true_positive || 0) / recallDenominator : null,
        brier_score: metric.brier_score === null ? null : Number(metric.brier_score),
      },
      remaining_shelf_life_evaluation: {
        status: Number(shelfLifeLabels[0]?.sample_count || 0) ? 'available' : 'unavailable_no_confirmed_labels',
        sample_count: Number(shelfLifeLabels[0]?.sample_count || 0),
        mae_hours: shelfLifeLabels[0]?.mae == null ? null : Number(shelfLifeLabels[0].mae),
        rmse_hours: shelfLifeLabels[0]?.rmse == null ? null : Number(shelfLifeLabels[0].rmse),
        bias_hours: shelfLifeLabels[0]?.bias == null ? null : Number(shelfLifeLabels[0].bias),
      },
      telemetry: { ...(readings[0] || {}), ...(freshness[0] || {}) },
      registry: registry.map((row: any) => ({ ...row, evaluation_metrics: row.evaluation_metrics || {} })),
      alerts,
      limitations: [
        'A temperature excursion is an operational event, not a confirmed spoilage outcome.',
        'The current spoilage training script generates synthetic labels; they are not used for production evaluation.',
        'Observed model versions do not imply approval or deployment eligibility.',
      ],
    };
  }

  async driftReport() {
    const rows = await this.sql(`SELECT
        temperature::float8 AS temperature, humidity::float8 AS humidity,
        recorded_at FROM trip_telemetry_history
      WHERE recorded_at >= now() - interval '37 days'
      ORDER BY recorded_at DESC LIMIT 20000`);
    const recent = rows.filter((row: any) => new Date(row.recorded_at).getTime() >= Date.now() - 7 * 86400000);
    const baseline = rows.filter((row: any) => {
      const age = Date.now() - new Date(row.recorded_at).getTime();
      return age >= 7 * 86400000 && age <= 37 * 86400000;
    });
    const psi = (feature: string) => {
      const base = baseline.map((r: any) => Number(r[feature])).filter(Number.isFinite);
      const current = recent.map((r: any) => Number(r[feature])).filter(Number.isFinite);
      if (base.length < 30 || current.length < 30) return { status: 'insufficient_data', baseline_n: base.length, current_n: current.length, psi: null };
      const sorted = [...base].sort((a, b) => a - b);
      const cuts = [0.2, 0.4, 0.6, 0.8].map((q) => sorted[Math.floor(q * (sorted.length - 1))]);
      const bins = (values: number[]) => {
        const result = Array(5).fill(0);
        values.forEach((v) => result[cuts.findIndex((cut) => v <= cut) < 0 ? 4 : cuts.findIndex((cut) => v <= cut)]++);
        return result.map((n) => Math.max(n / values.length, 0.0001));
      };
      const expected = bins(base), actual = bins(current);
      const score = expected.reduce((sum, e, i) => sum + (actual[i] - e) * Math.log(actual[i] / e), 0);
      return { status: score >= 0.25 ? 'material_shift_signal' : score >= 0.1 ? 'watch' : 'no_large_shift_signal', baseline_n: base.length, current_n: current.length, psi: Number(score.toFixed(4)) };
    };
    return {
      method: 'PSI across five reference-quantile bins; screening signal only, not a model failure diagnosis',
      baseline_window_days: 30,
      recent_window_days: 7,
      calibrated: false,
      features: { temperature_c: psi('temperature'), humidity_pct: psi('humidity') },
    };
  }

  async listPredictions(limit = 100) {
    const safeLimit = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit : 100));
    return this.sql(`SELECT p.id, p.model_name, p.model_version, p.prediction_type, p.entity_type,
      p.entity_id, p.product_category, p.predicted_value, p.prediction_timestamp,
      p.features, p.data_quality, p.source, (o.id IS NOT NULL) AS has_outcome
      FROM mlops_predictions p LEFT JOIN mlops_outcomes o ON o.prediction_id=p.id
      ORDER BY p.prediction_timestamp DESC LIMIT $1`, [safeLimit]);
  }

  async recordOutcome(predictionId: string, actorId: string, body: any) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(predictionId)) {
      throw new BadRequestException('Invalid prediction ID.');
    }
    const allowed = new Set(['spoilage_risk', 'remaining_shelf_life']);
    const value = Number(body?.observed_value);
    const observedAt = new Date(body?.observed_at);
    if (!allowed.has(body?.outcome_type) || !Number.isFinite(value) ||
        (body.outcome_type === 'spoilage_risk' && value !== 0 && value !== 1) ||
        Number.isNaN(observedAt.getTime()) || observedAt.getTime() > Date.now()) {
      throw new BadRequestException('Outcome type, observed value, or observation timestamp is invalid.');
    }
    const prediction = await this.sql(`SELECT prediction_type, prediction_timestamp FROM mlops_predictions WHERE id=$1`, [predictionId]);
    if (!prediction.length || prediction[0].prediction_type !== body.outcome_type ||
        observedAt < new Date(prediction[0].prediction_timestamp)) {
      throw new BadRequestException('Outcome must match an existing prediction and occur no earlier than it.');
    }
    const rows = await this.sql(`INSERT INTO mlops_outcomes
      (prediction_id, outcome_type, observed_value, observed_at, recorded_by, evidence_reference)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (prediction_id,outcome_type) DO NOTHING RETURNING id`,
    [predictionId, body.outcome_type, value, observedAt.toISOString(), actorId,
      typeof body.evidence_reference === 'string' ? body.evidence_reference.slice(0, 255) : null]);
    if (!rows.length) throw new BadRequestException('An outcome has already been recorded for this prediction.');
    return { success: true, outcome_id: rows[0].id };
  }
}
