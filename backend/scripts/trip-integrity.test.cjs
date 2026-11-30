const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { IotService } = require('../dist/iot/iot.service');

const migrationDir = resolve(__dirname, '../db/migrations');
const migrations = readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort();
const migrationSql = name => readFileSync(resolve(migrationDir, name), 'utf8')
  .replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');

async function baseDatabase() {
  const db = new PGlite();
  for (const name of migrations.filter(name => name < '012_active_trip_integrity.sql')) {
    await db.exec(migrationSql(name));
  }
  const query = async (sql, params = []) => (await db.query(sql, params)).rows;
  const owner = randomUUID();
  const driver1 = randomUUID();
  const driver2 = randomUUID();
  const truck = randomUUID();
  await query("INSERT INTO users(id,name,email,password_hash,role) VALUES($1,'Owner',$2,'unused','owner')", [owner, `${owner}@test.invalid`]);
  for (const [id, name] of [[driver1, 'Driver 1'], [driver2, 'Driver 2']]) {
    await query("INSERT INTO users(id,name,email,password_hash,role,owner_id) VALUES($1,$2,$3,'unused','truckUser',$4)", [id, name, `${id}@test.invalid`, owner]);
  }
  await query("INSERT INTO trucks(id,owner_id,plate_number,type,capacity_tons) VALUES($1,$2,'INTEGRITY-TEST','Reefer',4)", [truck, owner]);
  return { db, query, owner, driver1, driver2, truck };
}

test('active truck index blocks duplicate active trips and preserves completed history on rollback', async t => {
  const fixture = await baseDatabase();
  t.after(() => fixture.db.close());
  const { db, query, truck, driver1, driver2 } = fixture;
  await db.exec(migrationSql('012_active_trip_integrity.sql'));
  const first = randomUUID();
  await query("INSERT INTO trips(id,truck_id,user_id,origin,destination,cargo_type,status) VALUES($1,$2,$3,'A','B','Dairy','ASSIGNED')", [first, truck, driver1]);
  await assert.rejects(
    query("INSERT INTO trips(truck_id,user_id,origin,destination,cargo_type,status) VALUES($1,$2,'A','B','Dairy','IN_PROGRESS')", [truck, driver2]),
    error => error.code === '23505',
  );
  const completed = randomUUID();
  await query("INSERT INTO trips(id,truck_id,user_id,origin,destination,cargo_type,status,started_at,ended_at) VALUES($1,$2,$3,'A','B','Dairy','COMPLETED',now()-interval '1 hour',now())", [completed, truck, driver2]);
  assert.equal((await query('SELECT status FROM trips WHERE id=$1', [completed]))[0].status, 'COMPLETED');
  await db.exec('DROP INDEX IF EXISTS ux_trips_active_truck_status');
  assert.equal((await query('SELECT count(*)::int AS count FROM trips WHERE id=$1', [completed]))[0].count, 1);
});

test('migration reports duplicate active trips without changing records', async t => {
  const fixture = await baseDatabase();
  t.after(() => fixture.db.close());
  const { db, query, truck, driver1, driver2 } = fixture;
  const ids = [randomUUID(), randomUUID()];
  for (const [id, driver] of ids.map((id, i) => [id, i ? driver2 : driver1])) {
    await query(`INSERT INTO trips(id,truck_id,user_id,origin,destination,cargo_type,status,ended_at)
                 VALUES($1,$2,$3,'A','B','Dairy','ASSIGNED',now())`, [id, truck, driver]);
  }
  await assert.rejects(db.exec(migrationSql('012_active_trip_integrity.sql')), /Active trip conflicts prevent migration 012/);
  assert.equal((await query('SELECT count(*)::int AS count FROM trips WHERE id = ANY($1::uuid[])', [ids]))[0].count, 2);
  const indexes = await query("SELECT indexname FROM pg_indexes WHERE tablename='trips' AND indexname='ux_trips_active_truck_status'");
  assert.equal(indexes.length, 0);
});

test('concurrent active trip inserts for one truck allow at most one winner', async t => {
  const fixture = await baseDatabase();
  t.after(() => fixture.db.close());
  const { db, query, truck, driver1, driver2 } = fixture;
  await db.exec(migrationSql('012_active_trip_integrity.sql'));
  const results = await Promise.allSettled([
    query("INSERT INTO trips(truck_id,user_id,origin,destination,cargo_type,status) VALUES($1,$2,'A','B','Dairy','ASSIGNED')", [truck, driver1]),
    query("INSERT INTO trips(truck_id,user_id,origin,destination,cargo_type,status) VALUES($1,$2,'A','B','Dairy','IN_PROGRESS')", [truck, driver2]),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((await query("SELECT count(*)::int AS count FROM trips WHERE truck_id=$1 AND status IN ('ASSIGNED','IN_PROGRESS')", [truck]))[0].count, 1);
});

test('trip foreign keys reject missing trucks and drivers', async t => {
  const fixture = await baseDatabase();
  t.after(() => fixture.db.close());
  const { query, truck, driver1 } = fixture;
  await assert.rejects(
    query("INSERT INTO trips(truck_id,user_id,origin,destination,cargo_type) VALUES($1,$2,'A','B','Dairy')", [randomUUID(), driver1]),
    error => error.code === '23503',
  );
  await assert.rejects(
    query("INSERT INTO trips(truck_id,user_id,origin,destination,cargo_type) VALUES($1,$2,'A','B','Dairy')", [truck, randomUUID()]),
    error => error.code === '23503',
  );
});

test('latest sensor telemetry survives an IoT service restart with source and timestamps', async t => {
  const fixture = await baseDatabase();
  t.after(() => fixture.db.close());
  const { db, query, truck } = fixture;
  const connection = 'RESTART-PAIR';
  await query('UPDATE trucks SET iot_connection_number=$1 WHERE id=$2', [connection, truck]);
  const sql = async (strings, ...values) => {
    if (typeof strings === 'string') return query(strings, values[0] || []);
    const statement = strings.reduce((text, part, index) => text + part + (index < values.length ? `$${index + 1}` : ''), '');
    return query(statement, values);
  };
  const neon = { getSql: () => sql };
  const maintenance = { recordSensor: async () => undefined };
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const first = new IotService(neon, maintenance);
  const second = new IotService(neon, maintenance);
  t.after(() => {
    first.onModuleDestroy();
    second.onModuleDestroy();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });

  const observedAt = new Date(Date.now() - 90_000).toISOString();
  const payload = {
    device_id: 'RESTART-SENSOR', connection_number: connection, timestamp: observedAt,
    device_name: 'Fixture sensor', product_type: 'Dairy', temperature: 4, target_temp: 4,
    humidity: 60, battery: 90, door_open: false,
    gps: { lat: null, lng: null, speed_kmh: null }, status: 'online', spoilage_risk: 0.1,
    spoilage_risk_level: 'LOW', shelf_life_remaining_hours: 10, quality_retention_pct: 98,
    route_recommendation: 'Continue', reroute_suggested: false,
  };
  first.lastDbSnapshotTime.set(truck, Date.now());
  await first.ingest(payload, 'sensor', true);
  await query("UPDATE truck_latest_telemetry SET received_at=now()-interval '10 minutes' WHERE truck_id=$1", [truck]);
  const persisted = (await query('SELECT source, telemetry_at, received_at FROM truck_latest_telemetry WHERE truck_id=$1', [truck]))[0];
  assert.equal(persisted.source, 'sensor');
  assert.equal(new Date(persisted.telemetry_at).toISOString(), observedAt);
  await second.loadPersistedBindings();
  const recovered = second.getTelemetryForTruck(truck);
  assert.equal(recovered.device_id, 'RESTART-SENSOR');
  assert.equal(recovered.connection_number, connection);
  assert.equal(recovered.source, 'sensor');
  assert.equal(recovered.timestamp, observedAt);
  assert.equal(recovered.gps.lat, null);
  assert.equal(recovered.truck_id, truck);
  const { TruckService } = require('../dist/truck/truck.service');
  const response = await new TruckService(neon, second).getTelemetry(truck);
  assert.equal(response.isFresh, false);
  assert.equal(response.latest.timestamp, observedAt);
});
