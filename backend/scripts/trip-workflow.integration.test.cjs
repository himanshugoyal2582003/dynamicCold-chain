const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { ConflictException, ForbiddenException } = require('@nestjs/common');
const { TripsService } = require('../dist/trips/trips.service');
const { OwnerService } = require('../dist/owner/owner.service');
const { TruckService } = require('../dist/truck/truck.service');
const { TrackingService } = require('../dist/tracking/tracking.service');

test('isolated PostgreSQL driver trip lifecycle, access control, history and truck status', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const directory = resolve(__dirname, '../db/migrations');
  for (const name of readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(resolve(directory, name), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const query = async (statement, params = []) => (await db.query(statement, params)).rows;
  const sql = async (strings, ...values) => {
    if (typeof strings === 'string') return query(strings, values[0] || []);
    const statement = strings.reduce((text, part, index) => text + part + (index < values.length ? `$${index + 1}` : ''), '');
    return query(statement, values);
  };
  const neon = {
    getSql: () => sql,
    runTransaction: statements => db.transaction(async tx => {
      const output = [];
      for (const { text, values } of statements) output.push((await tx.query(text, values)).rows);
      return output;
    }),
  };
  const account = async (role, label, ownerId = null) => {
    const id = randomUUID();
    await query('INSERT INTO users(id,name,email,password_hash,role,owner_id) VALUES($1,$2,$3,$4,$5,$6)',
      [id, label, `${id}@workflow.invalid`, 'unused', role, ownerId]);
    return { id, sub: id, role };
  };
  const owner = await account('owner', 'Workflow owner');
  const outsider = await account('owner', 'Other owner');
  const admin = await account('admin', 'Workflow admin');
  const driver = await account('truckUser', 'Workflow driver', owner.id);
  const secondDriver = await account('truckUser', 'Second driver', owner.id);
  const truck = randomUUID();
  const maintainedTruck = randomUUID();
  await query("INSERT INTO trucks(id,owner_id,plate_number,type,capacity_tons) VALUES($1,$2,'WORKFLOW-1','Reefer',4),($3,$2,'WORKFLOW-2','Reefer',4)",
    [truck, owner.id, maintainedTruck]);
  await query('UPDATE users SET truck_id=$1 WHERE id=$2', [maintainedTruck, secondDriver.id]);

  const broadcasts = [];
  const trips = new TripsService(neon, { broadcastTripUpdate: (row, event) => broadcasts.push({ id: row.id, event }) });
  const tracking = new TrackingService(neon, {
    broadcastLocationUpdate: () => undefined,
    broadcastAlert: () => undefined,
  });
  const owners = new OwnerService(neon);
  const trucks = new TruckService(neon, {});
  await owners.assignDriver(owner.id, truck, driver.id);
  await assert.rejects(owners.assignDriver(outsider.id, truck, driver.id), error => error instanceof ForbiddenException);

  const assigned = await trips.createTrip(admin, {
    truck_id: truck, user_id: driver.id, origin: 'Origin', destination: 'Destination', cargo_type: 'Dairy',
  });
  const tripId = assigned.trip.id;
  assert.equal((await trips.getDriverTrip(driver.id, truck)).status, 'ASSIGNED');
  assert.equal(await trips.getDriverTrip(secondDriver.id, maintainedTruck), null);
  const cancelledId = randomUUID();
  await query("INSERT INTO trips(id,truck_id,user_id,origin,destination,cargo_type,status) VALUES($1,$2,$3,'A','B','Dairy','CANCELLED')", [cancelledId, maintainedTruck, secondDriver.id]);
  assert.equal(await trips.getDriverTrip(secondDriver.id, maintainedTruck), null);
  await trips.startTrip(driver.id, truck);
  assert.equal((await query('SELECT status FROM trips WHERE id=$1', [tripId]))[0].status, 'IN_PROGRESS');
  await tracking.updateLocation(truck, driver.id, {
    latitude: 28.61, longitude: 77.21, speed_kmh: 0, timestamp: new Date().toISOString(),
  });
  assert.equal((await query('SELECT latitude,longitude FROM truck_locations WHERE truck_id=$1', [truck])).length, 1);
  await assert.rejects(owners.assignDriver(owner.id, truck, secondDriver.id), error => error.status === 409);

  await query("UPDATE trucks SET status='maintenance' WHERE id=$1", [truck]);
  const completed = await trips.completeTrip(driver.id, truck, tripId);
  assert.equal(completed.trip.status, 'COMPLETED');
  assert.ok(completed.trip.ended_at);
  assert.equal((await query('SELECT status FROM trucks WHERE id=$1', [truck]))[0].status, 'maintenance');
  await assert.rejects(trips.completeTrip(driver.id, truck, tripId), error => error instanceof ConflictException);
  await assert.rejects(trips.completeTrip(secondDriver.id, truck, tripId), error => error instanceof ConflictException);

  const ownerHistory = await trips.listTrips('owner', owner.id, {});
  const adminHistory = await trips.listTrips('admin', admin.id, {});
  const driverHistory = await trucks.getTripHistory(driver.id);
  assert.equal(ownerHistory.trips.some(row => row.id === tripId), true);
  assert.equal(adminHistory.trips.some(row => row.id === tripId), true);
  assert.equal(driverHistory.some(row => row.id === tripId && row.status === 'COMPLETED'), true);
  assert.equal(broadcasts.some(event => event.id === tripId && event.event === 'trip:completed'), true);
});
