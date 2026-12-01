'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import DashboardLayout from '@/components/layout/DashboardLayout';
import { ErrorAlert } from '@/components/ui/shared';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import RiskExplanationPanel, { RiskExplanation } from './RiskExplanationPanel';

type Truck={id:string;plate_number:string};
type DataQuality={status:string;missing_features?:string[];stale_sensors?:string[];invalid_sensors?:string[];
  inconsistent_sensors?:string[];out_of_distribution_inputs?:string[];last_valid_reading_age_seconds?:number|null;reasons?:string[]};
type ShelfLifeUncertainty={status:string;confidence:string;lower_hours?:number|null;upper_hours?:number|null;
  coverage?:number|null;calibrated:boolean;width_hours?:number|null;method?:string|null;prediction_method?:string;reasons?:string[]};
type Telemetry={timestamp:string;received_at?:string;source?:string;model_type?:string;shelf_life_model_type?:string;
  temperature:number;target_temp:number;humidity:number;door_open:boolean;spoilage_risk:number;
  shelf_life_remaining_hours:number;physics_remaining_hours?:number|null;equivalent_age_hours?:number|null;
  ml_residual_hours?:number|null;quality_retention_pct?:number;data_gap?:boolean;alert_message?:string;
  spoilage_risk_level?:string;explanation?:RiskExplanation;estimated_remaining_shelf_life_hours?:number;
  prediction_interval?:{lower_hours?:number|null;upper_hours?:number|null;coverage?:number|null;calibrated?:boolean};
  uncertainty?:ShelfLifeUncertainty;data_quality?:DataQuality;prediction_method?:string;prediction_timestamp?:string};
type InsuranceResult={truckId?:string;risk_score:number;risk_tier:string;explanation?:RiskExplanation};
type Assessment={severity:string;score:number|null;last_observed_at:string;model_version:string;factors:{code:string;points:number}[]};
type Trip={id:string;plate_number:string;status:string;truck_id:string};
type Rescue={severity:string;status:string;created_at:string;candidates:{id:string;warehouse_name:string;explanation?:string[]}[]};
type Result<T>={value:T|null;error?:string};

async function read<T>(path:string,signal:AbortSignal):Promise<Result<T>> {
  try {return {value:await apiFetch<T>(path,{signal})};}
  catch {return {value:null,error:'Source unavailable'};}
}
const date=(value:string) => new Date(value).toLocaleString();
const words=(value:string) => value.replaceAll('_',' ');

export default function IntelligenceDashboard({role}:{role:'owner'|'admin'}) {
  const {user,loading}=useAuth();
  const allowed=user?.role===role;
  const [trucks,setTrucks]=useState<Truck[]>([]);
  const [truck,setTruck]=useState('');
  const [error,setError]=useState('');
  const [telemetry,setTelemetry]=useState<Result<{telemetry:Telemetry|null}>|null>(null);
  const [maintenance,setMaintenance]=useState<Result<{assessments:Assessment[]}>|null>(null);
  const [rescue,setRescue]=useState<Result<Rescue[]>|null>(null);
  const [insurance,setInsurance]=useState<InsuranceResult|null>(null);
  const [insuranceError,setInsuranceError]=useState('');
  const [insuranceLoading,setInsuranceLoading]=useState(false);
  const base='/'+role;

  useEffect(()=>{
    if(!allowed) return;
    const abort=new AbortController();
    apiFetch<{trucks:Truck[]}>('/api/trips/resources',{signal:abort.signal}).then(
      data=>{if(!abort.signal.aborted)setTrucks(data.trucks);},
      error=>{if(!abort.signal.aborted)setError(error.message);});
    return ()=>abort.abort();
  },[allowed,user?.sub]);

  useEffect(()=>{
    setTelemetry(null);setMaintenance(null);setRescue(null);setInsurance(null);setInsuranceError('');
    if(!allowed || !truck) return;
    const abort=new AbortController();
    const signal=abort.signal;
    void read<{telemetry:Telemetry|null}>('/api/iot/telemetry/'+truck,signal)
      .then(value=>{if(!signal.aborted)setTelemetry(value);});
    void read<{assessments:Assessment[]}>('/api/maintenance/trucks/'+truck+'/history',signal)
      .then(value=>{if(!signal.aborted)setMaintenance(value);});
    void read<{trips:Trip[]}>('/api/trips?'+new URLSearchParams({truckId:truck,status:'IN_PROGRESS'}),signal)
      .then(async ({value,error})=>{
        const active=value?.trips[0];
        if(signal.aborted)return;
        const result=active ? await read<Rescue[]>('/api/trips/'+active.id+'/rescue',signal) : {value:null,error};
        if(!signal.aborted)setRescue(result);
      });
    return ()=>abort.abort();
  },[allowed,truck]);

  if(loading || !allowed)return null;
  const reading=telemetry?.value?.telemetry;
  const assessment=maintenance?.value?.assessments[0];
  const event=rescue?.value?.[0];
  async function explainInsurance() {
    if (!truck) return;
    setInsuranceLoading(true);setInsuranceError('');
    try {
      const result=await apiFetch<{insurance:InsuranceResult}>('/api/iot/insurance/'+truck+'/recalculate',{method:'POST'});
      setInsurance({...result.insurance,truckId:truck});
    } catch(error) {
      setInsuranceError(error instanceof Error ? error.message : 'Insurance explanation unavailable');
    } finally {setInsuranceLoading(false);}
  }
  return <DashboardLayout title="Intelligence Explanations" roleLabel={role==='admin'?'Administrator':'Fleet Owner'} navItems={[
    {href:base,label:'Overview',icon:''},{href:base+'/trips',label:'Trips',icon:''},
  ]}>
    <div className="space-y-4">
      <section className="card space-y-2 text-sm">
        <p>Review model inputs and feature contributions. Explanations describe model influence, not causation or confidence.</p>
        <label htmlFor="intelligence-truck" className="block">Truck</label>
        <select id="intelligence-truck" className="input-field" value={truck} onChange={event=>setTruck(event.target.value)}>
          <option value="">Select a truck</option>
          {trucks.map(truck=><option key={truck.id} value={truck.id}>{truck.plate_number}</option>)}
        </select>
        {error && <ErrorAlert message={error}/>}
      </section>
      {truck && <div className="grid gap-4 md:grid-cols-2">
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">Spoilage prediction and observed context</h2>
          {reading ? <>
            <p>{reading.model_type??'Model unavailable'} · reported source {reading.source??'unknown'} · observed {date(reading.timestamp)}</p>
            <p>{reading.data_quality?.status === 'stale' ? 'Stale observation' : 'Observation'} · Risk {Math.round(reading.spoilage_risk*100)}% · estimated shelf life {reading.shelf_life_remaining_hours} h</p>
            <div className="rounded border border-amber-300 bg-amber-50 p-3">
              <p className="font-semibold text-amber-950">Estimated remaining shelf life: {reading.estimated_remaining_shelf_life_hours ?? reading.shelf_life_remaining_hours} h</p>
              {reading.prediction_interval?.calibrated && reading.prediction_interval.lower_hours != null && reading.prediction_interval.upper_hours != null
                ? <p>Prediction range: {reading.prediction_interval.lower_hours}–{reading.prediction_interval.upper_hours} h ({Math.round((reading.prediction_interval.coverage ?? 0)*100)}% calibrated coverage)</p>
                : <p>Reliable prediction range unavailable; no calibrated interval is available.</p>}
              <p>Confidence: {(reading.uncertainty?.confidence ?? 'low').toUpperCase()} · data quality: {reading.data_quality?.status ?? 'unknown'} · method: {reading.prediction_method ?? reading.shelf_life_model_type ?? 'unknown'}</p>
              <p className="text-xs">Observation timestamp: {date(reading.timestamp)} · prediction generated: {date(reading.prediction_timestamp ?? reading.timestamp)}
                {reading.data_quality?.last_valid_reading_age_seconds != null
                  ? ` · ${Math.round(reading.data_quality.last_valid_reading_age_seconds)} seconds old` : ''}</p>
              {!!reading.uncertainty?.reasons?.length && <ul className="list-disc pl-5 text-xs">{reading.uncertainty.reasons.map((reason,index)=><li key={index}>{reason}</li>)}</ul>}
              {!!reading.data_quality?.reasons?.length && <ul className="list-disc pl-5 text-xs">{reading.data_quality.reasons.map((reason,index)=><li key={index}>{reason}</li>)}</ul>}
              <p className="mt-1 text-xs font-medium">Do not treat a positive point estimate as evidence that the shipment is safe.</p>
            </div>
            <RiskExplanationPanel title="Spoilage risk" riskScore={reading.spoilage_risk*100} riskTier={reading.spoilage_risk_level} explanation={reading.explanation}/>
            <p>Physics baseline {reading.physics_remaining_hours ?? 'unavailable'} h · residual correction {reading.ml_residual_hours ?? 'not trained'} h · final {reading.shelf_life_remaining_hours} h · model {reading.shelf_life_model_type ?? 'unknown'}</p>
            <p className={reading.data_gap ? 'font-semibold text-amber-700' : 'text-slate-600'}>Data quality: {reading.data_gap ? 'gap, ordering issue, or missing shipment identity' : 'no detected interval gap'} · source {reading.source ?? 'unknown'}{reading.source === 'fallback' ? ' (simulated)' : ''}</p>
            <p>Air {reading.temperature} °C · setpoint {reading.target_temp} °C · humidity {reading.humidity}% · presented door state {reading.door_open?'open':'closed'}</p>
            {reading.alert_message && <p>Operational advisory · {reading.alert_message}</p>}
            <p className="text-slate-600">The backend may apply temperature and door guardrails. Input values can include gateway defaults and sensor provenance does not establish physical-device identity.</p>
          </> : <p>{telemetry?.error || (telemetry ? 'No cached observation.' : 'Loading observation…')}</p>}
        </section>
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold"><Link className="underline" href={base+'/maintenance'}>Maintenance health</Link></h2>
          {assessment ? <>
            <p>{assessment.score ?? 'Unscored'} · {words(assessment.severity)} · {assessment.model_version} · observed {date(assessment.last_observed_at)}</p>
            <p>{Date.now()-Date.parse(assessment.last_observed_at)>900000?'Stale assessment':'Recent assessment'} · deterministic deductions</p>
            <ul className="list-disc pl-5">{assessment.factors.map((factor,i)=><li key={i}>{words(factor.code)} · {factor.points} points</li>)}</ul>
          </> : <p>{maintenance?.error || (maintenance ? 'No assessment recorded.' : 'Loading assessment…')}</p>}
        </section>
        <section className="card space-y-2 text-sm md:col-span-2">
          <h2 className="font-semibold"><Link className="underline" href={base+'/trips'}>Rescue recommendation factors</Link></h2>
          {event ? <>
            <p>{event.severity} · {words(event.status)} · evaluated {date(event.created_at)}</p>
            {event.candidates.map(candidate=><details key={candidate.id}><summary>{candidate.warehouse_name}</summary>
              <ul className="list-disc pl-5">{Array.isArray(candidate.explanation) && candidate.explanation.map((line,i)=><li key={i}>{line}</li>)}</ul>
            </details>)}
          </> : <p>{rescue?.error || (rescue ? 'No recorded recommendation for an open trip.' : 'Loading rescue context…')}</p>}
        </section>
      </div>}
      {truck && <section className="card space-y-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Insurance risk explanation</h2>
          <button className="btn-primary text-xs" disabled={insuranceLoading || !truck} onClick={explainInsurance}>
            {insuranceLoading?'Calculating…':'Recalculate and explain'}
          </button>
        </div>
        <p className="text-slate-600">This runs the existing authorized insurance recalculation; it may update the saved premium.</p>
        {insuranceError && <p className="text-rose-700">{insuranceError}</p>}
        {insurance?.truckId===truck && <RiskExplanationPanel title="Insurance risk" riskScore={insurance.risk_score} riskTier={insurance.risk_tier} explanation={insurance.explanation}/>}
      </section>}
      <section className="card grid gap-4 text-sm md:grid-cols-3">
        <div><h2 className="font-semibold"><Link className="underline" href={base+'/fleet-optimization'}>Fleet allocation</Link></h2><p>In each plan, expand the rankings for cost, distance, duration, shelf-life reserve and equipment deductions. Missing road estimates or unsuitable trucks remove pairings.</p></div>
        <div><h2 className="font-semibold"><Link className="underline" href={base+'/digital-twin'}>Digital Twin</Link></h2><p>What-if temperature and financial comparisons use operator-entered assumptions and a recent sensor seed. Model outputs are hypothetical and lack field calibration.</p></div>
        {role==='admin' && <div><h2 className="font-semibold"><Link className="underline" href="/admin/insurance-signals">Insurance signal review</Link></h2><p>Review case-specific rule contributions, sample coverage and human decisions. Scores do not determine fraud or change insurance outcomes.</p></div>}
      </section>
    </div>
  </DashboardLayout>;
}
