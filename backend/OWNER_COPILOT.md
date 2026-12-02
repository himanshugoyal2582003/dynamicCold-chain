# Operations Copilot

The existing `POST /api/integrations/gemini/copilot` endpoint now uses Gemini's native `functionDeclarations` / `functionCall` flow over the existing Gemini REST integration. The model can select only the six read-only tools registered by `CopilotToolsService`. The backend validates each tool name and argument shape, executes the corresponding parameterized PostgreSQL query, returns the structured result to Gemini, and returns the final answer plus the same tool results as `evidence` to the owner UI. Existing clients that only read `answer` remain compatible.

## Available tools and data

| Tool | Data source and behavior |
| --- | --- |
| `get_truck_spoilage_risk` | Latest persisted `trip_telemetry_history` risk per active truck, joined to active trip context. Identifies this as telemetry risk, not a risk aggregate per shipment. Includes current telemetry source/timestamp from `truck_latest_telemetry` where available. Supports exact plate or UUID filters. |
| `get_truck_insurance_status` | Persisted base/current insurance price, risk score/status, and latest telemetry insurance fields from `trucks` and `trip_telemetry_history`. The project has no complete price-change audit trail or per-feature premium explanation, which the result explicitly warns about. |
| `explain_truck_risk` | Up to 20 persisted readings for the truck, target deviation, door status, stored risk and remaining shelf life, plus current trip context. Accepts exact plate or UUID. This is factual operational evidence, not SHAP attribution or causal explanation. |
| `rank_shipments_for_delivery` | Pending or actively assigned `fleet_shipments`. Ranks open deadline/cutoff slack first, then stored priority and the latest persisted risk as tie-breakers. It explicitly does not assert route feasibility because the shipment table has no joined current ETA. |
| `find_temperature_violations` | Persisted readings in a bounded time window, with optional truck UUID/plate and shipment filters. The violation threshold is absolute deviation >1 C from each row's recorded target, matching the existing IOT ingestion guard. Duration is estimated only between adjacent violating samples no more than five minutes apart; otherwise duration is reported as unavailable. |
| `build_shipment_rescue_plan` | Shipment and active-trip data, latest persisted telemetry, and existing rescue candidates that are current, verified, available, and marked time-feasible. Accepts exact shipment reference or UUID (ambiguous admin-visible references require UUID). Returns advisory steps and uncertainty warnings. No facilities are invented and no operational write/action is performed. |

Telemetry provenance is read from the persisted latest-telemetry table: `sensor` is labeled `physical_sensor`, `fallback` as `simulator_fallback`, and missing provenance as unknown/legacy. Historical trip telemetry does not itself preserve per-row provenance, so temperature-violation history does not claim a physical or simulated source. Apply the existing migrations for telemetry/insurance fields (005), rescue candidates/facilities (006), fleet shipments (008), and latest telemetry (011) before enabling all tools.

## Authorization and limits

The endpoint permits authenticated owners and administrators. Every tool query receives actor scope from the authenticated request; owner queries filter by `owner_id`, while only an administrator receives global scope. Gemini cannot provide an owner ID, SQL, a URL, or arbitrary code. Optional truck IDs on the legacy endpoint are validated and checked with `IotService.verifyTruckAccess`.

Tool arguments reject unknown keys and invalid identifiers/ranges. Tool SQL is read-only, parameterized, limited to a maximum of 1,000 readings / 100 returned violations, and has a five-second timeout. A request is limited to 2,000 characters, eight concurrent in-process requests, six tool calls, and a configurable number of tool rounds. Gemini requests have a 15-second timeout. Failure results are sanitized before being returned to the model. Structured logs include request ID, authenticated subject, tool, duration, success and call count; no prompt, telemetry row, or key is logged.

## Configuration and operation

Configure `GEMINI_API_KEY` on the backend only. Optional settings:

- `GEMINI_MODEL` (default `gemini-2.5-flash`)
- `COPILOT_MAX_TOOL_ITERATIONS` (default 4, clamped to 1–5)
- `COPILOT_REQUEST_TIMEOUT_MS` (default 45,000 ms, clamped to 10,000–90,000)
- `COPILOT_TELEMETRY_STALE_MINUTES` (default 15, clamped to 1–120)

Run backend from `backend/` with `npm run start:dev` (or build and use `npm run start:prod`). Run deterministic tests with `npm run test:copilot`. The tests mock Gemini and PostgreSQL query results; production tools use the configured PostgreSQL data layer. No live Gemini request is required by tests.

## Limitations

- Stored SHAP explanations are not part of telemetry history. The risk explanation tool reports facts and clearly avoids causal attribution.
- A pending fleet shipment may not yet have telemetry, an assigned truck, or a route ETA. Priority output is an urgency ranking, not a dispatch sequence or guaranteed-feasible plan.
- Product-specific temperature rules are not stored on `fleet_shipments`; violations use the existing global ingestion guard of >1 C from truck target.
- Existing rescue candidate freshness and database availability fields are surfaced, but facility capacity is not assumed. Owners must confirm a facility before acting.
- Only current persisted state is queried; no simulator is invoked by the copilot. Simulator fallback telemetry is labeled when source metadata is present. Legacy history without provenance is reported as unknown.
- Answers depend on Gemini choosing an available tool for operational questions. The server prompt instructs it to use tools, and any returned evidence is also available separately for review; the system does not treat an unsupported model narrative as verified evidence.
- No tool changes routes, dispatches trucks, modifies shipment records, or approves rescue decisions.
