# ColdChain Mobile

Expo and React Native mobile client for the ColdChain API. Admins, fleet owners, and drivers use the same app with role-scoped screens and API access.

## Start

1. Install the packages from `package.json` in this directory.
2. Copy `.env.example` to `.env.local` and set `EXPO_PUBLIC_API_URL`.
3. Start the backend on port 4000, then run `npm start` in this directory and open the project with Expo Go.

For an Android emulator, `http://10.0.2.2:4000` reaches the development computer. For iOS Simulator use `http://localhost:4000`. A physical phone needs the computer's LAN IP or a deployed HTTPS backend. The API address can also be changed inside Account.

## Included

- Role-specific sign in and owner/admin account setup.
- Secure native session storage and sign out.
- Admin overview, owner/truck/driver management, truck assignment, and trip dispatch.
- Owner fleet, driver, and shipment overview.
- Driver truck and trip controls, issue reporting, trip history, and opt-in foreground GPS sharing while a trip is active.

The backend must accept native bearer sessions. Mobile login requests use `client: "mobile"`; the backend returns its 8-hour session token only for those requests. The app stores it with Expo SecureStore. Browser sessions continue to use httpOnly cookies.

Location sharing requires foreground permission and runs only while the app is open. Background location is not enabled.
