type Factor = {
  feature: string;
  label: string;
  value: number;
  unit: string;
  attribution_value: number;
  shap_value?: number;
  impact: 'increases_risk' | 'decreases_risk';
  impact_level: 'high' | 'medium' | 'low';
};

export type RiskExplanation = {
  status: 'available' | 'unavailable' | 'failed' | string;
  method?: string | null;
  model_type?: string;
  explained_output?: string;
  prediction_score?: number;
  base_value?: number | null;
  top_factors?: Factor[];
  recommended_actions?: string[];
  approximate?: boolean | null;
  disclaimer?: string;
};

export default function RiskExplanationPanel({
  title,
  riskScore,
  riskTier,
  explanation,
}: {
  title: string;
  riskScore: number;
  riskTier?: string;
  explanation?: RiskExplanation | null;
}) {
  if (!explanation || explanation.status !== 'available') {
    return (
      <section className="rounded border border-slate-200 bg-slate-50 p-3 text-sm">
        <h3 className="font-semibold text-slate-800">{title} · {riskScore.toFixed(1)}{title.includes('Spoilage') ? '%' : '/100'}</h3>
        <p className="mt-1 text-slate-600">Explanation {explanation?.status ?? 'unavailable'}{riskTier ? ` · ${riskTier}` : ''}. The risk prediction remains available.</p>
      </section>
    );
  }

  const factors = explanation.top_factors ?? [];
  const maxImpact = Math.max(0, ...factors.map((factor) => Math.abs(factor.attribution_value)));
  return (
    <section className="rounded border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold text-slate-900">{title}: {riskScore.toFixed(1)}{title.includes('Spoilage') ? '%' : '/100'}</h3>
        <span className="text-xs text-slate-600">{riskTier ?? explanation.model_type} · {explanation.method}{explanation.approximate ? ' (approximate)' : ''}</span>
      </div>
      {factors.length ? <ul className="mt-3 space-y-2">
        {factors.map((factor) => {
          const positive = factor.impact === 'increases_risk';
          const width = maxImpact ? Math.max(3, Math.abs(factor.attribution_value) / maxImpact * 100) : 0;
          return <li key={factor.feature} className="rounded bg-slate-50 p-2">
            <div className="flex justify-between gap-2">
              <span className="font-medium text-slate-800">{factor.label}</span>
              <span className={`text-xs font-semibold ${positive ? 'text-rose-700' : 'text-emerald-700'}`}>
                {positive ? 'Increases risk' : 'Reduces risk'} · {factor.impact_level}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-600">
              <span>{factor.value.toFixed(3)} {factor.unit}</span>
              <span>{factor.shap_value === undefined ? 'Attribution' : 'SHAP'} {factor.attribution_value > 0 ? '+' : ''}{factor.attribution_value.toFixed(3)}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded bg-slate-200">
              <div className={`h-full ${positive ? 'bg-rose-500' : 'bg-emerald-500'}`} style={{ width: `${width}%` }} />
            </div>
          </li>;
        })}
      </ul> : <p className="mt-2 text-slate-600">No material feature contributions were available.</p>}
      {!!explanation.recommended_actions?.length && <div className="mt-3">
        <h4 className="font-semibold text-slate-800">Advisory actions</h4>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-700">
          {explanation.recommended_actions.map((action) => <li key={action}>{action}</li>)}
        </ul>
      </div>}
      <p className="mt-3 text-xs text-slate-500">{explanation.disclaimer ?? 'Feature contributions indicate model influence, not causation.'}</p>
    </section>
  );
}
