import { BadRequestException, ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { NeonService } from '../neon/neon.service';

export type CopilotActor = { sub: string; role: string };
type Args = Record<string, unknown>;
type Handler = (args: Args, actor: CopilotActor) => Promise<unknown>;
type Tool = { name: string; description: string; parameters: Record<string, unknown>; handler: Handler };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TEMPERATURE_DEVIATION_C = 1;
function staleMinutes() {
  const configured = Number(process.env.COPILOT_TELEMETRY_STALE_MINUTES);
  return Number.isFinite(configured) ? Math.min(120, Math.max(1, configured)) : 15;
}
const OBJECT = 'OBJECT';
const STRING = 'STRING';
const INTEGER = 'INTEGER';

function schema(properties: Record<string, unknown>, required: string[] = []) {
  return { type: OBJECT, properties, ...(required.length ? { required } : {}) };
}

function asArgs(value: unknown, allowed: string[]): Args {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Tool arguments must be an object.');
  const args = value as Args;
  if (Object.keys(args).some(key => !allowed.includes(key))) throw new BadRequestException('Tool arguments contain unsupported fields.');
  return args;
}

function optionalUuid(args: Args, key: string) {
  const value = args[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException(`${key} must be a valid identifier.`);
  return value.toLowerCase();
}

function optionalText(args: Args, key: string, maximum: number) {
  const value = args[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum) {
    throw new BadRequestException(`${key} must be text of at most ${maximum} characters.`);
  }
  return value.trim();
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number, label: string) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    throw new BadRequestException(`${label} must be an integer from ${minimum} to ${maximum}.`);
  }
  return Number(value);
}

function isoInstant(value: unknown, label: string) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new BadRequestException(`${label} must be a timezone-qualified timestamp.`);
  }
  return new Date(value).toISOString();
}

function hoursUntil(value: string | Date | null, now: number) {
  if (!value) return null;
  const instant = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(instant) ? Math.round((instant - now) / 36_000) / 100 : null;
}

function freshness(timestamp: string | Date | null, now: number, staleAfterMinutes = staleMinutes()) {
  const ageMinutes = timestamp ? Math.round((now - new Date(timestamp).getTime()) / 600) / 100 : null;
  return { ageMinutes, status: ageMinutes === null ? 'missing' : ageMinutes < -1 ? 'invalid_future_timestamp' : ageMinutes > staleAfterMinutes ? 'stale' : 'fresh' };
}

@Injectable()
export class CopilotToolsService {
  private readonly logger = new Logger(CopilotToolsService.name);
  private readonly tools: Tool[];

  constructor(private readonly neon: NeonService) {
    this.tools = [
      {
        name: 'get_truck_spoilage_risk',
        description: 'Read persisted spoilage risk and latest telemetry for trucks in the authenticated owner fleet. Risk belongs to the latest telemetry observation, not inherently to the truck. Sort highest first by default.',
        parameters: schema({ truckId: { type: STRING, description: 'Optional truck UUID filter.' }, plateNumber: { type: STRING, description: 'Optional exact plate number filter.' }, limit: { type: INTEGER, description: 'Maximum results, 1 to 20; defaults to 10.' } }),
        handler: (args, actor) => this.getTruckRisk(args, actor),
      },
      {
        name: 'get_truck_insurance_status',
        description: 'Read the persisted insurance price, tier/status and risk score for trucks in the authenticated fleet. The application does not retain a complete premium-change explanation history, so report that limitation rather than inventing a cause.',
        parameters: schema({ truckId: { type: STRING, description: 'Optional truck UUID filter.' }, plateNumber: { type: STRING, description: 'Optional exact plate number filter.' }, limit: { type: INTEGER, description: 'Maximum results, 1 to 20; defaults to 10.' } }),
        handler: (args, actor) => this.getTruckInsurance(args, actor),
      },
      {
        name: 'explain_truck_risk',
        description: 'Retrieve factual telemetry evidence for one truck: recent temperature readings, deviations from recorded target, persisted spoilage outputs, current trip, and freshness. This is operational evidence, not causal or SHAP attribution.',
        parameters: schema({ truckId: { type: STRING, description: 'Truck UUID, if known.' }, plateNumber: { type: STRING, description: 'Exact plate number, if known.' } }),
        handler: (args, actor) => this.explainTruckRisk(args, actor),
      },
      {
        name: 'rank_shipments_for_delivery',
        description: 'Rank pending or actively assigned fleet shipments by open deadline and nominal shelf-life cutoff, then existing priority and latest persisted risk as tie-breakers. Does not invent route ETA; each result states whether arrival feasibility was evaluated.',
        parameters: schema({ limit: { type: INTEGER, description: 'Maximum results, 1 to 20; defaults to 10.' } }),
        handler: (args, actor) => this.rankShipments(args, actor),
      },
      {
        name: 'find_temperature_violations',
        description: 'Find persisted telemetry readings more than 1 C from the recorded truck target, matching the existing ingestion guard. Specify windowHours (1 to 168), or explicit startTime and endTime. Optional truckId and shipmentId filters are scoped to the authenticated fleet.',
        parameters: schema({
          windowHours: { type: INTEGER, description: 'Hours before now; defaults to 1. Maximum 168.' },
          startTime: { type: STRING, description: 'Optional timezone-qualified window start; use with endTime.' },
          endTime: { type: STRING, description: 'Optional timezone-qualified window end; use with startTime.' },
          truckId: { type: STRING, description: 'Optional truck UUID.' },
          plateNumber: { type: STRING, description: 'Optional exact plate number.' },
          shipmentId: { type: STRING, description: 'Optional fleet shipment UUID.' },
        }),
        handler: (args, actor) => this.findViolations(args, actor),
      },
      {
        name: 'build_shipment_rescue_plan',
        description: 'Build an advisory plan from a persisted fleet shipment, its linked active trip, latest persisted telemetry, and any existing valid rescue candidates. It never dispatches, reroutes, or changes records and never invents a cold-storage facility.',
        parameters: schema({ shipmentId: { type: STRING, description: 'Fleet shipment UUID, if known.' }, reference: { type: STRING, description: 'Exact fleet shipment reference, if known.' } }),
        handler: (args, actor) => this.buildRescuePlan(args, actor),
      },
    ];
  }

  declarations() {
    return this.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
  }

  async execute(name: string, rawArgs: unknown, actor: CopilotActor): Promise<unknown> {
    if (!actor || !['owner', 'admin'].includes(actor.role)) throw new ForbiddenException('Only owners and administrators may access operations tools.');
    if (!UUID.test(actor.sub || '')) throw new BadRequestException('Authenticated user scope is invalid.');
    const tool = this.tools.find(item => item.name === name);
    if (!tool) throw new BadRequestException('Requested operational tool is not allowed.');
    try {
      return await this.withTimeout(tool.handler(asArgs(rawArgs, Object.keys((tool.parameters.properties as Record<string, unknown>) || {})), actor));
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.warn(JSON.stringify({ event: 'copilot_tool_error', tool: name, code: (error as { code?: string })?.code || 'query_error' }));
      throw new ServiceUnavailableException('Operational data lookup failed. Try again later.');
    }
  }

  private async withTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        work,
        new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new ServiceUnavailableException('Operational data lookup timed out.')), 5000); }),
      ]);
    } finally { clearTimeout(timer!); }
  }

  private async query<T>(statement: string, values: unknown[]): Promise<T[]> {
    const sql = this.neon.getSql();
    if (!sql) throw new ServiceUnavailableException('Operational database is unavailable.');
    return sql(statement, values) as Promise<T[]>;
  }

  private scope(actor: CopilotActor) { return actor.role === 'admin' ? null : actor.sub; }

  private async getTruckRisk(raw: Args, actor: CopilotActor) {
    const args = asArgs(raw, ['truckId', 'plateNumber', 'limit']);
    const truckId = optionalUuid(args, 'truckId');
    const plateNumber = optionalText(args, 'plateNumber', 50);
    const limit = boundedInteger(args.limit, 10, 1, 20, 'limit');
    const now = Date.now();
    const rows = await this.query<any>(
      `SELECT t.id AS truck_id, t.plate_number, tr.id AS shipment_trip_id, tr.status AS trip_status,
          tr.cargo_type, tr.destination,
          h.spoilage_risk::float8 AS risk_score, h.spoilage_risk_level AS risk_category,
          h.rsl_hours::float8 AS remaining_shelf_life_hours, h.temperature::float8 AS temperature_c,
          h.target_temp::float8 AS target_temperature_c, h.humidity::float8 AS humidity_pct,
          h.door_open,h.model_type,h.recorded_at AT TIME ZONE 'UTC' AS risk_prediction_at,
          latest.source AS telemetry_source, latest.telemetry_at AS current_telemetry_at
       FROM trucks t
       LEFT JOIN LATERAL (SELECT x.id, x.status, x.cargo_type, x.destination FROM trips x
         WHERE x.truck_id=t.id AND x.status IN ('ASSIGNED','IN_PROGRESS') ORDER BY x.assigned_at DESC LIMIT 1) tr ON true
       LEFT JOIN LATERAL (SELECT y.spoilage_risk, y.spoilage_risk_level, y.rsl_hours, y.temperature,
         y.target_temp, y.humidity, y.door_open,y.model_type,y.recorded_at FROM trip_telemetry_history y
         WHERE y.truck_id=t.id AND y.recorded_at <= clock_timestamp() ORDER BY y.recorded_at DESC LIMIT 1) h ON true
       LEFT JOIN truck_latest_telemetry latest ON latest.truck_id=t.id
       WHERE t.active AND ($1::uuid IS NULL OR t.owner_id=$1::uuid)
         AND ($2::uuid IS NULL OR t.id=$2::uuid)
         AND ($3::text IS NULL OR lower(t.plate_number)=lower($3::text))
       ORDER BY h.spoilage_risk DESC NULLS LAST, t.plate_number LIMIT $4`,
      [this.scope(actor), truckId, plateNumber, limit],
    );
    return {
      status: rows.some(row => row.risk_score !== null) ? 'available' : 'no_persisted_risk',
      aggregation: 'Latest persisted telemetry risk per truck; this is not a shipment-level risk aggregation.',
      telemetryFreshnessThresholdMinutes: staleMinutes(),
      results: rows.map(row => ({ ...row,
        riskFreshness: freshness(row.risk_prediction_at, now), telemetryFreshness: freshness(row.current_telemetry_at, now),
        riskSource: row.risk_score === null ? 'unavailable' : 'trip_telemetry_history',
        telemetryProvenance: row.telemetry_source === 'fallback' ? 'simulator_fallback' : row.telemetry_source === 'sensor' ? 'physical_sensor' : 'unknown_or_legacy' })),
    };
  }

  private async getTruckInsurance(raw: Args, actor: CopilotActor) {
    const args = asArgs(raw, ['truckId', 'plateNumber', 'limit']);
    const truckId = optionalUuid(args, 'truckId');
    const plateNumber = optionalText(args, 'plateNumber', 50);
    const limit = boundedInteger(args.limit, 10, 1, 20, 'limit');
    const rows = await this.query<any>(
      `SELECT t.id AS truck_id,t.plate_number,t.base_insurance_price::float8 AS base_price,
          t.current_insurance_price::float8 AS current_price,t.insurance_risk_score::float8 AS risk_score,
          t.insurance_status,
          h.predicted_insurance_price::float8 AS latest_predicted_price,
          h.insurance_risk_score::float8 AS latest_telemetry_insurance_risk,
          h.model_type AS latest_model_type,h.recorded_at AT TIME ZONE 'UTC' AS latest_prediction_at
       FROM trucks t
       LEFT JOIN LATERAL (SELECT x.predicted_insurance_price,x.insurance_risk_score,x.model_type,x.recorded_at
         FROM trip_telemetry_history x WHERE x.truck_id=t.id ORDER BY x.recorded_at DESC LIMIT 1) h ON true
       WHERE t.active AND ($1::uuid IS NULL OR t.owner_id=$1::uuid)
         AND ($2::uuid IS NULL OR t.id=$2::uuid)
         AND ($3::text IS NULL OR lower(t.plate_number)=lower($3::text))
       ORDER BY t.insurance_risk_score DESC,t.plate_number LIMIT $4`, [this.scope(actor),truckId,plateNumber,limit]);
    return { status: rows.length ? 'available' : 'no_trucks',
      pricingChangeHistoryAvailable: false,
      warning: 'The database stores current/base price and current risk status, but not a complete price-change audit trail or per-feature premium explanation.',
      dataSource: 'trucks and latest trip_telemetry_history insurance fields', results: rows };
  }

  private async explainTruckRisk(raw: Args, actor: CopilotActor) {
    const args = asArgs(raw, ['truckId', 'plateNumber']);
    const truckId = optionalUuid(args, 'truckId');
    const plateNumber = optionalText(args, 'plateNumber', 50);
    if (!truckId && !plateNumber) throw new BadRequestException('Provide truckId or plateNumber.');
    const now = Date.now();
    const rows = await this.query<any>(
      `SELECT t.id AS truck_id, t.plate_number, t.target_temp_c::float8 AS truck_target_c,
          tr.id AS active_trip_id, tr.status AS trip_status, tr.cargo_type, tr.origin, tr.destination,
          h.recorded_at AT TIME ZONE 'UTC' AS telemetry_at, h.temperature::float8 AS temperature_c,
          h.target_temp::float8 AS recorded_target_c, h.humidity::float8 AS humidity_pct,
          h.door_open,h.model_type,h.route_recommendation,
          h.spoilage_risk::float8 AS risk_score, h.spoilage_risk_level AS risk_category,
          h.rsl_hours::float8 AS remaining_shelf_life_hours,
          ABS(h.temperature-h.target_temp)::float8 AS deviation_c,
          latest.source AS telemetry_source, latest.telemetry_at AS current_telemetry_at
       FROM trucks t
       LEFT JOIN LATERAL (SELECT x.id,x.status,x.cargo_type,x.origin,x.destination FROM trips x
         WHERE x.truck_id=t.id AND x.status IN ('ASSIGNED','IN_PROGRESS') ORDER BY x.assigned_at DESC LIMIT 1) tr ON true
       LEFT JOIN LATERAL (SELECT y.recorded_at,y.temperature,y.target_temp,y.humidity,y.door_open,
         y.spoilage_risk,y.spoilage_risk_level,y.rsl_hours,y.model_type,y.route_recommendation FROM trip_telemetry_history y
         WHERE y.truck_id=t.id AND y.recorded_at <= clock_timestamp()
         ORDER BY y.recorded_at DESC LIMIT 20) h ON true
       LEFT JOIN truck_latest_telemetry latest ON latest.truck_id=t.id
       WHERE t.active AND ($2::uuid IS NULL OR t.id=$2::uuid) AND ($1::uuid IS NULL OR t.owner_id=$1::uuid)
         AND ($3::text IS NULL OR lower(t.plate_number)=lower($3::text))
       ORDER BY h.recorded_at DESC`, [this.scope(actor), truckId, plateNumber]);
    if (!rows.length) return { status: 'not_found', message: 'No accessible active truck with that identifier was found.' };
    const first = rows[0];
    const events = rows.filter(row => row.telemetry_at).map(row => ({
      timestamp: row.telemetry_at, temperatureC: row.temperature_c, targetC: row.recorded_target_c,
      deviationC: row.deviation_c, exceedsIngestionGuard: Number(row.deviation_c) > TEMPERATURE_DEVIATION_C,
      doorOpen: row.door_open, riskScore: row.risk_score, riskCategory: row.risk_category,
      remainingShelfLifeHours: row.remaining_shelf_life_hours, modelType: row.model_type,
      routeRecommendation: row.route_recommendation,
    }));
    return {
      status: events.length ? 'available' : 'telemetry_unavailable',
      truck: { id: first.truck_id, plateNumber: first.plate_number, configuredTargetC: first.truck_target_c },
      activeShipment: first.active_trip_id ? { tripId: first.active_trip_id, status: first.trip_status, cargoType: first.cargo_type,
        origin: first.origin, destination: first.destination } : null,
      latestTelemetryAt: events[0]?.timestamp ?? null,
      freshness: freshness(events[0]?.timestamp ?? null, now),
      currentTelemetryAt: first.current_telemetry_at,
      telemetryProvenance: first.telemetry_source === 'fallback' ? 'simulator_fallback' : first.telemetry_source === 'sensor' ? 'physical_sensor' : 'unknown_or_legacy',
      evidence: {
        recentReadings: events,
        readingsExceedingExistingOneDegreeGuard: events.filter(row => row.exceedsIngestionGuard).length,
        maximumObservedDeviationC: events.length ? Math.max(...events.map(row => Number(row.deviationC))) : null,
      },
      explanationType: 'factual_operational_evidence',
      disclaimer: 'These readings and model outputs are evidence associated with the prediction; they do not establish causation. No SHAP attribution is stored with telemetry.',
    };
  }

  private async rankShipments(raw: Args, actor: CopilotActor) {
    const args = asArgs(raw, ['limit']);
    const limit = boundedInteger(args.limit, 10, 1, 20, 'limit');
    const now = Date.now();
    const rows = await this.query<any>(
      `SELECT s.id AS shipment_id,s.reference,s.cargo_type,s.priority,s.deadline,s.shelf_life_until,
          s.trip_id,tr.status AS trip_status,t.id AS truck_id,t.plate_number,
          h.spoilage_risk::float8 AS risk_score,h.spoilage_risk_level AS risk_category,
          h.rsl_hours::float8 AS remaining_shelf_life_hours,h.model_type,h.recorded_at AT TIME ZONE 'UTC' AS latest_telemetry_at,
          latest.source AS telemetry_source,latest.telemetry_at AS current_telemetry_at
       FROM fleet_shipments s
       LEFT JOIN trips tr ON tr.id=s.trip_id AND tr.status IN ('ASSIGNED','IN_PROGRESS')
       LEFT JOIN trucks t ON t.id=tr.truck_id
       LEFT JOIN LATERAL (SELECT x.spoilage_risk,x.spoilage_risk_level,x.rsl_hours,x.recorded_at
         FROM trip_telemetry_history x WHERE x.truck_id=t.id ORDER BY x.recorded_at DESC LIMIT 1) h ON true
       LEFT JOIN truck_latest_telemetry latest ON latest.truck_id=t.id
       WHERE ($1::uuid IS NULL OR s.owner_id=$1::uuid) AND (s.trip_id IS NULL OR tr.id IS NOT NULL)
       ORDER BY s.deadline,s.id LIMIT 50`, [this.scope(actor)]);
    const ranked = rows.map(row => {
      const deadlineHours = hoursUntil(row.deadline, now);
      const shelfCutoffHours = hoursUntil(row.shelf_life_until, now);
      const blockers = [];
      if (deadlineHours !== null && deadlineHours <= 0) blockers.push('delivery_deadline_passed');
      if (shelfCutoffHours !== null && shelfCutoffHours <= 0) blockers.push('nominal_shelf_life_cutoff_passed');
      return { ...row, deadlineHoursRemaining: deadlineHours, nominalShelfLifeHoursRemaining: shelfCutoffHours,
        planningBlockers: blockers, arrivalFeasibility: 'not_evaluated_without_current_route_eta',
        freshness: freshness(row.latest_telemetry_at, now), currentTelemetryAt: row.current_telemetry_at, modelType: row.model_type,
        telemetryProvenance: row.telemetry_source === 'fallback' ? 'simulator_fallback' : row.telemetry_source === 'sensor' ? 'physical_sensor' : 'unknown_or_legacy' };
    }).sort((a, b) => {
      if (Boolean(a.planningBlockers.length) !== Boolean(b.planningBlockers.length)) return Number(Boolean(a.planningBlockers.length))-Number(Boolean(b.planningBlockers.length));
      const aSlack = Math.min(a.deadlineHoursRemaining ?? Infinity, a.nominalShelfLifeHoursRemaining ?? Infinity);
      const bSlack = Math.min(b.deadlineHoursRemaining ?? Infinity, b.nominalShelfLifeHoursRemaining ?? Infinity);
      if (aSlack !== bSlack) return aSlack-bSlack;
      const priorityRank = { critical: 0, high: 1, standard: 2 };
      return (priorityRank[a.priority as keyof typeof priorityRank] ?? 3)-(priorityRank[b.priority as keyof typeof priorityRank] ?? 3) ||
        Number(b.risk_score ?? -1)-Number(a.risk_score ?? -1);
    }).slice(0, limit).map((row, index) => ({ rank: index+1, ...row,
      rationale: row.planningBlockers.length ? 'Requires operational review; a hard time cutoff has passed.' :
        'Ranked using remaining deadline/cutoff slack, then recorded priority and latest telemetry risk. Route arrival feasibility is not established.',
    }));
    return { status: ranked.length ? 'available' : 'no_open_shipments', rankingRule: 'deadline/cutoff slack first; project priority and latest risk as tie-breakers',
      warnings: ['No live ETA is joined for pending shipments. This is an urgency ranking, not a feasible route sequence.', 'Shipment value and product sensitivity metadata are not stored in fleet_shipments.'], results: ranked };
  }

  private async findViolations(raw: Args, actor: CopilotActor) {
    const args = asArgs(raw, ['windowHours', 'startTime', 'endTime', 'truckId', 'plateNumber', 'shipmentId']);
    const startTime = isoInstant(args.startTime, 'startTime');
    const endTime = isoInstant(args.endTime, 'endTime');
    if (Boolean(startTime) !== Boolean(endTime)) throw new BadRequestException('Provide both startTime and endTime, or neither.');
    const windowHours = boundedInteger(args.windowHours, 1, 1, 168, 'windowHours');
    const end = endTime ? Date.parse(endTime) : Date.now();
    const start = startTime ? Date.parse(startTime) : end-windowHours*3_600_000;
    if (start >= end || end > Date.now()+60_000 || end-start > 168*3_600_000) throw new BadRequestException('Temperature query range must be ordered, not in the future, and at most 168 hours.');
    const truckId = optionalUuid(args, 'truckId');
    const plateNumber = optionalText(args, 'plateNumber', 50);
    const shipmentId = optionalUuid(args, 'shipmentId');
    const asOf = new Date().toISOString();
    const rows = await this.query<any>(
      `SELECT h.truck_id,t.plate_number,h.trip_id,s.id AS shipment_id,s.reference AS shipment_reference,
          h.recorded_at AT TIME ZONE 'UTC' AS recorded_at,h.temperature::float8 AS temperature_c,h.target_temp::float8 AS target_c,
          ABS(h.temperature-h.target_temp)::float8 AS deviation_c,h.door_open,
          LEAD(h.recorded_at) OVER(PARTITION BY h.truck_id ORDER BY h.recorded_at) AT TIME ZONE 'UTC' AS next_recorded_at,
          LEAD(ABS(h.temperature-h.target_temp)>$7) OVER(PARTITION BY h.truck_id ORDER BY h.recorded_at) AS next_is_violation
       FROM trip_telemetry_history h JOIN trucks t ON t.id=h.truck_id
       LEFT JOIN fleet_shipments s ON s.trip_id=h.trip_id AND s.owner_id=t.owner_id
       WHERE ($1::uuid IS NULL OR t.owner_id=$1::uuid) AND t.active
         AND h.recorded_at >= $2::timestamptz AND h.recorded_at <= $3::timestamptz
         AND ($4::uuid IS NULL OR t.id=$4::uuid) AND ($5::text IS NULL OR lower(t.plate_number)=lower($5::text))
         AND ($6::uuid IS NULL OR s.id=$6::uuid)
       ORDER BY h.truck_id,h.recorded_at ASC LIMIT 1001`,
      [this.scope(actor), new Date(start).toISOString(), new Date(end).toISOString(), truckId, plateNumber, shipmentId, TEMPERATURE_DEVIATION_C]);
    const truncated = rows.length > 1000;
    const readings = rows.slice(0, 1000);
    const allViolations = readings.filter(row => Number(row.deviation_c) > TEMPERATURE_DEVIATION_C).map(row => {
      const gapSeconds = row.next_recorded_at ? (Date.parse(row.next_recorded_at)-Date.parse(row.recorded_at))/1000 : null;
      const durationSeconds = row.next_is_violation && gapSeconds !== null && gapSeconds > 0 && gapSeconds <= 300 ? Math.round(gapSeconds) : null;
      return { truckId: row.truck_id, plateNumber: row.plate_number, shipmentId: row.shipment_id,
        shipmentReference: row.shipment_reference, timestamp: row.recorded_at, temperatureC: row.temperature_c,
        targetC: row.target_c, deviationC: row.deviation_c, thresholdC: TEMPERATURE_DEVIATION_C,
        durationSeconds, durationMeaning: durationSeconds === null ? 'not_established_from_adjacent_samples' : 'observed_until_next_sample; sampled estimate',
        doorOpen: row.door_open };
    });
    const latest = readings.reduce((value, row) => Math.max(value, Date.parse(row.recorded_at)), 0);
    let latestPersistedAt: string | null = latest ? new Date(latest).toISOString() : null;
    if (!readings.length) {
      const [last] = await this.query<any>(
        `SELECT MAX(h.recorded_at) AT TIME ZONE 'UTC' AS latest_at
         FROM trip_telemetry_history h JOIN trucks t ON t.id=h.truck_id
         LEFT JOIN fleet_shipments s ON s.trip_id=h.trip_id AND s.owner_id=t.owner_id
         WHERE ($1::uuid IS NULL OR t.owner_id=$1::uuid) AND t.active
           AND ($2::uuid IS NULL OR t.id=$2::uuid) AND ($3::text IS NULL OR lower(t.plate_number)=lower($3::text))
           AND ($4::uuid IS NULL OR s.id=$4::uuid)`,
        [this.scope(actor), truckId, plateNumber, shipmentId]);
      latestPersistedAt = last?.latest_at ? new Date(last.latest_at).toISOString() : null;
    }
    const telemetryStatus = readings.length
      ? freshness(latestPersistedAt, Date.now()).status
      : latestPersistedAt && Date.now()-Date.parse(latestPersistedAt) > staleMinutes()*60_000 ? 'stale' : 'missing';
    return { status: readings.length ? allViolations.length ? 'violations_found' : 'no_violations_found' : 'no_telemetry_in_window',
      dataSource: 'trip_telemetry_history', queriedAt: asOf, timeWindow: { start: new Date(start).toISOString(), end: new Date(end).toISOString() },
      thresholdPolicy: `Absolute temperature deviation greater than ${TEMPERATURE_DEVIATION_C} C from each recorded target, matching the existing IoT ingestion guard.`,
      telemetryStatus, latestPersistedTelemetryAt: latestPersistedAt,
      readingsConsidered: readings.length, violationCount: allViolations.length, returnedViolationCount: Math.min(100, allViolations.length), truncated,
      violations: allViolations.slice(0, 100) };
  }

  private async buildRescuePlan(raw: Args, actor: CopilotActor) {
    const args = asArgs(raw, ['shipmentId', 'reference']);
    const shipmentId = optionalUuid(args, 'shipmentId');
    const reference = optionalText(args, 'reference', 80);
    if (!shipmentId && !reference) throw new BadRequestException('Provide shipmentId or exact reference.');
    const now = Date.now();
    const rows = await this.query<any>(
      `SELECT s.id,s.reference,s.cargo_type,s.priority,s.origin,s.destination,s.deadline,s.shelf_life_until,
          s.trip_id,tr.status AS trip_status,tr.truck_id,t.plate_number,
          h.recorded_at AT TIME ZONE 'UTC' AS telemetry_at,h.temperature::float8 AS temperature_c,h.target_temp::float8 AS target_c,
          h.spoilage_risk::float8 AS risk_score,h.spoilage_risk_level AS risk_category,
          h.rsl_hours::float8 AS remaining_shelf_life_hours,h.door_open,h.model_type,h.route_recommendation,
          latest.source AS telemetry_source,latest.telemetry_at AS current_telemetry_at
       FROM fleet_shipments s
       LEFT JOIN trips tr ON tr.id=s.trip_id AND tr.status IN ('ASSIGNED','IN_PROGRESS')
       LEFT JOIN trucks t ON t.id=tr.truck_id
       LEFT JOIN LATERAL (SELECT x.recorded_at,x.temperature,x.target_temp,x.spoilage_risk,x.spoilage_risk_level,x.rsl_hours,x.door_open,x.model_type,x.route_recommendation
         FROM trip_telemetry_history x WHERE x.truck_id=t.id ORDER BY x.recorded_at DESC LIMIT 1) h ON true
       LEFT JOIN truck_latest_telemetry latest ON latest.truck_id=t.id
       WHERE ($2::uuid IS NULL OR s.id=$2::uuid) AND ($3::text IS NULL OR lower(s.reference)=lower($3::text))
         AND ($1::uuid IS NULL OR s.owner_id=$1::uuid)
       ORDER BY s.id LIMIT 2`, [this.scope(actor), shipmentId, reference]);
    if (rows.length > 1) return { status: 'ambiguous_reference', message: 'More than one authorized shipment matches that reference; provide its shipment UUID.' };
    const shipment = rows[0];
    if (!shipment) return { status: 'not_found', message: 'No accessible shipment with that identifier was found.' };
    const dataFreshness = freshness(shipment.telemetry_at, now);
    const tempDeviation = shipment.temperature_c == null || shipment.target_c == null ? null : Math.abs(Number(shipment.temperature_c)-Number(shipment.target_c));
    const blockers = [];
    if (hoursUntil(shipment.deadline, now) !== null && hoursUntil(shipment.deadline, now)! <= 0) blockers.push('delivery deadline has passed');
    if (hoursUntil(shipment.shelf_life_until, now) !== null && hoursUntil(shipment.shelf_life_until, now)! <= 0) blockers.push('nominal shelf-life cutoff has passed');
    const activeTrip = shipment.trip_id && shipment.trip_status ? true : false;
    let existingCandidates: any[] = [];
    if (activeTrip) {
      existingCandidates = await this.query<any>(
        `SELECT e.id AS rescue_event_id,e.status AS rescue_status,e.valid_until,
            f.name AS facility_name,f.state,f.district,f.availability_status,f.is_verified,
            c.road_distance_km::float8 AS road_distance_km,c.estimated_duration_seconds,
            c.estimated_shelf_life_at_arrival::float8 AS estimated_shelf_life_at_arrival_hours,
            c.is_time_feasible,c.rank_position
         FROM rescue_events e JOIN trips tr ON tr.id=e.trip_id JOIN trucks t ON t.id=tr.truck_id
         JOIN rescue_candidates c ON c.rescue_event_id=e.id JOIN cold_storage_facilities f ON f.id=c.facility_id
         WHERE tr.id=$1::uuid AND ($2::uuid IS NULL OR t.owner_id=$2::uuid)
           AND e.status=ANY($3::text[]) AND e.valid_until>clock_timestamp()
         ORDER BY c.rank_position LIMIT 3`,
        [shipment.trip_id, this.scope(actor), ['DETECTED','RECOMMENDED','PENDING_APPROVAL','APPROVED','REROUTING']]);
    }
    const immediateActions = [];
    if (dataFreshness.status === 'missing' || dataFreshness.status === 'stale') immediateActions.push('Verify the sensor connection and obtain a current temperature reading before making a safety decision.');
    if (tempDeviation !== null && tempDeviation > TEMPERATURE_DEVIATION_C) immediateActions.push('Inspect refrigeration operation and confirm the cargo temperature against the truck setpoint.');
    if (shipment.risk_category === 'HIGH' || shipment.risk_category === 'CRITICAL') immediateActions.push('Escalate the persisted high-risk telemetry to the owner/operations lead and review delivery urgency.');
    if (blockers.length) immediateActions.push('Resolve the missed time cutoff with an authorized operations decision; the copilot cannot make this shipment feasible.');
    if (!immediateActions.length) immediateActions.push('Review the latest shipment and telemetry evidence with the operations team; no automatic dispatch or reroute is performed.');
    return { status: 'available', advisoryOnly: true, shipment: { id: shipment.id, reference: shipment.reference,
        cargoType: shipment.cargo_type, priority: shipment.priority, origin: shipment.origin, destination: shipment.destination,
        tripId: shipment.trip_id, tripStatus: shipment.trip_status, truckPlate: shipment.plate_number,
        deadlineHoursRemaining: hoursUntil(shipment.deadline, now), nominalShelfLifeHoursRemaining: hoursUntil(shipment.shelf_life_until, now), blockers },
      telemetry: { timestamp: shipment.telemetry_at, freshness: dataFreshness, temperatureC: shipment.temperature_c,
        targetC: shipment.target_c, deviationC: tempDeviation, doorOpen: shipment.door_open,
        spoilageRiskScore: shipment.risk_score, riskCategory: shipment.risk_category,
        remainingShelfLifeHours: shipment.remaining_shelf_life_hours, currentTelemetryAt: shipment.current_telemetry_at,
        modelType: shipment.model_type, routeRecommendation: shipment.route_recommendation,
        provenance: shipment.telemetry_source === 'fallback' ? 'simulator_fallback' : shipment.telemetry_source === 'sensor' ? 'physical_sensor' : 'unknown_or_legacy' },
      immediateActions, recommendedNextSteps: [
        'Check the latest route plan and current ETA through the fleet operations workflow.',
        ...(existingCandidates.some(candidate => candidate.is_time_feasible === true && candidate.is_verified === true && candidate.availability_status === 'AVAILABLE')
          ? ['Confirm candidate facility capacity and availability directly before an authorized rescue decision.'] : []),
      ],
      existingRescueCandidates: existingCandidates.filter(candidate => candidate.is_time_feasible === true && candidate.is_verified === true && candidate.availability_status === 'AVAILABLE'),
      unusableRescueCandidateCount: existingCandidates.filter(candidate => candidate.is_time_feasible !== true || candidate.is_verified !== true || candidate.availability_status !== 'AVAILABLE').length,
      uncertainties: [
        ...(dataFreshness.status !== 'fresh' ? ['Current sensor data is missing or stale.'] : []),
        ...(!activeTrip ? ['Shipment has no linked active trip or assigned truck; current vehicle telemetry and ETA are unavailable.'] : []),
        ...(!existingCandidates.some(candidate => candidate.is_time_feasible === true && candidate.is_verified === true && candidate.availability_status === 'AVAILABLE') ? ['No current, verified, available, time-feasible persisted rescue candidate is available; no facility is being suggested.'] : []),
        'Recommendations are advisory and do not change routes, dispatch resources, or shipment records.',
      ],
      dataSource: 'fleet_shipments, trips, trip_telemetry_history, and valid persisted rescue candidates',
    };
  }
}
