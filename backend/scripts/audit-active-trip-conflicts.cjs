const { Pool } = require('pg');
require('dotenv').config();

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required for the read-only active-trip audit.');
  process.exit(2);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });

(async () => {
  try {
    const { rows } = await pool.query(`
      SELECT 'truck' AS resource, truck_id AS resource_id,
             array_agg(id ORDER BY assigned_at, id) AS trip_ids, count(*)::int AS trip_count
      FROM trips WHERE status IN ('ASSIGNED', 'IN_PROGRESS')
      GROUP BY truck_id HAVING count(*) > 1
      UNION ALL
      SELECT 'driver', user_id, array_agg(id ORDER BY assigned_at, id), count(*)::int
      FROM trips WHERE status IN ('ASSIGNED', 'IN_PROGRESS')
      GROUP BY user_id HAVING count(*) > 1
      ORDER BY resource, resource_id
    `);
    if (rows.length) {
      console.error('Active trip conflicts found; no records were changed.');
      for (const row of rows) {
        console.error(`${row.resource}=${row.resource_id} trip_ids=${row.trip_ids.join(',')} count=${row.trip_count}`);
      }
      process.exitCode = 1;
    } else {
      console.log('No duplicate active trips by truck or driver. No records were changed.');
    }
  } catch (error) {
    console.error(`Active trip audit failed: ${error.code || 'DB_ERROR'} ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
