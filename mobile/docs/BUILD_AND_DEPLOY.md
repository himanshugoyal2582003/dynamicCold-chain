# ColdChain Mobile — Build, Verification & Deployment

## Local Verification

Run TypeScript typechecking and Expo linting before committing changes:

```bash
cd mobile
npm install
npm run typecheck   # npx tsc --noEmit
npm run lint        # npx expo lint
npx expo-doctor     # Check Expo SDK & dependency alignment
```

---

## Running Locally

```bash
# Start Metro bundler
npx expo start

# Or target a specific platform
npx expo start --android
npx expo start --ios
npx expo start --web
```

- **Expo Go** supports all currently bundled native modules (`expo-router`, `expo-secure-store`, `expo-location`, `react-native-screens`, `react-native-safe-area-context`).
- If you add a new native library not included in Expo Go, create a development build instead (`npx expo run:android` / `npx expo run:ios` or `eas build --profile development`).

---

## Cloud Builds with EAS

Use **Expo Application Services (EAS)** to build signed Android `.apk`/`.aab` and iOS `.ipa` binaries without local Xcode or Android Studio:

```bash
# Install or invoke EAS CLI
npx eas-cli@latest login
npx eas-cli@latest build:configure

# Build Android preview APK or production AAB
npx eas-cli@latest build --platform android --profile preview
npx eas-cli@latest build --platform android --profile production

# Build iOS
npx eas-cli@latest build --platform ios --profile production
```

For over-the-air JS updates:

```bash
npx eas-cli@latest update --branch production
```

> **Note**: Do not create or manually edit `android/` or `ios/` folders. Configure native permissions, icons, and plugins in `mobile/app.json` (Continuous Native Generation).

---

## Troubleshooting

- **"Cannot reach http://..."**:
  - Verify the ColdChain backend is running on port `4000`.
  - On an Android emulator, use `http://10.0.2.2:4000`.
  - On a physical device, use your computer's LAN IP (same Wi-Fi network) or an HTTPS tunnel/deployed URL, and update it in **More → Backend connection**.
- **Location sharing fails to start**:
  - Ensure a truck is assigned to the driver account and foreground location permission is granted when prompted.
