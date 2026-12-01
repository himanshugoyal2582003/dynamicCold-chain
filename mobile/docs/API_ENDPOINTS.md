# ColdChain Mobile — Backend API Endpoints

All requests go through `api(path, options, token)` in `src/lib/api.ts` with `Accept: application/json`, `Content-Type: application/json` (when a body is present), and `Authorization: Bearer <token>`.

## Authentication

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `POST` | `/api/auth/login` | Sign in with `{ email, password, role, client: "mobile" }` |
| `POST` | `/api/auth/signup` | Register `owner` or `admin` account (`adminCode` required for admin) |
| `GET` | `/api/auth/me` | Validate bearer token and fetch current `MobileUser` |
| `POST` | `/api/auth/logout` | Invalidate mobile session |

## Admin (`role === "admin"`)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/admin/metrics` | Platform summary (`total_owners`, `total_trucks`, `active_drivers`, `trucks_on_trip`) |
| `GET` | `/api/admin/owners` | List fleet owners |
| `POST` | `/api/admin/owners` | Register a new fleet owner |
| `GET` | `/api/admin/trucks` | List all trucks |
| `POST` | `/api/admin/trucks` | Add a truck for a selected `owner_id` |
| `POST` | `/api/admin/trucks/:id/assign-driver` | Assign `driverId` to a truck |
| `GET` | `/api/admin/users` | List driver accounts |
| `POST` | `/api/admin/users` | Create a driver account under a fleet owner |

## Fleet Owner (`role === "owner"`)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/owner/trucks` | List owner's trucks |
| `POST` | `/api/owner/trucks` | Add a truck (`plate_number`, `type`, `capacity_tons`, `target_temp_c`) |
| `POST` | `/api/owner/trucks/:id/assign-driver` | Assign `driverId` to a truck |
| `GET` | `/api/owner/drivers` | List owner's drivers |
| `POST` | `/api/owner/drivers` | Provision a driver account |

## Trips (Admin & Owner)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/trips` | List trips |
| `GET` | `/api/trips/resources` | Fetch assignable `trucks` and `drivers` |
| `POST` | `/api/trips` | Assign a shipment (`truck_id`, `user_id`, `origin`, `destination`, `cargo_type`, `notes`) |

## Driver (`role === "truckUser"`)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/truck/my-truck` | Fetch assigned truck details |
| `GET` | `/api/truck/assigned-trip` | Fetch current active or assigned trip |
| `GET` | `/api/truck/trip-history` | Fetch recent driver trips |
| `GET` | `/api/truck/telemetry` | Latest sensor/simulated telemetry & AI spoilage prediction |
| `POST` | `/api/truck/assign-trip` | Self-assign a trip (`origin`, `destination`, `cargo_type`) |
| `POST` | `/api/truck/start-trip` | Start the assigned trip |
| `PATCH` | `/api/truck/trips/:id/complete` | Mark an active trip as completed |
| `PATCH` | `/api/truck/target-temp` | Update truck target temperature (`targetTempC`, `-30` to `25°C`) |
| `POST` | `/api/truck/report-issue` | Submit a truck issue description to the fleet owner |
| `POST` | `/api/tracking/location` | Stream foreground GPS telemetry (`latitude`, `longitude`, `accuracy_m`, `speed_kmh`, `heading`, `timestamp`) |
