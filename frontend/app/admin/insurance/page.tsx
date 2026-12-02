'use client';

import { Fragment, useEffect, useState } from 'react';
import { useAuth, apiFetch } from '@/lib/auth';
import { useRouter } from 'next/navigation';
import DashboardLayout from '@/components/layout/DashboardLayout';
import { openColdChainPdfReport } from '@/lib/pdf-report';
import {
  Spinner,
  EmptyState,
  ErrorAlert,
  SuccessAlert,
  Modal,
  formatDateTime,
} from '@/components/ui/shared';

const NAV = [
  { href: '/admin', label: 'Overview', icon: '◈' },
  { href: '/admin/owners', label: 'Owners', icon: '🏢' },
  { href: '/admin/trucks', label: 'Trucks', icon: '🚛' },
  { href: '/admin/insurance', label: 'LSTM Insurance', icon: '🛡️' },
  { href: '/admin/users', label: 'Drivers', icon: '👤' },
  { href: '/admin/activity', label: 'Activity Log', icon: '📋' },
];

export default function AdminInsurancePage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [trucks, setTrucks] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [fetching, setFetching] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [recalcId, setRecalcId] = useState<string | null>(null);
  const [reviews, setReviews] = useState<Record<string, any>>({});

  // Edit base price modal
  const [editingTruck, setEditingTruck] = useState<any>(null);
  const [basePriceInput, setBasePriceInput] = useState('450');
  const [savingPrice, setSavingPrice] = useState(false);

  useEffect(() => {
    if (!loading && (!user || user.role !== 'admin')) router.replace('/login');
  }, [user, loading, router]);

  async function fetchAll() {
    setFetching(true);
    try {
      const [tData, lData] = await Promise.all([
        apiFetch('/api/admin/trucks'),
        apiFetch('/api/admin/lstm-logs').catch(() => []),
      ]);
      setTrucks(Array.isArray(tData) ? tData.filter((t: any) => t.active) : []);
      setLogs(Array.isArray(lData) ? lData : []);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setFetching(false);
    }
  }

  useEffect(() => {
    if (user?.role === 'admin') {
      fetchAll();
      const timer = setInterval(fetchAll, 30000);
      return () => clearInterval(timer);
    }
  }, [user]);

  async function handleSaveBasePrice(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTruck) return;
    setSavingPrice(true);
    setError('');
    try {
      const val = parseFloat(basePriceInput);
      if (!Number.isFinite(val) || val <= 0) throw new Error('Enter a valid positive base price.');
      await apiFetch(`/api/admin/trucks/${editingTruck.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ base_insurance_price: val }),
      });
      await apiFetch(`/api/iot/insurance/${editingTruck.id}/recalculate`, { method: 'POST' });
      setSuccess(`Configured base price for ${editingTruck.plate_number}; review the pricing status before treating it as a quote.`);
      setEditingTruck(null);
      await fetchAll();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingPrice(false);
    }
  }

  async function handleRecalculate(truckId: string, plate: string) {
    setRecalcId(truckId);
    setError('');
    try {
      const res = await apiFetch(`/api/iot/insurance/${truckId}/recalculate`, { method: 'POST' });
      const ins = res.insurance || res;
      setReviews((current) => ({ ...current, [truckId]: ins }));
      setSuccess(ins.pricing_status === 'validated_expected_loss'
        ? `Validated expected-loss estimate updated for ${plate}: ${ins.currency || 'INR'} ${ins.estimated_premium}.`
        : `Risk review completed for ${plate}; no insurance quote was produced (${ins.pricing_status || 'pricing status unavailable'}).`);
      await fetchAll();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRecalcId(null);
    }
  }

  if (loading || !user) return null;

  const baseValues = trucks.filter((t) => t.base_insurance_price != null).map((t) => Number(t.base_insurance_price)).filter(Number.isFinite);
  const storedValues = trucks.filter((t) => t.current_insurance_price != null).map((t) => Number(t.current_insurance_price)).filter(Number.isFinite);
  const avgBase = baseValues.length ? (baseValues.reduce((sum, value) => sum + value, 0) / baseValues.length).toFixed(2) : 'Unavailable';
  const avgPred = storedValues.length ? (storedValues.reduce((sum, value) => sum + value, 0) / storedValues.length).toFixed(2) : 'Unavailable';

  const companiesMap = new Map<string, any[]>();
  for (const t of trucks) {
    const companyName = t.owner_name || 'Unassigned Company';
    if (!companiesMap.has(companyName)) companiesMap.set(companyName, []);
    companiesMap.get(companyName)!.push(t);
  }
  const companiesList = Array.from(companiesMap.entries());

  function printAllCompaniesPdf() {
    openColdChainPdfReport({
      title: 'All Companies & Every Truck — LSTM Insurance & Spoilage Report',
      subtitle: `Covers ${companiesList.length} companies and ${trucks.length} trucks with 1-minute Neon DB LSTM logs.`,
      trucks,
      logs,
      groupByCompany: true,
    });
  }

  function printCompanyPdf(companyName: string, companyTrucks: any[]) {
    const companyLogs = logs.filter((l) =>
      companyTrucks.some((t) => t.id === l.truck_id || t.plate_number === l.plate_number),
    );
    openColdChainPdfReport({
      title: `Company Fleet Report — ${companyName}`,
      subtitle: `${companyTrucks.length} truck(s) · 1-minute SpoilageLSTM & InsuranceLSTM audit`,
      trucks: companyTrucks,
      logs: companyLogs,
      groupByCompany: false,
    });
  }

  function printTruckPdf(truck: any) {
    const truckLogs = logs.filter((l) => l.truck_id === truck.id || l.plate_number === truck.plate_number);
    openColdChainPdfReport({
      title: `Truck Report — ${truck.plate_number}`,
      subtitle: `Company: ${truck.owner_name || '—'} · ${truck.type || 'Cold Reefer'}`,
      trucks: [truck],
      logs: truckLogs,
      groupByCompany: false,
    });
  }

  return (
    <DashboardLayout navItems={NAV} title="Insurance Risk Review" roleLabel="Administrator">
      <div className="space-y-6">
        {error && <ErrorAlert message={error} />}
        {success && <SuccessAlert message={success} />}
        <div className="rounded border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          No genuine claims labels or actuarially approved loss assumptions are configured. Existing stored premium values are legacy records, not new model quotes; recalculation does not change them. Any demo multiplier is illustrative only.
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium" style={{ color: 'var(--color-ink)' }}>
              Baseline risk scores, structured-model status, and legacy premium records
            </p>
            <p className="text-xs" style={{ color: 'var(--color-slate)' }}>
              Set real truck base prices, inspect SpoilageLSTM (good vs. bad environment) predictions, and print PDF reports.
            </p>
          </div>
          <div className="no-print flex items-center gap-2">
            <button onClick={fetchAll} className="btn-ghost text-xs">
              Refresh
            </button>
            <button onClick={printAllCompaniesPdf} className="btn-primary text-xs">
              🖨️ All Companies & Trucks PDF
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="card p-4">
            <p className="text-2xl font-bold tabular-nums">{trucks.length}</p>
            <p className="text-xs uppercase tracking-wide mt-1" style={{ color: 'var(--color-slate)' }}>Active Trucks</p>
          </div>
          <div className="card p-4">
            <p className="text-2xl font-bold tabular-nums">{avgBase !== 'Unavailable' ? `₹${avgBase} INR` : avgBase}</p>
            <p className="text-xs uppercase tracking-wide mt-1" style={{ color: 'var(--color-slate)' }}>Avg Configured Base</p>
          </div>
          <div className="card p-4">
              <p className="text-2xl font-bold tabular-nums" style={{ color: 'var(--color-gold)' }}>{avgPred !== 'Unavailable' ? `₹${avgPred} INR` : avgPred}</p>
            <p className="text-xs uppercase tracking-wide mt-1" style={{ color: 'var(--color-slate)' }}>Avg Stored Premium (Legacy)</p>
          </div>
          <div className="card p-4">
            <p className="text-2xl font-bold tabular-nums">{logs.length}</p>
            <p className="text-xs uppercase tracking-wide mt-1" style={{ color: 'var(--color-slate)' }}>1-Min LSTM Logs (Neon DB)</p>
          </div>
        </div>

        {/* Per-Company PDF Export Cards */}
        {companiesList.length > 0 && (
          <div className="no-print card p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold">Generate PDF Report by Company</h2>
              <span className="text-xs" style={{ color: 'var(--color-slate)' }}>{companiesList.length} companies</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {companiesList.map(([companyName, companyTrucks]) => (
                <div key={companyName} className="p-3 rounded border flex items-center justify-between gap-2" style={{ borderColor: 'var(--color-hairline)', background: 'var(--color-ivory)' }}>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{companyName}</p>
                    <p className="text-xs" style={{ color: 'var(--color-slate)' }}>{companyTrucks.length} truck(s)</p>
                  </div>
                  <button
                    onClick={() => printCompanyPdf(companyName, companyTrucks)}
                    className="btn-ghost text-xs whitespace-nowrap"
                  >
                    🖨️ Company PDF
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Truck Base & LSTM Predicted Insurance Table */}
        <div className="card p-0 overflow-x-auto">
          <div className="px-6 py-4 border-b" style={{ borderColor: 'var(--color-hairline)' }}>
            <h2 className="text-sm font-semibold">Stored Premium Records and Baseline Risk Scores</h2>
          </div>
          {fetching ? <Spinner /> : trucks.length === 0 ? (
            <EmptyState message="No active trucks found." icon="🛡️" />
          ) : (
            <table className="data-table min-w-[960px]">
              <thead>
                <tr>
                  <th>Plate</th>
                  <th>Owner / Company</th>
                  <th>Admin Base Price</th>
                  <th>Legacy Stored Premium</th>
                  <th>Risk Score</th>
                  <th>Legacy Status</th>
                  <th className="no-print">Actions</th>
                </tr>
              </thead>
              <tbody>
                {trucks.map((t) => {
                  const base = t.base_insurance_price == null ? Number.NaN : Number(t.base_insurance_price);
                  const curr = t.current_insurance_price == null ? Number.NaN : Number(t.current_insurance_price);
                  return (
                    <Fragment key={t.id}>
                    <tr key={t.id}>
                      <td className="font-mono font-semibold">{t.plate_number}</td>
                      <td>{t.owner_name || '—'}</td>
                      <td className="font-mono tabular-nums">{Number.isFinite(base) ? `₹${base.toFixed(2)}/mo INR` : 'Unavailable'}</td>
                      <td className="font-mono font-semibold tabular-nums">{Number.isFinite(curr) ? `₹${curr.toFixed(2)}/mo INR` : 'Unavailable'}</td>
                      <td className="font-mono tabular-nums">{t.insurance_risk_score != null ? `${Number(t.insurance_risk_score).toFixed(1)} / 100` : 'Unavailable'}</td>
                      <td>
                        <span className="text-xs font-semibold uppercase px-2 py-0.5 rounded" style={{ background: 'var(--color-ivory)' }}>
                          {t.insurance_status || 'standard'}
                        </span>
                      </td>
                      <td className="no-print">
                        <div className="flex gap-2">
                          <button
                            className="btn-ghost text-xs"
                            onClick={() => {
                              setEditingTruck(t);
                              setBasePriceInput(String(Number.isFinite(base) ? base : 450));
                            }}
                          >
                            Set Base Price
                          </button>
                          <button
                            className="btn-primary text-xs"
                            disabled={recalcId === t.id}
                            onClick={() => handleRecalculate(t.id, t.plate_number)}
                          >
                            {recalcId === t.id ? 'Running…' : 'Review Risk'}
                          </button>
                          <button
                            className="btn-ghost text-xs whitespace-nowrap"
                            onClick={() => printTruckPdf(t)}
                          >
                            🖨️ Truck PDF
                          </button>
                        </div>
                      </td>
                    </tr>
                    {reviews[t.id] && <tr key={`${t.id}-review`}>
                      <td colSpan={7} className="bg-amber-50 text-xs text-amber-950">
                        <div className="space-y-1 p-3">
                          <p className="font-semibold">Pricing: {reviews[t.id].pricing_status || 'unavailable'} · Baseline score: {reviews[t.id].risk_score ?? 'Unavailable'} / 100 · calibrated claim probability: {reviews[t.id].calibrated_claim_probability != null ? `${(reviews[t.id].calibrated_claim_probability * 100).toFixed(1)}%` : 'Unavailable'}</p>
                          <p>Multiplier: {reviews[t.id].premium_multiplier ?? 'Unavailable'} · estimated premium: {reviews[t.id].estimated_premium != null ? `${reviews[t.id].currency || 'INR'} ${reviews[t.id].estimated_premium}` : 'Unavailable'} · model: {reviews[t.id].model_info?.structured_model_status || 'unavailable'} · calibration: {reviews[t.id].model_info?.calibration_status || 'unavailable'}</p>
                          <p>Contributors to {reviews[t.id].model_info?.factors_explained_output || 'the baseline risk score'}:</p>
                          {(reviews[t.id].top_risk_factors || []).slice(0, 5).map((factor: any, index: number) => <span key={index} className="mr-3">{factor.label || factor.feature}: {factor.impact}</span>)}
                          {(reviews[t.id].warnings || []).map((warning: string, index: number) => <p key={index} className="font-medium">{warning}</p>)}
                          <p>Feature contributions describe model influence, not causation. Stored premiums are not new quotes.</p>
                        </div>
                      </td>
                    </tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* 1-Minute Neon DB LSTM Logs */}
        <div className="card p-0 overflow-x-auto">
          <div className="px-6 py-4 border-b" style={{ borderColor: 'var(--color-hairline)' }}>
            <h2 className="text-sm font-semibold">Per-Minute LSTM Spoilage & Insurance Log (Neon DB)</h2>
          </div>
          {fetching ? <Spinner /> : logs.length === 0 ? (
            <EmptyState message="No per-minute LSTM logs recorded yet. Start a trip or stream IoT telemetry." icon="📊" />
          ) : (
            <table className="data-table min-w-[1120px]">
              <thead>
                <tr>
                  <th>Recorded At</th>
                  <th>Truck</th>
                  <th>Owner</th>
                  <th>Temp / Target</th>
                  <th>Humidity</th>
                  <th>Spoilage Risk</th>
                  <th>Good Env RSL</th>
                  <th>Bad Env RSL</th>
                  <th>Legacy Premium Record</th>
                  <th>Model</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((row) => (
                  <tr key={row.id} className="text-xs">
                    <td className="font-mono whitespace-nowrap">{formatDateTime(row.recorded_at)}</td>
                    <td className="font-mono font-semibold">{row.plate_number}</td>
                    <td>{row.owner_name || '—'}</td>
                    <td className="tabular-nums">{row.temperature}°C / {row.target_temp}°C</td>
                    <td className="tabular-nums">{row.humidity}%</td>
                    <td>
                      <span className="font-semibold">{row.spoilage_risk_level}</span> ({row.spoilage_risk})
                    </td>
                    <td className="tabular-nums" style={{ color: 'var(--status-available)' }}>
                      {row.good_env_rsl_hours ?? row.rsl_hours ?? '—'} hrs
                    </td>
                    <td className="tabular-nums" style={{ color: 'var(--status-issue)' }}>
                      {row.bad_env_rsl_hours ?? '—'} hrs
                    </td>
                    <td className="font-mono font-semibold tabular-nums">
                      {row.predicted_insurance_price != null ? `₹${Number(row.predicted_insurance_price).toFixed(2)}/mo INR (legacy)` : 'No validated quote'}
                    </td>
                    <td className="font-mono text-[11px]">{row.model_type || 'PyTorch-LSTM'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {editingTruck && (
        <Modal title={`Set Real Base Price — ${editingTruck.plate_number}`} onClose={() => setEditingTruck(null)}>
          <form onSubmit={handleSaveBasePrice} className="space-y-4">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide mb-1" style={{ color: 'var(--color-slate)' }}>
                Monthly Base Insurance Price (INR ₹)
              </label>
              <input
                type="number"
                step="0.01"
                min="50"
                required
                value={basePriceInput}
                onChange={(e) => setBasePriceInput(e.target.value)}
                className="input-field font-mono text-lg"
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button type="submit" className="btn-primary flex-1" disabled={savingPrice}>
                {savingPrice ? 'Saving…' : 'Save Base Configuration'}
              </button>
              <button type="button" className="btn-ghost flex-1" onClick={() => setEditingTruck(null)}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </DashboardLayout>
  );
}
