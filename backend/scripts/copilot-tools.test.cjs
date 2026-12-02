const assert = require('node:assert/strict');
const { test } = require('node:test');
const { BadRequestException, ForbiddenException, ServiceUnavailableException, UnauthorizedException } = require('@nestjs/common');
const { CopilotToolsService } = require('../dist/integrations/copilot-tools.service');
const { GeminiService } = require('../dist/integrations/gemini.service');
const { IntegrationsController } = require('../dist/integrations/integrations.controller');

const owner={sub:'10000000-0000-4000-8000-000000000001',role:'owner'};
const truck='20000000-0000-4000-8000-000000000001';
const shipment='30000000-0000-4000-8000-000000000001';
const fresh=(minutes=1)=>new Date(Date.now()-minutes*60_000).toISOString();

function registry(query) {
  const calls=[];
  const sql=async (statement,values)=>{calls.push({statement,values});return query(statement,values);};
  return { service:new CopilotToolsService({getSql:()=>sql}),calls };
}

test('truck risk reads persisted prediction rows within owner scope and returns freshness/provenance',async()=>{
  const {service,calls}=registry(async()=>[{truck_id:truck,plate_number:'TR-102',risk_score:0.82,risk_category:'HIGH',
    latest_telemetry_at:fresh(2),current_telemetry_at:fresh(1),telemetry_source:'sensor'}]);
  const result=await service.execute('get_truck_spoilage_risk',{limit:2},owner);
  assert.equal(result.results[0].risk_score,0.82);
  assert.equal(result.results[0].telemetryProvenance,'physical_sensor');
  assert.equal(calls[0].values[0],owner.sub);
  assert.match(calls[0].statement,/t\.owner_id=\$1::uuid/);
});

test('insurance status preserves existing copilot query with safe explanation-history warning',async()=>{
  const {service,calls}=registry(async()=>[{truck_id:truck,plate_number:'TR-102',base_price:450,current_price:510,
    risk_score:72,insurance_status:'high_risk',latest_prediction_at:fresh()}]);
  const result=await service.execute('get_truck_insurance_status',{truckId:truck},owner);
  assert.equal(result.results[0].current_price,510);
  assert.equal(result.pricingChangeHistoryAvailable,false);
  assert.equal(calls[0].values[0],owner.sub);
});

test('explain risk returns factual temperature evidence and no causal attribution',async()=>{
  const {service}=registry(async()=>[{truck_id:truck,plate_number:'TR-102',truck_target_c:4,active_trip_id:'trip-1',trip_status:'IN_PROGRESS',
    cargo_type:'Dairy',destination:'Depot',telemetry_at:fresh(3),temperature_c:7,target_c:4,deviation_c:3,
    risk_score:0.8,risk_category:'HIGH',remaining_shelf_life_hours:5,door_open:false,telemetry_source:'fallback',current_telemetry_at:fresh(1)}]);
  const result=await service.execute('explain_truck_risk',{plateNumber:'TR-102'},owner);
  assert.equal(result.evidence.readingsExceedingExistingOneDegreeGuard,1);
  assert.equal(result.telemetryProvenance,'simulator_fallback');
  assert.equal(result.explanationType,'factual_operational_evidence');
  assert.match(result.disclaimer,/do not establish causation/);
});

test('shipment ranking uses open deadline/cutoff slack and marks route feasibility unknown',async()=>{
  const now=Date.now();
  const rows=[
    {shipment_id:shipment,reference:'LATER',priority:'critical',deadline:new Date(now+5*3600_000),shelf_life_until:new Date(now+24*3600_000)},
    {shipment_id:'30000000-0000-4000-8000-000000000002',reference:'SOONER',priority:'standard',deadline:new Date(now+2*3600_000),shelf_life_until:new Date(now+20*3600_000)},
  ];
  const {service,calls}=registry(async()=>rows);
  const result=await service.execute('rank_shipments_for_delivery',{limit:5},owner);
  assert.equal(result.results[0].reference,'SOONER');
  assert.equal(result.results[0].arrivalFeasibility,'not_evaluated_without_current_route_eta');
  assert.ok(result.warnings.some(item=>item.includes('not a feasible route sequence')));
  assert.equal(calls[0].values[0],owner.sub);
});

test('temperature violation tool validates window and returns sampled duration from persisted data',async()=>{
  const at=new Date(Date.now()-60_000).toISOString();
  const next=new Date(Date.now()-30_000).toISOString();
  const {service,calls}=registry(async(statement)=>statement.includes('LEAD(h.recorded_at)')?[
    {truck_id:truck,plate_number:'TR-102',recorded_at:at,next_recorded_at:next,next_is_violation:true,
      deviation_c:2,temperature_c:6,target_c:4,door_open:true},
  ]:[]);
  const start=new Date(Date.now()-3_600_000).toISOString();
  const end=new Date().toISOString();
  const result=await service.execute('find_temperature_violations',{startTime:start,endTime:end,truckId:truck},owner);
  assert.equal(result.violations.length,1);
  assert.equal(result.violations[0].thresholdC,1);
  assert.equal(result.violations[0].durationSeconds,30);
  assert.equal(calls[0].values[0],owner.sub);
  await assert.rejects(service.execute('find_temperature_violations',{windowHours:169},owner),BadRequestException);
});

test('rescue plan reports stale telemetry and only exposes verified, available candidates',async()=>{
  let call=0;
  const {service}=registry(async()=>{
    call++;
    if(call===1)return [{id:shipment,reference:'S-1',cargo_type:'Dairy',priority:'high',trip_id:'trip-1',trip_status:'IN_PROGRESS',
      deadline:new Date(Date.now()+3_600_000),shelf_life_until:new Date(Date.now()+5*3_600_000),telemetry_at:fresh(90),
      temperature_c:8,target_c:4,risk_score:0.8,risk_category:'HIGH',remaining_shelf_life_hours:2,telemetry_source:'sensor'}];
    return [
      {facility_name:'verified facility',availability_status:'AVAILABLE',is_verified:true,is_time_feasible:true,rank_position:1},
      {facility_name:'unverified facility',availability_status:'UNKNOWN',is_verified:false,is_time_feasible:true,rank_position:2},
    ];
  });
  const result=await service.execute('build_shipment_rescue_plan',{reference:'S-1'},owner);
  assert.equal(result.telemetry.freshness.status,'stale');
  assert.equal(result.existingRescueCandidates.length,1);
  assert.equal(result.unusableRescueCandidateCount,1);
  assert.equal(result.advisoryOnly,true);
  assert.ok(result.immediateActions.some(item=>item.includes('Verify the sensor')));
});

test('unknown tools, invalid arguments, attempted tenant scope injection, and non-owner callers are rejected',async()=>{
  const {service}=registry(async()=>[]);
  await assert.rejects(service.execute('run_sql',{query:'select 1'},owner),BadRequestException);
  await assert.rejects(service.execute('get_truck_spoilage_risk',{truckId:'not-a-uuid'},owner),BadRequestException);
  await assert.rejects(service.execute('get_truck_spoilage_risk',{ownerId:'20000000-0000-4000-8000-000000000001'},owner),BadRequestException);
  await assert.rejects(service.execute('get_truck_spoilage_risk',{}, {sub:owner.sub,role:'truckUser'}),ForbiddenException);
  const broken=registry(async()=>{throw new Error('secret database detail');}).service;
  await assert.rejects(broken.execute('get_truck_spoilage_risk',{},owner),ServiceUnavailableException);
});

test('Gemini receives an approved function result and returns answer with auditable evidence',async t=>{
  const originalFetch=global.fetch;
  const originalKey=process.env.GEMINI_API_KEY;
  t.after(()=>{global.fetch=originalFetch;if(originalKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=originalKey;});
  process.env.GEMINI_API_KEY='unit-test-key';
  const requestBodies=[];
  const replies=[
    {candidates:[{content:{role:'model',parts:[{functionCall:{name:'get_truck_spoilage_risk',args:{limit:1}}}]}}]},
    {candidates:[{content:{role:'model',parts:[{text:'TR-102 has the highest stored risk in the returned results.'}]}}]},
  ];
  global.fetch=async(_url,init)=>{requestBodies.push(JSON.parse(init.body));return {ok:true,json:async()=>replies.shift()};};
  const tools={declarations:()=>[{name:'get_truck_spoilage_risk',description:'test',parameters:{type:'OBJECT'}}],
    execute:async()=>({status:'available',results:[{truck_id:truck,risk_score:0.82,latest_telemetry_at:fresh()}]})};
  const result=await new GeminiService(tools).askCopilot('Which truck has highest risk?',owner);
  assert.match(result.answer,/TR-102/);
  assert.equal(result.toolCalls,1);
  assert.equal(result.evidence[0].result.results[0].risk_score,0.82);
  assert.ok(requestBodies[0].tools);
  assert.ok(requestBodies[1].contents.some(entry=>entry.parts?.some(part=>part.functionResponse?.name==='get_truck_spoilage_risk')));
});

test('operational answers are suppressed when Gemini skips tools or tools return no records',async t=>{
  const originalFetch=global.fetch;
  const originalKey=process.env.GEMINI_API_KEY;
  t.after(()=>{global.fetch=originalFetch;if(originalKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=originalKey;});
  process.env.GEMINI_API_KEY='unit-test-key';
  const tools={declarations:()=>[{name:'get_truck_spoilage_risk',description:'',parameters:{type:'OBJECT'}}],execute:async()=>({status:'no_persisted_risk',results:[]})};
  global.fetch=async()=>({ok:true,json:async()=>({candidates:[{content:{role:'model',parts:[{text:'TR-102 is definitely at 78% risk.'}]}}]})});
  const skipped=await new GeminiService(tools).askCopilot('Which truck has highest spoilage risk?',owner);
  assert.doesNotMatch(skipped.answer,/78%/);
  assert.match(skipped.answer,/did not retrieve operational records/);
  global.fetch=async()=>({ok:true,json:async()=>({candidates:[{content:{role:'model',parts:[{functionCall:{name:'get_truck_spoilage_risk',args:{}}}]}}]})});
  let finalCall=false;
  global.fetch=async()=>({ok:true,json:async()=>{
    if(!finalCall){finalCall=true;return {candidates:[{content:{role:'model',parts:[{functionCall:{name:'get_truck_spoilage_risk',args:{}}}]}}]};}
    return {candidates:[{content:{role:'model',parts:[{text:'TR-102 has the highest stored risk.'}]}}]};
  }});
  const noRecords=await new GeminiService(tools).askCopilot('Which truck has highest spoilage risk?',owner);
  assert.doesNotMatch(noRecords.answer,/TR-102 has the highest/);
  assert.match(noRecords.answer,/No matching persisted operational data/);
});

test('tool iteration cap prevents repeated model calls from running indefinitely',async t=>{
  const originalFetch=global.fetch;
  const originalKey=process.env.GEMINI_API_KEY;
  t.after(()=>{global.fetch=originalFetch;if(originalKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=originalKey;});
  process.env.GEMINI_API_KEY='unit-test-key';
  let fetches=0,executions=0;
  global.fetch=async()=>{fetches++;return {ok:true,json:async()=>({candidates:[{content:{role:'model',parts:[{functionCall:{name:'safe_tool',args:{}}}]}}]})};};
  const tools={declarations:()=>[{name:'safe_tool',description:'',parameters:{type:'OBJECT'}}],execute:async()=>{executions++;return {status:'ok'};}};
  const result=await new GeminiService(tools).askCopilot('Check current operation',owner);
  assert.equal(executions,4);
  assert.equal(fetches,5);
  assert.match(result.answer,/could not complete a reliable summary/);
});

test('Gemini-requested tool names outside registry are rejected before handler execution',async t=>{
  const originalFetch=global.fetch;
  const originalKey=process.env.GEMINI_API_KEY;
  t.after(()=>{global.fetch=originalFetch;if(originalKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=originalKey;});
  process.env.GEMINI_API_KEY='unit-test-key';
  let executions=0;
  global.fetch=async()=>({ok:true,json:async()=>({candidates:[{content:{role:'model',parts:[{functionCall:{name:'execute_sql',args:{query:'DROP TABLE trucks'}}}]}}]})});
  const tools={declarations:()=>[{name:'get_truck_spoilage_risk',description:'',parameters:{type:'OBJECT'}}],execute:async()=>{executions++;return {};}};
  const result=await new GeminiService(tools).askCopilot('Query operations',owner);
  assert.equal(executions,0);
  assert.match(result.answer,/not available/);
  assert.equal(result.evidence[0].result.status,'rejected');
});

test('controller requires owner/admin and rejects cross-owner truck access',async()=>{
  const integrations=new IntegrationsController({getSql:()=>null},{verifyTruckAccess:async()=>false}, {}, {askCopilot:async()=>({answer:'ok'})}, {});
  await assert.rejects(integrations.copilot({user:null}, {question:'risk'}),UnauthorizedException);
  await assert.rejects(integrations.copilot({user:{sub:owner.sub,role:'truckUser'}}, {question:'risk'}),ForbiddenException);
  await assert.rejects(integrations.copilot({user:owner}, {question:'risk',truckId:truck}),ForbiddenException);
});
