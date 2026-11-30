DO $$
DECLARE
  conflicts TEXT;
BEGIN
  SELECT string_agg(
    format('%s=%s trip_ids=%s', resource, resource_id, trip_ids),
    '; ' ORDER BY resource, resource_id
  )
  INTO conflicts
  FROM (
    SELECT 'truck'::TEXT AS resource, truck_id::TEXT AS resource_id,
           array_agg(id::TEXT ORDER BY assigned_at, id)::TEXT AS trip_ids
    FROM trips
    WHERE status IN ('ASSIGNED', 'IN_PROGRESS')
    GROUP BY truck_id
    HAVING count(*) > 1
    UNION ALL
    SELECT 'driver', user_id::TEXT,
           array_agg(id::TEXT ORDER BY assigned_at, id)::TEXT
    FROM trips
    WHERE status IN ('ASSIGNED', 'IN_PROGRESS')
    GROUP BY user_id
    HAVING count(*) > 1
  ) duplicate_active_trips;

  IF conflicts IS NOT NULL THEN
    RAISE EXCEPTION 'Active trip conflicts prevent migration 012: %', conflicts
      USING ERRCODE = '23505', HINT = 'Review the listed records; this migration does not modify trip data.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS ux_trips_active_truck_status
  ON trips(truck_id)
  WHERE status IN ('ASSIGNED', 'IN_PROGRESS');
