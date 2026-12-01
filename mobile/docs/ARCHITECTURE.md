# ColdChain Mobile Architecture

## Navigation & Routing

ColdChain Mobile uses **Expo Router** (`src/app/`) with a root `<Stack>` navigator wrapped in `<SessionProvider>`:

1. `src/app/_layout.tsx` — Mounts `SessionProvider`, sets `StatusBar` to `dark`, and configures a headerless `Stack` with background `#F6F7F5`.
2. `src/app/index.tsx` — Entry route. Waits for `SessionProvider` hydration (`loading === false`) and redirects via `router.replace()` to `/home` if authenticated or `/login` otherwise.
3. `src/app/login.tsx` — Role selector (`admin`, `owner`, `truckUser`), email/password form, and link to `/signup`.
4. `src/app/signup.tsx` — Account registration for `owner` and `admin` (requires `adminCode` when registering an admin). Drivers are provisioned by owners or admins inside the app.
5. `src/app/home.tsx` — Main authenticated workspace with role-filtered bottom tabs:
   - **Admin / Owner**: `home`, `fleet`, `drivers`, `trips`, `more`
   - **Driver (`truckUser`)**: `home`, `trips`, `more`

---

## Authentication & Session Lifecycle

Unlike the Next.js web frontend (which uses `httpOnly` cookies), the mobile client uses bearer tokens:

1. **Login (`POST /api/auth/login`)**: Sends `{ email, password, role, client: "mobile" }`.
2. **Token Storage**: The backend returns an 8-hour `accessToken` when `client === "mobile"`. `src/lib/api.ts` persists both `accessToken` (`coldchain_mobile_token`) and the serialized `MobileUser` (`coldchain_mobile_user`) in `expo-secure-store`.
3. **Session Hydration**: On app launch, `SessionProvider` reads the stored session and validates it against `GET /api/auth/me`. If validation fails or a `401` is returned on any request, the stored token is cleared and the user is returned to `/login`.
4. **Sign Out**: Stops any active location subscription, calls `POST /api/auth/logout`, and clears `expo-secure-store`.

---

## API Base URL Resolution

`getApiBaseUrl()` in `src/lib/api.ts` resolves the backend URL in this order:
1. User-saved URL in `expo-secure-store` (`coldchain_mobile_api_url`, editable in **More → Backend connection**).
2. `process.env.EXPO_PUBLIC_API_URL` from `.env.local`.
3. Fallback: `http://localhost:4000`.

---

## Foreground GPS Location Sharing

Drivers can stream live GPS coordinates during an active (`IN_PROGRESS`) trip:

- **Permission**: `Location.requestForegroundPermissionsAsync()` (configured in `app.json` via `expo-location` plugin). Background location is **not** enabled.
- **Cadence**: `Location.watchPositionAsync` with `Accuracy.Balanced`, `timeInterval: 15000` (15s), and `distanceInterval: 25` (25m).
- **Payload**: Sends `latitude`, `longitude`, `accuracy_m`, `speed_kmh` (converted from m/s), `heading`, and ISO `timestamp` to `POST /api/tracking/location`.
- **Lifecycle**: Automatically starts when a driver taps **Start trip** (if not already active) and stops on **Complete trip**, **Stop location sharing**, **Sign out**, or component unmount.
