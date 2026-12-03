# LetSplit – Chrome/Edge Web Testing Support Design

**Date:** December 3, 2026  
**Size:** Small cross-platform change (adds web testing adapters without modifying Android native setup or `spendorax/`)  
**Target Browsers:** Local Chrome & Microsoft Edge via `npx expo start --web` (`http://localhost:8081`)

---

## 1. Intent & Why

Enable full interactive testing of **LetSplit** in local Chrome/Edge browsers (`npx expo start --web`) against live Firebase Auth + Cloud Firestore while preserving local cache and offline sync-queue behavior across page refreshes, and leaving the Android release APK build pipeline untouched.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Full mobile feature parity in Chrome/Edge: sign in/register/password reset/display name, real-time Firestore group sync, group creation/invites/guest claiming, equal/custom expense creation/editing/soft-delete, offline queueing + manual/auto retry + discard, balances/debt simplification, settlements, and CSV/JSON export download.
- Persist local cached data (`groups`, `group_members`, `expenses`, `settlements`, `sync_queue`, `sync_meta`) and Auth login session across browser page reloads.
- Keep `android/app/src/apk/app-release.apk` and all Android native behavior unchanged.

### Non-Goals
- Public web hosting/deployment, SEO, or desktop-specific multi-pane UI redesign.
- Multi-tab concurrent write locking in `localStorage`.
- Adding WebAssembly SQLite binaries.

### Anti-Goals
- Upgrading Expo SDK 51 (`^51.0.39`) or React Native (`0.74.5`) native packages.
- Dropping local SQLite cache on web or stubbing repositories with no-ops.
- Breaking pure Node unit test execution (`npm test` without browser/Expo runtime).

---

## 3. Constraints

- **Expo SDK 51 / RN `0.74.5` lock:** Only install the Expo 51-compatible `react-native-web` package; add no Android native modules.
- **Browser API limits:** Modern Chrome/Edge removed WebSQL (`window.openDatabase`), `expo-sqlite` v14 throws `Unimplemented` on web, cross-origin `fetch('https://clients3.google.com/generate_204', { method: 'HEAD' })` fails CORS in browsers, and `expo-file-system` / `expo-sharing` / `BackHandler` are native mobile APIs.
- **Firebase Auth domain allowlist:** Running on `http://localhost:8081` requires `localhost` to be listed under Firebase Console → Authentication → Settings → Authorized domains.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **1. Shared JS SQL engine + `localStorage` (`sqliteClient.web.js`)** | Extract the synchronous SQL engine currently in `test/test_database.js` into `src/database/sqliteEngine.js`, and expose it on web via `src/database/sqliteClient.web.js` with `localStorage` persistence and in-memory fallback. | Supports LetSplit's SQL subset (~5 MB `localStorage` quota) rather than arbitrary SQLite features, in exchange for zero WASM dependencies, synchronous boot matching Android, and shared test coverage. | **Chosen** |
| **2. WebAssembly SQLite (`sql.js`)** | Bundle and load `sql.js` `.wasm` asynchronously before `initDatabase()` in `App.js` and persist snapshots to browser storage. | Executes full SQLite C engine in-browser, but adds a `.wasm` dependency, Metro asset config, and async startup gating in `App.js`. | Rejected |

*(Skipping local persistence was ruled out because `cacheRepository.js` and `queueRepository.js` back offline queueing, balances, and logout safety checks.)*

---

## 5. Architecture & Components

1. **Expo Web Dependency & Config (`package.json`, `app.json`)**
   - Install Expo 51-compatible `react-native-web`.
   - Enable `"web"` in `app.json` under `expo.platforms`.
2. **Web SQLite Adapter (`src/database/sqliteEngine.js`, `src/database/sqliteClient.web.js`, `test/test_database.js`)**
   - Extract `createInMemorySqliteDb` (and snapshot export/hydrate helpers) into `src/database/sqliteEngine.js`; have `test/test_database.js` import and test it directly.
   - Add `src/database/sqliteClient.web.js` exporting the same interface as `src/database/sqliteClient.js` (`DEFAULT_DB_NAME`, `getDatabase`, `resetDatabaseClient`, validation/JSON helpers). On `getDatabase()`, load persisted JSON snapshot from `window.localStorage` (`letsplit.sqlite.v1`) and flush snapshots safely after top-level writes (`execSync`, `runSync`, and committed `withTransactionSync` blocks; never mid-rolled-back transaction), with an in-memory fallback if `localStorage` is unavailable/full.
   - Android continues resolving `src/database/sqliteClient.js` (`expo-sqlite`).
3. **Connectivity & Offline Testing (`src/context/NetworkContext.js`)**
   - Keep native `defaultFetchProbe` on iOS/Android/Node.
   - On `Platform.OS === 'web'` when running in a browser (`window` / `navigator`), detect connectivity via `navigator.onLine` + browser `online`/`offline` event listeners (so Chrome/Edge DevTools **Offline** toggle triggers offline queueing & reconnect flushing immediately without CORS false negatives).
4. **Firebase Auth Web Persistence (`src/services/firebase.js`)**
   - When `getReactNativePersistence` is unavailable (browser build of `firebase/auth`), ensure Firebase Auth initializes cleanly with `getAuth(app)` / browser persistence fallback so logins persist across page refreshes in Chrome/Edge.
5. **Browser File Export & Invite Sharing (`src/services/exportService.js`, `src/screens/groups/GroupMembersScreen.js`)**
   - In `exportService.js`, when `document` and `Blob` exist (and custom `fileSystem` / `sharing` test doubles are not injected), trigger a standard browser `<a download>` file download for CSV and JSON backups.
   - In `GroupMembersScreen.js`, use `navigator.share` -> `navigator.clipboard.writeText` fallback -> visible copy message when running on web so invite codes work cleanly in Chrome/Edge.
6. **Web UI / Navigation Guards (`src/navigation/MainTabs.js`, `src/components/ScreenShell.js`, `App.js`)**
   - Guard `BackHandler.addEventListener` cleanly when unavailable or no-op in `react-native-web`.
   - Guard `KeyboardAvoidingView` on web (`Platform.OS === 'web'` avoids mobile keyboard offset artifacts) and apply a clean centered mobile-friendly max-width container style inside `ScreenShell` on wide browser viewports (preserving 100% mobile layout).

---

## 6. Verification Scope (For Implementation Plan)

- Existing + new Node unit tests (`npm test`): shared `sqliteEngine.js`, `sqliteClient.web.js` snapshot persistence/rollback & quota fallback, `NetworkContext` web mode, `exportService` web download path.
- Real Metro Web verification (`npx expo export --platform web` and live `npx expo start --web` in Chrome/Edge using the browser/UI flow) confirming boot, Firebase Auth, Firestore sync, offline toggle/queue, and CSV/JSON export.
