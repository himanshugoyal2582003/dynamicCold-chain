'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, useAuth } from '@/lib/auth';
import DashboardLayout from '@/components/layout/DashboardLayout';
import { ErrorAlert, MetricCard, Spinner } from '@/components/ui/shared';
import { Activity, Database, Radio, ShieldAlert } from 'lucide-react';

const NAV = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/mlops', label: 'ML Monitoring' },
  { href: '/admin/tracking', label: 'Global Map' },
  { href: '/admin/trips', label: 'Trips' },
  { href: '/admin/insurance', label: 'Insurance' },
  { href: '/admin/activity', label: 'Activity Log' },
];

export default function MlopsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [summary, setSummary] = useState<any>(null);
  const [drift, setDrift] = useState<any>(null);
  const [predictions, setPredictions] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setBusy(true);
    try {
      const [s, d, p] = await Promise.all([
        apiFetch('/api/admin/mlops/summary'),
        apiFetch('/api/admin/mlops/drift'),
        apiFetch('/api/admin/mlops/predictions?limit=80'),
      ]);
      setSummary(s); setDrift(d); setPredictions(p);
    } catch (e: any) { setError(e.message || 'Monitoring data unavailable.'); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!loading && user?.role !== 'admin') router.replace('/login');
    if (user?.role === 'admin') void refresh();
  }, [user, loading, router]);

  async function recordOutcome(prediction: any) {
    const regression = prediction.prediction_type === 'remaining_shelf_life';
    const raw = window.prompt(regression
      ? 'Enter the observed remaining shelf life in hours. Use a verified inspection/outcome.'
      : 'Enter confirmed outcome: 1 for confirmed spoilage, 0 for no spoilage. A temperature violation is not a spoilage label.');
    if (raw === null || raw.trim() === '') return;
    const value = Number(raw);
    if (!Number.isFinite(value) || (!regression && value !== 0 && value !== 1) || (regression && value < 0)) {
      setError(regression ? 'Observed hours must be a non-negative number.' : 'Confirmed spoilage must be 0 or 1.');
      return;
    }
    const evidence = window.prompt('Evidence reference (inspection/claim record; optional)') || undefined;
    try {
      await apiFetch(`/api/admin/mlops/predictions/${prediction.id}/outcome`, {
        method: 'POST',
        body: JSON.stringify({ outcome_type: prediction.prediction_type, observed_value: value,
          observed_at: new Date().toISOString(), evidence_reference: evidence }),
      });
      setError('');
      await refresh();
    } catch (e: any) { setError(e.message || 'Could not record outcome.'); }
  }

  if (loading || !user) return null;
  const telemetry = summary?.telemetry || {};
  const evalData = summary?.labeled_evaluation || {};
  return <DashboardLayout navItems={NAV} title="ML Monitoring" roleLabel="Administrator">
    {error && <ErrorAlert message={error} />}
    {busy && !summary ? <Spinner /> : summary && <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Model and data health</h1>
        <p className="mt-1 text-sm text-slate-500">Monitoring is based on persisted predictions and telemetry. No model is promoted automatically.</p>
      </div>
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        <MetricCard label="Predictions recorded" value={summary.predictions.prediction_count} icon={<Activity className="w-5 h-5" />} />
        <MetricCard label="Predictions · 24h" value={summary.predictions.predictions_24h} icon={<Database className="w-5 h-5" />} />
        <MetricCard label="Telemetry · 1h" value={telemetry.telemetry_1h ?? 0} icon={<Radio className="w-5 h-5" />} />
        <MetricCard label="Confirmed labels" value={evalData.label_count ?? 0} icon={<ShieldAlert className="w-5 h-5" />} />
      </div>

      <section className="card space-y-3">
        <h2 className="font-semibold">Labeled model evaluation</h2>
        {evalData.status === 'available' ? <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
          <p>Precision: {evalData.precision == null ? 'n/a' : `${(evalData.precision * 100).toFixed(1)}%`}</p>
          <p>Recall: {evalData.recall == null ? 'n/a' : `${(evalData.recall * 100).toFixed(1)}%`}</p>
          <p>Brier: {evalData.brier_score == null ? 'n/a' : Number(evalData.brier_score).toFixed(4)}</p>
          <p>False alarms: {evalData.false_alarms}</p><p>Missed events: {evalData.missed_events}</p>
        </div> : <p className="text-sm text-amber-800">Unavailable: no confirmed spoilage labels are recorded. Temperature excursions are not used as spoilage outcomes.</p>}
        <p className="text-xs text-slate-500">Binary risk threshold: 0.5. Metrics count labeled prediction records only.</p>
        {summary.remaining_shelf_life_evaluation.status === 'available' ? <p className="text-sm">Shelf-life labels (n={summary.remaining_shelf_life_evaluation.sample_count}): MAE {Number(summary.remaining_shelf_life_evaluation.mae_hours).toFixed(2)} h; RMSE {Number(summary.remaining_shelf_life_evaluation.rmse_hours).toFixed(2)} h; bias {Number(summary.remaining_shelf_life_evaluation.bias_hours).toFixed(2)} h.</p> : <p className="text-sm text-slate-500">Shelf-life regression metrics are unavailable until verified observed shelf-life outcomes are recorded.</p>}
      </section>

      <section className="card space-y-2">
        <h2 className="font-semibold">Open monitoring alerts</h2>
        {summary.alerts.length ? summary.alerts.map((alert: any) => <p key={alert.id} className="text-sm">{alert.severity.toUpperCase()}: {alert.message} <span className="text-xs text-slate-500">{new Date(alert.detected_at).toLocaleString()}</span></p>) : <p className="text-sm text-slate-500">No persisted monitoring alerts.</p>}
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Telemetry and drift signals</h2>
        <p className="text-sm">All-time stored samples: {telemetry.telemetry_count ?? 0}; trucks with latest telemetry: {telemetry.trucks_with_latest_telemetry ?? 0}; latest readings stale &gt;15 minutes: {telemetry.stale_latest_sensors ?? 0}; invalid temperatures: {telemetry.invalid_temperature ?? 0}; excursions &gt;5°C from target: {telemetry.temperature_excursions_5c ?? 0}.</p>
        <div className="grid md:grid-cols-2 gap-3">
          {Object.entries(drift?.features || {}).map(([name, value]: [string, any]) => <div key={name} className="rounded border p-3 text-sm">
            <strong>{name.replaceAll('_', ' ')}</strong><p>Status: {value.status}; PSI: {value.psi ?? 'unavailable'}</p>
            <p className="text-xs text-slate-500">Baseline n={value.baseline_n}, recent n={value.current_n}</p>
          </div>)}
        </div>
        <p className="text-xs text-slate-500">{drift?.method}. PSI is a screening signal and is not proof of sensor drift or model degradation.</p>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Observed model versions</h2>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th>Model</th><th>Version / checksum</th><th>Type</th><th>Status</th><th>First observed</th></tr></thead>
          <tbody>{summary.registry.map((row: any) => <tr key={`${row.model_name}-${row.version}`} className="border-t">
            <td className="py-2">{row.model_name}</td><td className="font-mono text-xs">{row.version}</td><td>{row.model_type}</td><td>{row.status}</td><td>{new Date(row.created_at).toLocaleString()}</td>
          </tr>)}</tbody></table></div>
        <p className="text-sm text-amber-800">Registry entries are observed inference versions only. Candidate training, approval, deployment, and rollback are disabled: current spoilage labels are synthetic and the inference service has no validated atomic candidate-switch workflow.</p>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Recent predictions and outcome capture</h2>
        <p className="text-xs text-slate-500">Only enter confirmed outcomes from inspection or claims records. Duplicate outcome labels are rejected.</p>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th>Prediction</th><th>Entity</th><th>Value</th><th>Time</th><th>Outcome</th></tr></thead><tbody>
          {predictions.map((p) => <tr key={p.id} className="border-t"><td className="py-2">{p.prediction_type}<div className="font-mono text-xs">{String(p.model_version).slice(0, 16)}</div></td><td>{p.entity_id || 'n/a'}</td><td>{Number(p.predicted_value).toFixed(3)}</td><td>{new Date(p.prediction_timestamp).toLocaleString()}</td><td>{p.has_outcome ? 'Recorded' : <button className="text-blue-700 underline" onClick={() => recordOutcome(p)}>Record verified outcome</button>}</td></tr>)}
        </tbody></table></div>
      </section>
      {summary.limitations.map((limitation: string) => <p key={limitation} className="text-xs text-slate-500">{limitation}</p>)}
    </div>}
  </DashboardLayout>;
}
