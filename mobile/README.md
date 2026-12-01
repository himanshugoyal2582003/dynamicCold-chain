# ColdChain Mobile

Expo and React Native mobile client for the **ColdChain** refrigerated fleet intelligence and telemetry platform. Admins, fleet owners, and drivers share a single app with role-scoped navigation and API access.

---

## Tech Stack

- **Framework**: Expo (`~58.1.0`) + React Native (`0.88.1`) + React (`19.3.0`)
- **Routing**: Expo Router (`~58.0.33`) with file-based routes in `src/app/`
- **Language**: TypeScript (`~6.0.3`)
- **Storage**: `expo-secure-store` for encrypted native bearer token & API URL persistence
- **Location**: `expo-location` for opt-in foreground GPS streaming during active trips

---

## Role-Based Capabilities

| Role | Tabs | Capabilities |
| :--- | :--- | :--- |
| **Admin** (`admin`) | `home`, `fleet`, `drivers`, `trips`, `more` | View platform metrics (owners, active trucks, drivers, on-trip count); register fleet owners; add trucks; create driver accounts; assign drivers to trucks; dispatch & monitor trips |
| **Fleet Owner** (`owner`) | `home`, `fleet`, `drivers`, `trips`, `more` | View fleet summary (trucks, drivers, on-trip & assigned counts); add trucks; provision driver accounts; assign drivers to trucks; assign shipments & view trip history |
| **Driver** (`truckUser`) | `home`, `trips`, `more` | View assigned truck & target temperature; inspect live IoT/simulated telemetry (temperature, humidity, door state, AI spoilage risk & remaining shelf life); self-assign, start, and complete trips; adjust target temperature (`-30` to `25°C`); report truck issues; share foreground GPS location |

---

## Quick Start

### 1. Prerequisites
- **Node.js** 18+ and **npm**
- **ColdChain Backend** running on port `4000` (see root [README.md](../README.md))
- **Expo Go** on iOS/Android, or an Android Emulator / iOS Simulator

### 2. Install & Configure

```bash
cd mobile
npm install
cp .env.example .env.local
```

Edit `.env.local` and set `EXPO_PUBLIC_API_URL`:
- **Android Emulator**: `http://10.0.2.2:4000` (default in `.env.example`)
- **iOS Simulator**: `http://localhost:4000`
- **Physical Device**: Your machine's LAN IP (e.g., `http://192.168.1.50:4000`) or your deployed HTTPS backend URL

> You can also change the backend URL at runtime from the **More → Backend connection** card inside the app.

### 3. Run the App

```bash
npm start          # Start Expo dev server
npm run android    # Open on Android emulator/device
npm run ios        # Open on iOS simulator/device
npm run web        # Open in web browser
```

### 4. Verify Code Quality

```bash
npm run typecheck  # tsc --noEmit
npm run lint       # expo lint
```

---

## Project Structure

```text
mobile/
├── app.json                 # Expo config, permissions, and plugins
├── package.json             # Dependencies and npm scripts
├── tsconfig.json            # TypeScript configuration
├── .env.example             # Sample EXPO_PUBLIC_API_URL config
├── AGENTS.md                # Expo/RN development guidelines
├── assets/                  # App icons and splash/adaptive icons
├── docs/                    # Detailed mobile documentation
│   ├── ARCHITECTURE.md      # Routing, auth/session lifecycle, and GPS flow
│   ├── API_ENDPOINTS.md     # Backend REST endpoints consumed by the app
│   └── BUILD_AND_DEPLOY.md  # Typecheck, lint, EAS Build, and troubleshooting
└── src/
    ├── app/
    │   ├── _layout.tsx      # Root Stack navigator + SessionProvider
    │   ├── index.tsx        # Auth gate redirecting to /home or /login
    │   ├── login.tsx        # Role-selected sign in (Admin / Owner / Driver)
    │   ├── signup.tsx       # Owner & Admin account registration
    │   └── home.tsx         # Role-scoped tab workspace
    └── lib/
        ├── api.ts           # Fetch wrapper, SecureStore token & API URL helpers
        └── session.tsx      # React Context for auth state & session persistence
```

---

## Documentation

- [Architecture & Auth Flow](./docs/ARCHITECTURE.md)
- [Backend API Endpoints](./docs/API_ENDPOINTS.md)
- [Build, Verification & Deployment](./docs/BUILD_AND_DEPLOY.md)
