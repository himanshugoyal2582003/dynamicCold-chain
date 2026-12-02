ALTER TABLE trips ADD COLUMN IF NOT EXISTS origin_warehouse_id VARCHAR(64);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS destination_warehouse_id VARCHAR(64);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS origin_latitude NUMERIC(10,7);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS origin_longitude NUMERIC(10,7);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS destination_latitude NUMERIC(10,7);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS destination_longitude NUMERIC(10,7);

ALTER TABLE trips DROP CONSTRAINT IF EXISTS trips_origin_latitude_range;
ALTER TABLE trips ADD CONSTRAINT trips_origin_latitude_range
  CHECK (origin_latitude IS NULL OR origin_latitude BETWEEN -90 AND 90) NOT VALID;
ALTER TABLE trips DROP CONSTRAINT IF EXISTS trips_origin_longitude_range;
ALTER TABLE trips ADD CONSTRAINT trips_origin_longitude_range
  CHECK (origin_longitude IS NULL OR origin_longitude BETWEEN -180 AND 180) NOT VALID;
ALTER TABLE trips DROP CONSTRAINT IF EXISTS trips_destination_latitude_range;
ALTER TABLE trips ADD CONSTRAINT trips_destination_latitude_range
  CHECK (destination_latitude IS NULL OR destination_latitude BETWEEN -90 AND 90) NOT VALID;
ALTER TABLE trips DROP CONSTRAINT IF EXISTS trips_destination_longitude_range;
ALTER TABLE trips ADD CONSTRAINT trips_destination_longitude_range
  CHECK (destination_longitude IS NULL OR destination_longitude BETWEEN -180 AND 180) NOT VALID;
