# LetSplit Chrome/Edge Web Testing Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable LetSplit to run locally in Chrome and Microsoft Edge (`npx expo start --web`) with full mobile parity—persistent local cache, offline queue/reconnect sync, persistent Firebase Auth, CSV/JSON download export, and invite sharing—while leaving the Android APK build pipeline untouched.

**Architecture:** Install Expo SDK 51-compatible `react-native-web` and add platform-specific web adapters rather than replacing mobile code. Extract the synchronous pure-JS SQL engine currently embedded in `test/test_database.js` into `src/database/sqliteEngine.js`, back Metro's `src/database/sqliteClient.web.js` with `localStorage` snapshot persistence + memory fallback, adapt browser-incompatible APIs (`NetworkContext`, Firebase Auth initialization, `exportService`, `Share`, `BackHandler`, `KeyboardAvoidingView`), and verify end-to-end both in Node tests and live Metro Web / Chrome-Edge.

**Tech Stack:** Expo `^51.0.39`, React `18.2.0`, `react-dom` `18.2.0`, `react-native` `0.74.5`, `react-native-web` (Expo 51 compatible), Firebase JS SDK `^10.14.1`, Node `assert` test runner (`npm test`), `@expo/cli` Metro Web (`npx expo start --web`).

**Spec:** [2026-12-03-web-testing-support-design.md](file:///c:/Users/Prabu.S/Prabuchiyan/letsplit/docs/superpowers/specs/2026-12-03-web-testing-support-design.md)

---

## Global Constraints

- Do NOT modify or adopt code from the sibling `spendorax` directory.
- Keep `expo` (`^51.0.39`), `react` (`18.2.0`), `react-native` (`0.74.5`), `expo-sqlite` (`~14.0.6`), and all Android native dependencies unchanged; add only Expo 51-compatible `react-native-web`.
- Do NOT alter Android runtime SQLite (`src/database/sqliteClient.js`) or native Gradle release build settings.
- Keep pure Node unit tests (`npm test`) runnable without a browser or native runtime (`typeof window === 'undefined'`, `typeof document === 'undefined'`).
- Preserve `.env` / Firebase public config reading (`EXPO_PUBLIC_FIREBASE_*` static member accesses).

## Review Focus

- **Rolled-back transactions leaking to `localStorage`:** If `db.withTransactionSync(...)` throws mid-transaction, the rolled-back mutation must never be saved to `localStorage` (snapshot flushes only on committed top-level writes).
- **Corrupted or quota-exceeded `localStorage`:** Invalid JSON in `letsplit.sqlite.v1` or `QuotaExceededError` / disabled storage on `setItem` must never crash boot or block writes; reset cleanly / fall back to memory silently.
- **CORS blocking browser network detection:** Browser `fetch('https://clients3.google.com/generate_204')` fails CORS in Chrome/Edge; `NetworkContext` on web must listen to `navigator.onLine` + `online`/`offline` events cleanly without breaking Node or native tests.
- **Auth session loss on page refresh:** Browser `firebase/auth` omits `getReactNativePersistence`; `getFirebaseClients()` must use `getAuth(app)` when `getReactNativePersistence` is unavailable so IndexedDB/`localStorage` session persistence stays active across reloads.
- **DOM export & share fallback cleanup:** Browser `<a download>` CSV/JSON exports must revoke `ObjectURL` and remove temporary DOM nodes even if `.click()` throws, and desktop Chrome/Edge invite sharing must fall back cleanly to clipboard when `navigator.share` is unavailable or cancelled.

---

### Task 1: Shared JS SQL Engine & `localStorage`-Backed `sqliteClient.web.js`

**Files:**
- Create: `src/database/sqliteEngine.js`
- Create: `src/database/sqliteClient.web.js`
- Modify: `test/test_database.js:7-596`
- Test: `test/test_database.js`

**Interfaces:**
- Produces (`src/database/sqliteEngine.js`):
  - `createSqliteDb(options?: { initialSnapshot?: object, onMutate?: () => void }) -> { execSync, runSync, getAllSync, withTransactionSync, exportSnapshot, importSnapshot, _tables, _indexes, _getTxDepth }`
- Produces (`src/database/sqliteClient.web.js`):
  - Identical exports to `src/database/sqliteClient.js`: `DEFAULT_DB_NAME`, `getDatabase(dbClient?, options?)`, `resetDatabaseClient()`, `assertNonEmptyString`, `assertPositivePaise`, `validateSplitsMap`, `parseJsonColumn`, plus `STORAGE_KEY_PREFIX` (`'letsplit.sqlite.v1.'`) and internal test option `{ storage }` for injecting mock `localStorage` in Node tests.
- Consumes (`test/test_database.js`): imports `createSqliteDb` from `../src/database/sqliteEngine` instead of duplicating `createInMemorySqliteDb` inline.

- [ ] **Step 1: Write failing web persistence, rollback, and corrupt/quota recovery tests in `test/test_database.js`**

```js
// Add near the end of runAllTests() in test/test_database.js:
runTest('sqliteClient.web persists snapshots across reloads, recovers from corrupt JSON/quota errors, and avoids persisting rolled-back transactions', () => {
  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const webClient = require('../src/database/sqliteClient.web');
  webClient.resetDatabaseClient();

  const db1 = webClient.getDatabase(null, { storage: mockStorage });
  initDatabase(db1);
  cacheRepository(db1).upsertGroups([
    { id: 'g1', name: 'Trip', currency: 'INR', status: 'ACTIVE', createdByUid: 'u1', memberUserIds: ['u1'] },
  ]);
  queueRepository(db1).enqueuePendingExpense({
    id: 'exp-1',
    groupId: 'g1',
    description: 'Tea',
    amountPaise: 5000,
    paidByMemberId: 'u1',
    splitType: 'EQUAL',
    participantMemberIds: ['u1'],
    splits: { u1: 5000 },
    expenseDate: '2026-12-03',
  });

  // Rolled-back transaction must not persist partial writes
  assert.throws(() => {
    db1.withTransactionSync(() => {
      cacheRepository(db1).upsertGroups([
        { id: 'g_abort', name: 'Aborted', currency: 'INR', status: 'ACTIVE', createdByUid: 'u1', memberUserIds: ['u1'] },
      ]);
      throw new Error('force rollback');
    });
  }, /force rollback/);

  // Simulate full browser reload into a fresh db instance using same storage
  webClient.resetDatabaseClient();
  const db2 = webClient.getDatabase(null, { storage: mockStorage });
  initDatabase(db2);
  const reloadedGroups = cacheRepository(db2).getGroups();
  assert.strictEqual(reloadedGroups.length, 1);
  assert.strictEqual(reloadedGroups[0].id, 'g1');
  assert.strictEqual(queueRepository(db2).getPendingQueueItems().length, 1);

  // Corrupted storage falls back cleanly without throwing
  webClient.resetDatabaseClient();
  mockStorage.setItem(`${webClient.STORAGE_KEY_PREFIX}${webClient.DEFAULT_DB_NAME}`, '{not-valid-json');
  const db3 = webClient.getDatabase(null, { storage: mockStorage });
  assert.doesNotThrow(() => initDatabase(db3));
  assert.strictEqual(cacheRepository(db3).getGroups().length, 0);

  // QuotaExceededError on write falls back to in-memory without failing
  webClient.resetDatabaseClient();
  const failingStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  const db4 = webClient.getDatabase(null, { storage: failingStorage });
  initDatabase(db4);
  assert.doesNotThrow(() => {
    cacheRepository(db4).upsertGroups([
      { id: 'g_mem', name: 'Memory Only', currency: 'INR', status: 'ACTIVE', createdByUid: 'u1', memberUserIds: ['u1'] },
    ]);
  });
  assert.strictEqual(cacheRepository(db4).getGroups().length, 1);
  webClient.resetDatabaseClient();
});
```

- [ ] **Step 2: Run database tests to verify failure**

Run: `node test/test_database.js`
Expected: FAIL with `Cannot find module '../src/database/sqliteClient.web'`

- [ ] **Step 3: Extract `createSqliteDb` to `src/database/sqliteEngine.js` and update `test/test_database.js`**

Move the SQL engine currently in `test/test_database.js:7-592` cleanly into `src/database/sqliteEngine.js` as `createSqliteDb({ initialSnapshot, onMutate } = {})`:
- Support `exportSnapshot()` -> serializable `{ tables: { [name]: { columns, primaryKey, uniqueColumns, notNullColumns: [...], defaults, rows } }, indexes: { [name]: ... } }`.
- Support `importSnapshot(snapshot)` -> validates plain object shape and hydrates `tables`/`indexes` (throwing/ignoring gracefully if malformed).
- Call `onMutate()` ONLY after `execSync` completes when `txDepth === 0`, after `runSync` completes when `txDepth === 0`, and after top-level `withTransactionSync` commits without throwing (`txDepth` returns to `0`).
- In `test/test_database.js`, define `createInMemorySqliteDb` as `() => createSqliteDb()` so existing tests stay 100% preserved.

- [ ] **Step 4: Implement `src/database/sqliteClient.web.js`**

Implement `sqliteClient.web.js` with exact helper parity to `src/database/sqliteClient.js` (`validateDbClient`, `assertNonEmptyString`, `assertPositivePaise`, `validateSplitsMap`, `parseJsonColumn`):
- Resolve storage from `(options && options.storage) || (typeof window !== 'undefined' ? window.localStorage : null) || (typeof globalThis !== 'undefined' ? globalThis.localStorage : null)`.
- `getDatabase(dbClient, options)`: if `dbClient` is provided, validate & return it; otherwise create/reuse cached `createSqliteDb` seeded from `JSON.parse(storage.getItem(STORAGE_KEY_PREFIX + DEFAULT_DB_NAME))` inside `try/catch` (clearing/ignoring corrupt data), with `onMutate` persisting `JSON.stringify(db.exportSnapshot())` inside `try/catch` (silently ignoring `QuotaExceededError` / storage security errors).
- Also check `clearAllLocalData` clears rows cleanly and updates storage via `withTransactionSync`.

- [ ] **Step 5: Run database tests and full suite**

Run: `node test/test_database.js; npm test`
Expected: `PASSED: test_database.js` and `Test summary: 7/7 passed.`

- [ ] **Step 6: Commit Task 1**

```powershell
git add src/database/sqliteEngine.js src/database/sqliteClient.web.js test/test_database.js
git commit -m "feat(web): extract shared JS SQL engine and add localStorage-backed sqliteClient.web.js"
```

---

### Task 2: Install `react-native-web`, Enable Web Platform Config, & Guard Web Navigation/Layout

**Files:**
- Create: `src/utils/platformHelpers.js`
- Modify: `package.json`, `package-lock.json`, `app.json`
- Modify: `src/navigation/MainTabs.js:1-70`
- Modify: `src/components/ScreenShell.js:172-285`
- Test: `test/test_screens_smoke.js`

**Interfaces:**
- Produces (`src/utils/platformHelpers.js`): pure-JS module (no top-level `'react-native'` import or JSX so Node tests import directly):
  - `subscribeHardwareBack({ Platform, BackHandler, onBack }) -> (() => void)`
  - `getShellWebContainerStyle(platformOs) -> object | null`
  - `shareInviteMessage({ code, message, Platform, Share, navigatorObj }) -> Promise<'shared' | 'copied' | 'code_visible'>`
- Consumes (`src/navigation/MainTabs.js`, `src/components/ScreenShell.js`): imports `subscribeHardwareBack` and `getShellWebContainerStyle` from `../utils/platformHelpers`.

- [ ] **Step 1: Write failing unit tests in `test/test_screens_smoke.js` for web config and `platformHelpers` UI/BackHandler guards**

```js
// Add to test/test_screens_smoke.js:
runTest('app.json and package.json configure Expo Web cleanly alongside Android', () => {
  const root = path.resolve(__dirname, '..');
  const appConfig = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(appConfig.expo?.platforms) && appConfig.expo.platforms.includes('android'));
  assert.ok(appConfig.expo.platforms.includes('web'));
  assert.ok(pkg.dependencies && typeof pkg.dependencies['react-native-web'] === 'string');
});

runTest('platformHelpers subscribeHardwareBack and getShellWebContainerStyle handle web without BackHandler or keyboard offset errors', () => {
  const {
    subscribeHardwareBack,
    getShellWebContainerStyle,
  } = require('../src/utils/platformHelpers');

  const cleanupNoListener = subscribeHardwareBack({
    Platform: { OS: 'web' },
    BackHandler: undefined,
    onBack: () => true,
  });
  assert.strictEqual(typeof cleanupNoListener, 'function');
  assert.doesNotThrow(() => cleanupNoListener());

  const cleanupBrokenSub = subscribeHardwareBack({
    Platform: { OS: 'android' },
    BackHandler: { addEventListener: () => ({}) },
    onBack: () => true,
  });
  assert.doesNotThrow(() => cleanupBrokenSub());

  let removed = false;
  const cleanupAndroid = subscribeHardwareBack({
    Platform: { OS: 'android' },
    BackHandler: { addEventListener: () => ({ remove: () => { removed = true; } }) },
    onBack: () => true,
  });
  cleanupAndroid();
  assert.strictEqual(removed, true);

  assert.strictEqual(getShellWebContainerStyle('android'), null);
  const webStyle = getShellWebContainerStyle('web');
  assert.ok(webStyle && webStyle.maxWidth >= 600 && webStyle.alignSelf === 'center');
});
```

- [ ] **Step 2: Run screen tests to verify failure**

Run: `node test/test_screens_smoke.js`
Expected: FAIL (`Cannot find module '../src/utils/platformHelpers'`)

- [ ] **Step 3: Install `react-native-web` via `npx expo install` and update `app.json` + `package.json`**

Run: `npx expo install react-native-web`
Verify `package.json` still pins `"expo": "^51.0.39"` and `"react-native": "0.74.5"`. Add `"web": "expo start --web"` to `package.json` `scripts`, and update `app.json` `expo.platforms` to `["android", "web"]`.

- [ ] **Step 4: Create `src/utils/platformHelpers.js` and wire into `MainTabs.js` & `ScreenShell.js`**

- In `src/utils/platformHelpers.js`: keep zero top-level `'react-native'` or JSX imports; implement `subscribeHardwareBack`, `getShellWebContainerStyle`, and `shareInviteMessage` (lazy-resolving `react-native` inside `try/catch` only when overrides aren't passed).
- In `src/navigation/MainTabs.js`: import `Platform` and `subscribeHardwareBack`; wire `subscribeHardwareBack({ Platform, BackHandler, onBack })` inside `useFocusEffect`.
- In `src/components/ScreenShell.js`: call `getShellWebContainerStyle(Platform.OS)`; skip `<KeyboardAvoidingView>` wrapper when `Platform.OS === 'web'`; apply `getShellWebContainerStyle(Platform.OS)` cleanly inside header, sync banner, main container, and footer on web.

- [ ] **Step 5: Run tests to verify pass**

Run: `node test/test_screens_smoke.js; npm test`
Expected: `PASSED: test_screens_smoke.js` and `Test summary: 7/7 passed.`

- [ ] **Step 6: Commit Task 2**

```powershell
git add package.json package-lock.json app.json src/utils/platformHelpers.js src/navigation/MainTabs.js src/components/ScreenShell.js test/test_screens_smoke.js
git commit -m "feat(web): add react-native-web, web platform config, and navigation/layout guards"
```

---

### Task 3: Web Network Detection (`NetworkContext.js`) & Firebase Auth Web Session Persistence (`firebase.js`)

**Files:**
- Modify: `src/context/NetworkContext.js:1-251`
- Modify: `src/services/firebase.js:53-115`
- Test: `test/test_auth_and_network.js`

**Interfaces:**
- Produces (`src/context/NetworkContext.js`):
  - `isWebBrowserRuntime(deps?) -> boolean` (`Platform.OS === 'web'` and `window`/`navigator` available)
  - `createBrowserOnlineProbe(navigatorObj) -> () => Promise<boolean>`
  - `attachBrowserConnectivityListeners(windowObj, checker) -> () => void`
- Updates (`src/services/firebase.js`):
  - `getFirebaseClients(deps)`: uses `initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) })` when `getReactNativePersistence` is a function (React Native / stubbed native tests); otherwise prefers `getAuth(app)` (browser persistence `[indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence]` without throwing or dropping sessions across reloads), falling back to `initializeAuth(app)` only if `getAuth` is unavailable or returns null.

- [ ] **Step 1: Write failing tests in `test/test_auth_and_network.js` for web network listeners & browser Auth branch**

```js
// Add to main() in test/test_auth_and_network.js:
await runTest('NetworkContext browser probe and online/offline listeners track navigator.onLine without CORS fetch', async () => {
  const {
    createBrowserOnlineProbe,
    attachBrowserConnectivityListeners,
    createReachabilityChecker,
  } = require('../src/context/NetworkContext');

  const nav = { onLine: false };
  const probe = createBrowserOnlineProbe(nav);
  assert.strictEqual(await probe(), false);
  nav.onLine = true;
  assert.strictEqual(await probe(), true);

  const listeners = {};
  const fakeWindow = {
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    removeEventListener: (ev, fn) => { if (listeners[ev] === fn) delete listeners[ev]; },
  };
  const checker = createReachabilityChecker({ probeFn: probe, initialOnline: true });
  const detach = attachBrowserConnectivityListeners(fakeWindow, checker);
  assert.strictEqual(typeof listeners.online, 'function');
  assert.strictEqual(typeof listeners.offline, 'function');

  listeners.offline();
  assert.strictEqual(checker.getState().isOnline, false);
  listeners.online();
  assert.strictEqual(checker.getState().isOnline, true);

  detach();
  assert.strictEqual(listeners.online, undefined);
  assert.strictEqual(listeners.offline, undefined);
});

await runTest('firebase.js uses getAuth(app) when getReactNativePersistence is absent (browser web session persistence)', async () => {
  const prevEnv = {
    apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
    projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
  };
  process.env.EXPO_PUBLIC_FIREBASE_API_KEY = 'web-key';
  process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = 'web-project';
  process.env.EXPO_PUBLIC_FIREBASE_APP_ID = '1:999:web:web';
  resetFirebaseClients();

  let getAuthCalls = 0;
  let initializeAuthCalls = 0;
  const fakeApp = { name: '[DEFAULT]' };
  const fakeBrowserAuth = { name: 'browser-auth' };
  const fakeDb = { name: 'db' };
  try {
    const clients = getFirebaseClients({
      firebaseApp: { getApps: () => [], getApp: () => fakeApp, initializeApp: () => fakeApp },
      firebaseAuth: {
        getAuth: () => { getAuthCalls += 1; return fakeBrowserAuth; },
        initializeAuth: () => { initializeAuthCalls += 1; return fakeBrowserAuth; },
      },
      firebaseFirestore: {
        memoryLocalCache: () => ({}),
        initializeFirestore: () => fakeDb,
        getFirestore: () => fakeDb,
      },
    });
    assert.strictEqual(clients.auth, fakeBrowserAuth);
    assert.strictEqual(getAuthCalls, 1);
    assert.strictEqual(initializeAuthCalls, 0);
  } finally {
    resetFirebaseClients();
    if (prevEnv.apiKey !== undefined) process.env.EXPO_PUBLIC_FIREBASE_API_KEY = prevEnv.apiKey;
    else delete process.env.EXPO_PUBLIC_FIREBASE_API_KEY;
    if (prevEnv.projectId !== undefined) process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = prevEnv.projectId;
    else delete process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
    if (prevEnv.appId !== undefined) process.env.EXPO_PUBLIC_FIREBASE_APP_ID = prevEnv.appId;
    else delete process.env.EXPO_PUBLIC_FIREBASE_APP_ID;
  }
});
```

- [ ] **Step 2: Run auth & network tests to verify failure**

Run: `node test/test_auth_and_network.js`
Expected: FAIL (`createBrowserOnlineProbe is not a function`, `initializeAuthCalls` was `1` instead of `0`)

- [ ] **Step 3: Implement browser connectivity in `src/context/NetworkContext.js`**

- Detect browser web runtime safely via `isWebBrowserRuntime()` checking lazy-loaded `Platform.OS === 'web'` (wrapped inside `try/catch` with zero top-level `'react-native'` import so Node test runners keep passing cleanly) plus `typeof window !== 'undefined' && typeof navigator !== 'undefined'`.
- Export `createBrowserOnlineProbe(navigatorObj)` returning `async () => (navigatorObj && typeof navigatorObj.onLine === 'boolean' ? navigatorObj.onLine : true)`.
- Export `attachBrowserConnectivityListeners(windowObj, checker)` wiring `online` -> `checker.reportNetworkSuccess()` and `offline` -> `checker.reportNetworkFailure()` and returning an unsubscribe function removing both handlers.
- In `NetworkProvider`, default `probeFn` to `createBrowserOnlineProbe(navigator)` and `initialOnline` to `navigator.onLine` when `isWebBrowserRuntime()` is true (unless caller overrides `probeFn`), and attach/cleanup `attachBrowserConnectivityListeners(window, checker)` in `React.useEffect`.

- [ ] **Step 4: Implement browser Auth branch in `src/services/firebase.js`**

In `getFirebaseClients(deps)`:
- When `typeof getReactNativePersistence === 'function'`, retain exact RN behavior (`initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) })`, catching `auth/already-initialized` -> `getAuth(app)`).
- Otherwise (web browser / Node without `getReactNativePersistence`), call `getAuth(app)` when `typeof getAuth === 'function'` (falling back to `initializeAuth(app)` only if `getAuth` is unavailable or returns falsy).

- [ ] **Step 5: Run auth & network tests and full suite**

Run: `node test/test_auth_and_network.js; npm test`
Expected: `PASSED: test_auth_and_network.js` and `Test summary: 7/7 passed.`

- [ ] **Step 6: Commit Task 3**

```powershell
git add src/context/NetworkContext.js src/services/firebase.js test/test_auth_and_network.js
git commit -m "feat(web): add browser connectivity listeners and web Firebase Auth session persistence"
```

---

### Task 4: Browser File Export (`exportService.js`) & Invite Sharing/Copy (`GroupMembersScreen.js`)

**Files:**
- Modify: `src/services/exportService.js:59-135`
- Modify: `src/utils/platformHelpers.js`
- Modify: `src/screens/groups/GroupMembersScreen.js:1-15, 240-260`
- Test: `test/test_sync_and_conflicts.js`, `test/test_screens_smoke.js`

**Interfaces:**
- Produces (`src/services/exportService.js`): exported helper `triggerBrowserFileDownload({ fileName, content, mimeType, dom }) -> { fileUri, fileName, shared: false, downloaded: true }` with `finally` cleanup for `anchor.remove()` and `urlApi.revokeObjectURL(blobUrl)`. Used automatically inside `writeAndOptionallyShare` when neither `fileSystem`/`sharing` override/dep is provided and browser DOM `document.createElement` + `Blob` + `URL.createObjectURL` are available.
- Consumes & wires (`src/screens/groups/GroupMembersScreen.js`): calls `shareInviteMessage({ code, message, Platform, Share, navigatorObj })` exported by `src/utils/platformHelpers.js` (defined in Task 2) -> `Promise<'shared' | 'copied' | 'code_visible'>`.

- [ ] **Step 1: Write failing tests in `test/test_sync_and_conflicts.js` and `test/test_screens_smoke.js`**

```js
// Add to test/test_sync_and_conflicts.js:
await runTest('exportService triggers browser Blob download and cleans up DOM/URL even when click throws', async () => {
  let clicked = 0;
  let removed = 0;
  let revokedUrl = null;
  let appendedNode = null;
  const fakeAnchor = {
    style: {},
    click: () => { clicked += 1; },
    remove: () => { removed += 1; },
  };
  const fakeDom = {
    documentObj: {
      body: {
        appendChild: (node) => { appendedNode = node; },
        removeChild: () => { removed += 1; },
      },
      createElement: () => fakeAnchor,
    },
    BlobCtor: function FakeBlob(parts, opts) { this.parts = parts; this.opts = opts; },
    urlApi: {
      createObjectURL: () => 'blob:letsplit-test-1',
      revokeObjectURL: (u) => { revokedUrl = u; },
    },
  };

  const webExport = createExportService({ webDom: fakeDom });
  const csvRes = await webExport.exportGroupCsv({
    group: { id: 'g1', name: 'Goa Trip', currency: 'INR' },
    members: [{ id: 'm1', displayName: 'Alice' }],
    expenses: [{ id: 'e1', description: 'Dinner', amountPaise: 10000, paidByMemberId: 'm1', expenseDate: '2026-12-03', splits: { m1: 10000 } }],
    reportType: 'expenses',
  });
  assert.strictEqual(clicked, 1);
  assert.strictEqual(removed >= 1, true);
  assert.strictEqual(revokedUrl, 'blob:letsplit-test-1');
  assert.ok(appendedNode && appendedNode.download && appendedNode.download.endsWith('.csv'));
  assert.strictEqual(csvRes.downloaded, true);

  // Revoke still runs if click throws
  revokedUrl = null;
  fakeAnchor.click = () => { throw new Error('blocked'); };
  await assert.rejects(
    () => createExportService({ webDom: fakeDom }).exportGroupJsonBackup({ group: { id: 'g1', name: 'Goa' } }),
    /blocked/
  );
  assert.strictEqual(revokedUrl, 'blob:letsplit-test-1');
});
```

```js
// Convert test/test_screens_smoke.js runner or await inside an async main() so async assertions are awaited:
await runAsyncTest('shareInviteMessage uses navigator.share, clipboard fallback on web, and Share.share on native', async () => {
  const { shareInviteMessage } = require('../src/utils/platformHelpers');

  let copiedText = '';
  const clipboardOutcome = await shareInviteMessage({
    code: 'ABCD1234',
    message: 'Join "Goa" using code: ABCD1234',
    Platform: { OS: 'web' },
    Share: { share: async () => { throw new Error('unsupported'); } },
    navigatorObj: {
      clipboard: { writeText: async (text) => { copiedText = text; } },
    },
  });
  assert.strictEqual(clipboardOutcome, 'copied');
  assert.strictEqual(copiedText, 'ABCD1234');

  let webSharedPayload = null;
  const webShareOutcome = await shareInviteMessage({
    code: 'ABCD1234',
    message: 'Join "Goa" using code: ABCD1234',
    Platform: { OS: 'web' },
    Share: {},
    navigatorObj: {
      share: async (payload) => { webSharedPayload = payload; },
    },
  });
  assert.strictEqual(webShareOutcome, 'shared');
  assert.strictEqual(webSharedPayload.text, 'Join "Goa" using code: ABCD1234');

  let nativeShared = false;
  const nativeOutcome = await shareInviteMessage({
    code: 'ABCD1234',
    message: 'Join "Goa" using code: ABCD1234',
    Platform: { OS: 'android' },
    Share: { share: async () => { nativeShared = true; } },
    navigatorObj: undefined,
  });
  assert.strictEqual(nativeOutcome, 'shared');
  assert.strictEqual(nativeShared, true);
});
```

- [ ] **Step 2: Run export and screen tests to verify failure**

Run: `node test/test_sync_and_conflicts.js; node test/test_screens_smoke.js`
Expected: FAIL (`Expo FileSystem ... unavailable` / `clipboardOutcome` assertion or missing behavior)

- [ ] **Step 3: Implement `triggerBrowserFileDownload` in `src/services/exportService.js`**

- In `createExportService(deps = {})`: resolve `webDom` when provided via `deps.webDom`, OR auto-detect in `writeAndOptionallyShare` ONLY when `!overrideFileSystem && !deps.fileSystem && !overrideSharing && !deps.sharing` and `typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL?.createObjectURL === 'function'`.
- Create `Blob([content], { type: mimeType || 'text/plain;charset=utf-8' })`, `objectUrl = urlApi.createObjectURL(blob)`, temporary hidden `<a href={objectUrl} download={fileName}>`, append to `documentObj.body`, `.click()`, and in `finally` remove node (`anchor.remove()` / `documentObj.body.removeChild(anchor)`) and `urlApi.revokeObjectURL(objectUrl)`.

- [ ] **Step 4: Wire `shareInviteMessage` in `src/utils/platformHelpers.js` and `src/screens/groups/GroupMembersScreen.js`**

- In `src/utils/platformHelpers.js`: ensure `shareInviteMessage({ code, message, Platform, Share, navigatorObj })` checks `Platform.OS === 'web'`: if `typeof navigatorObj?.share === 'function'`, await `navigatorObj.share({ title: 'LetSplit Invite Code', text: message })` -> return `'shared'`; on error/absence, try `navigatorObj?.clipboard?.writeText(code)` -> return `'copied'`; else return `'code_visible'`. On non-web, call `Share.share({ message })` -> `'shared'`.
- In `src/screens/groups/GroupMembersScreen.js`: import `Platform` from `react-native` and `shareInviteMessage` from `../../utils/platformHelpers`; in `handleShareInvite`, when outcome is `'copied'`, `setInfoMsg(\`Copied invite code ${generatedInvite.rawCode} to clipboard.\`)`.

- [ ] **Step 5: Run full unit test suite**

Run: `npm test`
Expected: `Test summary: 7/7 passed.`

- [ ] **Step 6: Commit Task 4**

```powershell
git add src/services/exportService.js src/utils/platformHelpers.js src/screens/groups/GroupMembersScreen.js test/test_sync_and_conflicts.js test/test_screens_smoke.js
git commit -m "feat(web): support browser Blob CSV/JSON downloads and web invite sharing/copy"
```

---

### Task 5: End-to-End Expo Web Bundle & Live Chrome/Edge Browser Verification

**Files:**
- Test only (read-only/verification run; no repo source edits unless fixing a discovered browser defect)

- [ ] **Step 1: Verify `npx expo config` and Metro Web production bundle build**

Run: `npx expo export --platform web --output-dir "C:\Users\Prabu.S\.gemini\antigravity\brain\0794892b-c262-4170-8696-3db2d0e9fbd6\scratch\web-export-verify"`
Expected: Exit code `0`, generates web JS bundle in scratch directory with zero `Unimplemented` SQLite errors and inlined Firebase config.

- [ ] **Step 2: Launch `npx expo start --web` locally and verify in Chrome/Edge via browser subagent**

Start Expo Web dev server (`npx expo start --web --port 8081`), open `http://localhost:8081` using `browser` subagent, confirm:
- LetSplit renders Sign In screen with dark-navy styling and ZERO `"Firebase not configured"` warning banner.
- Zero `"Failed to initialize local storage"` error.
- Zero fatal browser console/runtime exceptions (`pageerror`).
- Test creating/navigating Sign Up / Forgot Password screens cleanly, check viewport layout cleanly, then stop the local dev server daemon when finished (or keep running if requested by user).

- [ ] **Step 3: Run final full unit test suite after any last adjustment**

Run: `npm test`
Expected: `Test summary: 7/7 passed.`
