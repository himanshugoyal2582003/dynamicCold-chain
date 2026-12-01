# ColdChain Windows

This is the Electron desktop shell for the existing Next.js app in `frontend/`. The frontend remains the source of truth; the Windows installer contains its production standalone build.

## Configure the API

The desktop app needs the ColdChain backend running. By default it connects to `http://localhost:4000`.

For a different backend, build with `NEXT_PUBLIC_API_URL` set so browser-side pages that call the API directly use the right address. At runtime the Electron shell passes `BACKEND_API_URL` to the local Next.js server so the `/api` proxy can reach the backend.

PowerShell example:

```powershell
$env:NEXT_PUBLIC_API_URL = 'http://localhost:4000'
$env:BACKEND_API_URL = 'http://localhost:4000'
npm run build
```

In production, configure backend `CORS_ORIGIN` to include `http://127.0.0.1:3001`, `http://127.0.0.1:3002`, and `http://127.0.0.1:3000`. The desktop shell uses those local ports so direct API and WebSocket calls follow the backend's origin allowlist.

## Run and package

From this directory, route npm and Electron downloads through the project drive before installing. This helps when the Windows system drive is low on space:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

After installing, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1` to build the Next.js standalone server and create a Windows NSIS installer in `release/`. `npm run pack` creates an unpacked Windows app directory for local inspection.

The Electron renderer keeps context isolation enabled and Node integration disabled. Electron starts the local Next.js server as a child process and stops it when the desktop app exits.
