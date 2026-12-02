# LetSplit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build LetSplit, a zero-cost (`₹0`), private Android expense-sharing application for 2–10 registered users and guest participants using Firebase Spark (Auth + Cloud Firestore), Expo SQLite offline queuing, and a locally built release-signed `.apk`.

**Architecture:** Plain JavaScript Expo 51 (`react-native` `0.74.5`) application using React Navigation v6, Redux Toolkit, React Native Paper, and pure-JS Firebase modular SDK (`memoryLocalCache` + `AsyncStorage` auth persistence) paired with `expo-sqlite` (`~14.0.6`) as the local offline store and `updatedAt` delta-sync cache across all joined groups. Pure financial calculation modules (`src/calculations/`) stay free of React/Firebase dependencies so Node `assert` unit tests verify all monetary and sync invariants locally.

**Tech Stack:** Expo `^51.0.39`, React `18.2.0`, React Native `0.74.5`, JavaScript, React Navigation v6, Redux Toolkit `^2.12.0`, React Native Paper `^5.10.1`, `expo-sqlite` `~14.0.6`, `@react-native-async-storage/async-storage` `1.23.1`, `expo-file-system` `~17.0.1`, `expo-sharing` `~12.0.1`, pure-JS `firebase`, local Windows Gradle `8.8` / JDK 17 / Android SDK 34.

**Spec:** [2026-12-02-letsplit-design.md](file:///c:/Users/Prabu.S/Prabuchiyan/letsplit/docs/superpowers/specs/2026-12-02-letsplit-design.md)

---

## Global Constraints

- Do NOT modify or adopt code, branding, screens, or state from the sibling `spendorax` repository.
- Lock base package versions identically to `spendorax/package.json` (`expo ^51.0.39`, `react 18.2.0`, `react-native 0.74.5`, etc.); add ONLY the pure-JS `firebase` SDK (no native Android modules like `expo-network`, `@react-native-community/netinfo`, or `@react-native-firebase/*`).
- Zero paid services, credit cards, EAS mandatory builds, or backend services with 7-day inactivity pausing.
- App identity: `LetSplit` (`letsplit`), Android package `com.prabuchiyan.letsplit`, no `extra.eas` or `updates` config.
- Currency fixed to `INR (₹)`; store and calculate all money strictly as integer **paise** (never floating point).
- All group participants—registered or guest—are keyed by `memberId`; adding/removing members and managing invites are strictly restricted to group `ADMIN`s (non-admin `REGISTERED` members may self-leave at `₹0` balance).
- Archived groups are read-only while unsettled balances stay in Dashboard totals; financial fields and deletion are locked on records referencing `REMOVED` members.
- Offline creation allowed only for new expenses (`expo-sqlite` + UUID v4 idempotency); settlements, edits, deletes, and membership actions require online reachability.
- Local Windows APK build must use a real release keystore (`android/keystore.properties`, gitignored), never debug signing for release builds.

## Review Focus

- **Rupee string & invalid monetary inputs:** Inputs like `"100.10"`, `"1,250.5"`, `"0"`, `"-5"`, `"12.345"` (3 decimals), or `"abc"` must parse cleanly via integer string arithmetic (zero float drift like `19.99 * 100`) or throw explicit validation errors.
- **Deterministic equal-split rounding & custom split drift:** `₹100` (`10000` paise) among 3 members must always split `[3334, 3333, 3333]` in sorted `memberId` order on every device; custom splits off by even 1 paise must fail.
- **CSV formula injection & escaping:** Descriptions or notes starting with `=`, `+`, `-`, `@`, or containing commas, quotes, or newlines must neutralize formula prefixes and stay RFC-4180 valid.
- **Offline duplicate retries & archived/removed sync failures:** Re-running sync after partial network failure must never duplicate cloud expenses (`!existingDoc.exists()`); syncing an offline expense into an `ARCHIVED` group or after removal must mark the queue item `FAILED` cleanly without data loss.
- **Optimistic edit conflicts & removed-member financial lock:** Editing/deleting with an outdated `expectedVersion` must raise a `ConflictError`; changing `amountPaise`, `paidByMemberId`, `splits`, `participantMemberIds`, or `deletedAt` when any referenced member is in `removedMemberIds` must fail while metadata-only edits (`description`, `category`, `notes`) succeed.

---

### Task 1: Project Scaffold, Locked Packages, Metro/Expo Config & Test Runner

**Files:**
- Create: `package.json`, `app.json`, `babel.config.js`, `metro.config.js`, `.gitignore`, `.env.example`, `src/theme/tokens.js`, `test/run_all.js`, `assets/icon.png`, `assets/splash.png`

**Interfaces:**
- Produces:
  - `src/theme/tokens.js`: exports `DARK_THEME` (`bg`, `cardBg`, `border`, `primary`, `success`, `danger`, `warning`, `textPrimary`, `textSecondary`, `textMuted`), `SPACING`, `TYPOGRAPHY`
  - `test/run_all.js`: sequential Node test runner executing all `test/test_*.js` files and exiting non-zero on failure

- [ ] **Step 1: Create `package.json` with SpendoraX's locked dependency versions + pure-JS `firebase`**
  Include `"main": "node_modules/expo/AppEntry.js"`, `"scripts": { "start", "android", "test": "node test/run_all.js" }`, exact pinned versions from `spendorax/package.json` for `expo`, `react`, `react-dom`, `react-native`, `@expo-google-fonts/inter`, `@expo-google-fonts/plus-jakarta-sans`, `@expo/metro-runtime`, `@react-native-async-storage/async-storage`, `@react-navigation/drawer`, `@react-navigation/native`, `@react-navigation/native-stack`, `@reduxjs/toolkit`, `expo-file-system`, `expo-secure-store`, `expo-sharing`, `expo-splash-screen`, `expo-sqlite`, `expo-status-bar`, `react-native-gesture-handler`, `react-native-paper`, `react-native-reanimated`, `react-native-safe-area-context`, `react-native-screens`, `react-native-svg`, `react-redux`, `redux`, `babel-preset-expo`, plus `"firebase": "^10.14.1"`.
- [ ] **Step 2: Create `app.json`, `babel.config.js`, `metro.config.js`, `.gitignore`, `.env.example`, and placeholder icon/splash assets**
  Configure `app.json` with `"name": "LetSplit"`, `"slug": "letsplit"`, `"android": { "package": "com.prabuchiyan.letsplit", "versionCode": 1 }`, `expo-splash-screen` and `expo-secure-store` plugins, and zero `eas`/`updates` blocks. Configure `metro.config.js` adding `'cjs'` to `resolver.sourceExts` and setting `resolver.unstable_enablePackageExports = false`. Exclude `node_modules/`, `.expo/`, `.env`, `*.jks`, `*.keystore`, `android/keystore.properties`, `android/local.properties`, `android/app/build/`, `android/.gradle/` in `.gitignore`.
- [ ] **Step 3: Create `src/theme/tokens.js` and `test/run_all.js`**
  Define dark navy theme colors (`bg: '#0B0F17'`, `cardBg: '#182234'`, `cardBgSecondary: '#1E293B'`, `border: '#334155'`, `primary: '#4B7CF3'`, `success: '#10B981'`, `danger: '#EF4444'`, `warning: '#F59E0B'`, `textPrimary: '#F8FAFC'`, `textSecondary: '#94A3B8'`, `textMuted: '#64748B'`).
- [ ] **Step 4: Install packages and verify config**
  Run: `npm install` (use `npm config set strict-ssl false` only if corporate SSL blocks registry) and `npx expo config --type public`
  Expected: `node_modules` installs without upgrading `expo` (`51.x`) or `react-native` (`0.74.5`); `npx expo config` outputs `com.prabuchiyan.letsplit`.
- [ ] **Step 5: Commit scaffold**
  Run: `git add package.json package-lock.json app.json babel.config.js metro.config.js .gitignore .env.example assets src/theme/tokens.js test/run_all.js; git commit -m "chore: scaffold LetSplit with locked Expo 51 packages"`

---

### Task 2: Pure-JS Financial Calculation Modules (`money`, `splitCalculator`, `balanceEngine`, `debtSimplifier`)

**Files:**
- Create: `src/calculations/money.js`, `src/calculations/splitCalculator.js`, `src/calculations/balanceEngine.js`, `src/calculations/debtSimplifier.js`
- Test: `test/test_calculations.js`

**Interfaces:**
- Produces:
  - `parseRupeesToPaise(input: string | number) -> number` (throws `Error` on non-numeric, `<= 0`, `> 2` decimal places)
  - `formatPaiseToInr(paise: number, options?: { showSymbol?: boolean, showSign?: boolean }) -> string` (e.g., `125050 -> "₹1,250.50"`)
  - `calculateEqualSplits(totalPaise: number, participantMemberIds: string[]) -> Record<string, number>`
  - `validateCustomSplits(totalPaise: number, splitsMap: Record<string, number>) -> Record<string, number>`
  - `calculateGroupBalances({ members, expenses, settlements }) -> { memberBalances: Record<string, number>, totalExpensesPaise: number, summaryByMember: Array<{ memberId, displayName, type, status, paidPaise, sharePaise, sentPaise, receivedPaise, netBalancePaise }> }`
  - `simplifyDebts(memberBalances: Record<string, number>) -> Array<{ fromMemberId: string, toMemberId: string, amountPaise: number }>`

- [ ] **Step 1: Write failing unit tests in `test/test_calculations.js`**
  Cover:
  - Review Focus #1: `parseRupeesToPaise('19.99') === 1999`, `'1,250.5' === 125050`, `'100' === 10000`; throws on `'0'`, `'-5'`, `'12.345'`, `'abc'`.
  - Spec Tests 1–3 & Review Focus #2: `calculateEqualSplits(120000, ['m1','m2','m3'])` equals `40000` each; `calculateEqualSplits(10000, ['m3','m1','m2'])` assigns `m1: 3334, m2: 3333, m3: 3333` (sorted `memberId` deterministic order); `validateCustomSplits(120000, { m1: 50000, m2: 40000, m3: 30000 })` passes and `{ m1: 50000, m2: 40000, m3: 29999 }` throws.
  - Spec Tests 4–5 & Guest balances: multi-payer (`A` paid `200000`, `B` paid `100000`, `C` paid `0`, equal split `100000` -> `A: +100000, B: 0, C: -100000`), settlement `C -> A 50000` -> `A: +50000, B: 0, C: -50000`, soft-deleted (`deletedAt != null`) ignored, guest `memberId` treated identically, zero-sum invariant holds.
  - Debt simplification: `{ A: 100000, B: -60000, C: -40000 }` produces `[{ fromMemberId: 'B', toMemberId: 'A', amountPaise: 60000 }, { fromMemberId: 'C', toMemberId: 'A', amountPaise: 40000 }]`, and sum of suggestions equals sum of positive balances.
- [ ] **Step 2: Run test to verify it fails**
  Run: `node test/test_calculations.js`
  Expected: FAIL (`Cannot find module '../src/calculations/money'`).
- [ ] **Step 3: Implement `money.js`, `splitCalculator.js`, `balanceEngine.js`, and `debtSimplifier.js`**
  Parse strings cleanly via regex/string splitting (strip commas/spaces, split at `.`, right-pad 1 decimal digit to 2, reject `>2` fractional digits, convert integer digits strictly without `parseFloat * 100`). Format Indian numbering (`en-IN` grouping or deterministic Indian comma grouping). Sort `participantMemberIds` lexicographically before assigning `remainder` extra paise.
- [ ] **Step 4: Run tests to verify pass**
  Run: `node test/test_calculations.js`
  Expected: All assertions PASS, exit code 0.
- [ ] **Step 5: Commit financial calculation modules**
  Run: `git add src/calculations test/test_calculations.js; git commit -m "feat: add integer-paise financial calculations and unit tests"`

---

### Task 3: Pure-JS Security, Invite Code, Date & CSV Utilities

**Files:**
- Create: `src/utils/cryptoUtils.js`, `src/utils/csvExport.js`, `src/utils/dateUtils.js`
- Test: `test/test_utils.js`

**Interfaces:**
- Produces:
  - `generateUuidV4() -> string` (pure-JS RFC-4122 v4 UUID using `globalThis.crypto?.getRandomValues` when available with deterministic fallback PRNG only in non-RN test environments, zero native module dependency)
  - `generateInviteCode(length?: number) -> string` (uppercase unambiguous charset `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, default 8 chars)
  - `sha256Hex(input: string) -> string` (pure-JS synchronous SHA-256 returning 64-char lowercase hex)
  - `escapeCsvCell(value: unknown) -> string` (neutralizes leading `=`, `+`, `-`, `@`, `\t`, `\r` with `'`, wraps in quotes if `,`, `"`, `\n`, `\r` present)
  - `buildGroupCsvExports({ group, membersById, expenses, settlements, summaryByMember }) -> { expensesCsv, sharesCsv, settlementsCsv, balancesCsv }`
  - `formatIsoDate(date?: Date) -> string` (`YYYY-MM-DD`)

- [ ] **Step 1: Write failing tests in `test/test_utils.js`**
  Assert UUID v4 format (`/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/`), known SHA-256 test vector (`sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'`), Review Focus #3 (`escapeCsvCell('=SUM(A1)')`, quotes/commas/newlines), and INR formatting inside `buildGroupCsvExports`.
- [ ] **Step 2: Run test to verify failure**
  Run: `node test/test_utils.js`
  Expected: FAIL.
- [ ] **Step 3: Implement `cryptoUtils.js`, `csvExport.js`, and `dateUtils.js`**
- [ ] **Step 4: Run test to verify pass**
  Run: `node test/test_utils.js`
  Expected: PASS.
- [ ] **Step 5: Commit utilities**
  Run: `git add src/utils test/test_utils.js; git commit -m "feat: add pure-JS SHA-256, UUID, date, and CSV utilities"`

---

### Task 4: Local SQLite Schema, Cache Repository & Offline Queue Repository

**Files:**
- Create: `src/database/sqliteClient.js`, `src/database/init.js`, `src/database/cacheRepository.js`, `src/database/queueRepository.js`
- Test: `test/test_database.js`

**Interfaces:**
- Consumes: `src/calculations/money.js` (integer paise fields)
- Produces:
  - `initDatabase(dbClient?) -> void` (creates `groups`, `group_members`, `expenses`, `settlements`, `sync_queue`, `sync_meta` tables + indexes)
  - `clearAllLocalData(dbClient?) -> void`
  - `cacheRepository(dbClient)`: `upsertGroups`, `upsertMembers`, `upsertExpenses`, `upsertSettlements`, `getGroups`, `getGroupMembers`, `getExpensesPage(groupId, { limit, offset, category })`, `getAllActiveExpenses(groupId)`, `getAllActiveSettlements(groupId)`, `getSyncMeta(groupId)`, `setSyncMeta(groupId, { lastExpensesSyncAt, lastSettlementsSyncAt })`
  - `queueRepository(dbClient)`: `enqueuePendingExpense(expensePayload)`, `getPendingQueueItems()`, `hasUnsyncedItems() -> { pendingCount, failedCount }`, `markQueueItemStatus(id, status, lastError?)`, `markExpenseSynced(expenseId)`

- [ ] **Step 1: Write failing tests in `test/test_database.js`**
  Use an in-memory SQLite-like test double implementing `execSync`, `runSync`, `getAllSync`, `withTransactionSync` (matching `expo-sqlite 14.0.6` API) to test: table initialization, `upsertExpenses` storing `splits_json` and `sync_status = 'PENDING'`, `enqueuePendingExpense` idempotency (re-enqueuing same `expenseId` does not create duplicate queue rows), `getExpensesPage` pagination (`limit: 2, offset: 2`), `hasUnsyncedItems()` returning exact counts, `markQueueItemStatus(..., 'FAILED', ...)` and `markExpenseSynced`, and `clearAllLocalData()` clearing all tables.
- [ ] **Step 2: Run test to verify failure**
  Run: `node test/test_database.js`
  Expected: FAIL.
- [ ] **Step 3: Implement `sqliteClient.js`, `init.js`, `cacheRepository.js`, `queueRepository.js`**
  `sqliteClient.js` wraps `SQLite.openDatabaseSync('letsplit.db')` cleanly and supports injecting a mock client in unit tests.
- [ ] **Step 4: Run test to verify pass**
  Run: `node test/test_database.js`
  Expected: PASS.
- [ ] **Step 5: Commit SQLite layer**
  Run: `git add src/database test/test_database.js; git commit -m "feat: add expo-sqlite cache and idempotent offline queue repositories"`

---

### Task 5: Firebase Setup, Auth Service, Network Context & Redux Store

**Files:**
- Create: `src/services/firebase.js`, `src/services/authService.js`, `src/context/ThemeContext.js`, `src/context/NetworkContext.js`, `src/redux/store.js`, `src/redux/slices/authSlice.js`, `src/redux/slices/groupsSlice.js`, `src/redux/slices/ledgerSlice.js`, `src/redux/slices/syncSlice.js`
- Test: `test/test_auth_and_network.js`

**Interfaces:**
- Consumes: `src/database/init.js`, `src/database/queueRepository.js`, `src/theme/tokens.js`
- Produces:
  - `src/services/firebase.js`: `app`, `auth`, `db`, `isFirebaseConfigured()`
  - `src/services/authService.js`: `registerUser({ email, password, displayName })`, `loginUser({ email, password })`, `sendPasswordReset(email)`, `updateUserDisplayName(uid, newName)`, `checkLogoutSafety(queueRepo)`, `logoutUser({ forceDiscard, queueRepo, dbClient })`
  - `src/context/NetworkContext.js`: `useNetwork() -> { isOnline, lastCheckedAt, checkReachability() }` (pure JS: `AppState` listener + lightweight `fetch` probe + error hook `reportNetworkFailure()`)
  - Redux slices & store: `store`, actions for auth, groups, members, expenses, settlements, and sync status

- [ ] **Step 1: Write failing tests in `test/test_auth_and_network.js`**
  Verify: `checkLogoutSafety` blocks logout (`{ canLogoutDirectly: false, pendingCount: 1, failedCount: 0 }`) when queue has `PENDING` item; `logoutUser({ forceDiscard: false })` throws `UnsyncedDataError`; `logoutUser({ forceDiscard: true })` wipes local SQLite and calls `signOut`; `NetworkContext` probe transitions `isOnline` cleanly on probe success/failure without native modules.
- [ ] **Step 2: Run test to verify failure**
  Run: `node test/test_auth_and_network.js`
  Expected: FAIL.
- [ ] **Step 3: Implement Firebase client, `authService.js`, `ThemeContext.js`, `NetworkContext.js`, and Redux store/slices**
  In `firebase.js`, guard `getApps().length === 0` before `initializeApp`, use `initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) })`, and `initializeFirestore(app, { localCache: memoryLocalCache() })`. Export injectable service factories so unit tests mock Firebase cleanly without RN Metro runtime.
- [ ] **Step 4: Run test to verify pass**
  Run: `node test/test_auth_and_network.js`
  Expected: PASS.
- [ ] **Step 5: Commit Firebase, Auth, Network & Redux setup**
  Run: `git add src/services/firebase.js src/services/authService.js src/context src/redux test/test_auth_and_network.js; git commit -m "feat: add Firebase Spark auth, pure-JS network context, and Redux store"`

---

### Task 6: Firestore Security Rules, Indexes, Group, Guest & Invite Services

**Files:**
- Create: `firestore.rules`, `firestore.indexes.json`, `src/services/groupService.js`, `src/services/inviteService.js`
- Test: `test/test_groups_invites.js`

**Interfaces:**
- Consumes: `src/utils/cryptoUtils.js` (`generateUuidV4`, `generateInviteCode`, `sha256Hex`), `src/calculations/balanceEngine.js`
- Produces:
  - `createGroup({ name, description, creatorUid, creatorDisplayName }) -> { group, adminMember }` (atomic batch creating `groups/{groupId}` + `members/{uid}`)
  - `addGuestMember({ groupId, displayName, adminUid }) -> member`
  - `createGroupInvite({ groupId, groupName, adminUid, label, claimMemberId, maxUses, expiresInDays }) -> { rawCode, codeHash }` (writes both `invites/{codeHash}` and `groups/{groupId}/invites/{codeHash}`)
  - `listGroupInvites(groupId)` & `revokeGroupInvite({ groupId, codeHash })`
  - `redeemInviteCode({ rawCode, userUid, userDisplayName }) -> { groupId, memberId, claimedGuest }` (atomic batch updating `invites/{codeHash}`, `groups/{groupId}/invites/{codeHash}`, `groups/{groupId}`, and `groups/{groupId}/members/{memberId}`)
  - `removeMember({ groupId, targetMemberId, memberNetBalancePaise })` (`₹0` guard, updates `status: 'REMOVED'`, updates `memberUserIds` and `removedMemberIds`)
  - `leaveGroupVoluntarily({ groupId, memberId, uid, memberNetBalancePaise })` (`₹0` guard, non-admin only)
  - `promoteMemberToAdmin({ groupId, targetMemberId })`, `setGroupArchiveStatus({ groupId, status })`, `deleteGroupAsSoleAdmin({ groupId, allMembersZeroBalance })`

- [ ] **Step 1: Write failing tests in `test/test_groups_invites.js`**
  Test with a batch/Firestore mock:
  - `createGroupInvite` never writes `rawCode` anywhere—only `sha256Hex(normalizedRawCode)`, and sets `maxUses = 1` whenever `claimMemberId` is provided.
  - `redeemInviteCode` rejects expired, revoked, maxed-out, or already-a-member attempts; guest-claim invite converts `GUEST` member to `REGISTERED` while preserving `memberId`.
  - `removeMember` & `leaveGroupVoluntarily` throw when `memberNetBalancePaise !== 0` (`"Member must settle ₹0 balance before leaving/removal"`).
  - `deleteGroupAsSoleAdmin` rejects when any member has non-zero balance or other active registered users exist.
- [ ] **Step 2: Run test to verify failure**
  Run: `node test/test_groups_invites.js`
  Expected: FAIL.
- [ ] **Step 3: Write `firestore.rules`, `firestore.indexes.json`, `groupService.js`, and `inviteService.js`**
  Enforce in `firestore.rules`: auth required everywhere, owner-only `users/{uid}`, `isGroupMember`, `isGroupAdmin`, `isGroupActive`, `invites/{codeHash}` `allow list: if false` + `getAfter` batch verification, `groups/{groupId}/invites/{codeHash}` admin list/revoke, voluntary non-admin leave, creator-or-admin updates with `version == resource.data.version + 1`, and `removedMemberIds` lock via `hasAny` / `in` so financial fields & `deletedAt` cannot change on historical records referencing removed members.
- [ ] **Step 4: Run test to verify pass**
  Run: `node test/test_groups_invites.js`
  Expected: PASS.
- [ ] **Step 5: Commit rules and group/invite services**
  Run: `git add firestore.rules firestore.indexes.json src/services/groupService.js src/services/inviteService.js test/test_groups_invites.js; git commit -m "feat: add Firestore security rules and group/guest/invite services"`

---

### Task 7: Expense, Settlement, Delta Sync & Export Services

**Files:**
- Create: `src/services/expenseService.js`, `src/services/settlementService.js`, `src/services/syncService.js`, `src/services/exportService.js`
- Test: `test/test_sync_and_conflicts.js`

**Interfaces:**
- Consumes: `src/calculations/*`, `src/database/cacheRepository.js`, `src/database/queueRepository.js`, `src/utils/csvExport.js`
- Produces:
  - `createExpense({ groupId, payload, currentUid, isOnline }) -> { expense, syncStatus }` (validates splits sum == `amountPaise`; if online writes via Firestore `runTransaction` checking `!exists`; if offline writes SQLite `PENDING` + `sync_queue`)
  - `updateExpense({ groupId, expenseId, updates, expectedVersion, currentUid, isAdmin, groupRemovedMemberIds })` (enforces `removedMemberIds` financial lock, bumps `version`, throws `ConflictError` if cloud `version !== expectedVersion`)
  - `softDeleteExpense({ groupId, expenseId, expectedVersion, currentUid, isAdmin, groupRemovedMemberIds })`
  - `recordSettlement`, `softDeleteSettlement` (online-only; validates `fromMemberId !== toMemberId` & `amountPaise > 0`)
  - `flushOfflineQueue({ dbClient, firestoreClient })` (Review Focus #4: idempotent `!existingDoc.exists()` check, marks `FAILED` cleanly if group became `ARCHIVED` or user removed)
  - `startGroupDeltaSync({ uid, dbClient, dispatch })` (`onSnapshot` on joined `groups` + `updatedAt` delta sync per group into SQLite & Redux)
  - `exportGroupCsv({ group, membersById, expenses, settlements, summaryByMember, reportType })` and `exportGroupJsonBackup(...)`

- [ ] **Step 1: Write failing tests in `test/test_sync_and_conflicts.js`**
  Cover Spec Tests 8 & 9 + Review Focus #4 & #5:
  - Offline expense creation saves `PENDING` + `sync_queue` with client UUID; calling `flushOfflineQueue` twice or when `existingDoc.exists()` is already `true` marks `SYNCED` without creating duplicate cloud records.
  - `flushOfflineQueue` against an `ARCHIVED` group or `permission-denied` marks item `FAILED` with error text and preserves local record.
  - `updateExpense` with stale `expectedVersion` throws `ConflictError`.
  - `updateExpense` & `softDeleteExpense` referencing a `memberId` in `removedMemberIds`: throws `LockedRecordError` when changing `amountPaise`, `paidByMemberId`, `splits`, `participantMemberIds`, or `deletedAt`, while metadata-only edits (`description`, `category`, `notes`) succeed.
- [ ] **Step 2: Run test to verify failure**
  Run: `node test/test_sync_and_conflicts.js`
  Expected: FAIL.
- [ ] **Step 3: Implement `expenseService.js`, `settlementService.js`, `syncService.js`, and `exportService.js`**
- [ ] **Step 4: Run test to verify pass**
  Run: `node test/test_sync_and_conflicts.js`
  Expected: PASS.
- [ ] **Step 5: Commit expense, settlement, sync & export services**
  Run: `git add src/services/expenseService.js src/services/settlementService.js src/services/syncService.js src/services/exportService.js test/test_sync_and_conflicts.js; git commit -m "feat: add expense/settlement services, delta sync, conflict guards, and CSV export"`

---

### Task 8: Reusable Components, Navigation & Auth Entry Shell (`App.js`)

**Files:**
- Create: `src/components/ScreenShell.js`, `src/components/OfflineSyncBanner.js`, `src/components/BalanceText.js`, `src/components/EmptyState.js`, `src/components/ConfirmModal.js`, `src/components/SplitEditor.js`, `src/navigation/AuthNavigator.js`, `src/navigation/MainTabs.js`, `src/navigation/RootNavigator.js`, `src/screens/auth/LoginScreen.js`, `src/screens/auth/RegisterScreen.js`, `src/screens/auth/ForgotPasswordScreen.js`, `App.js`

**Interfaces:**
- Consumes: `src/context/*`, `src/redux/*`, `src/services/authService.js`, `src/calculations/*`
- Produces: Complete auth flow + root navigation shell + dark-navy UI primitives + hardware back handler + offline/pending sync banner with `"Sync Now"` button

- [ ] **Step 1: Build reusable UI components (`ScreenShell`, `OfflineSyncBanner`, `BalanceText`, `EmptyState`, `ConfirmModal`, `SplitEditor`)**
  Support compact cards, small Android screens (`ScrollView` + `KeyboardAvoidingView` + `SafeAreaView`), loading/error/empty states, and green/red/amber INR formatting.
- [ ] **Step 2: Build `AuthNavigator`, `MainTabs` (pure-JS bottom tab container inside `native-stack`, no extra bottom-tabs package), `RootNavigator`, and Auth screens (`Login`, `Register`, `ForgotPassword`)**
- [ ] **Step 3: Implement `App.js` bootstrapping fonts, Paper `MD3DarkTheme`, Redux `Provider`, SQLite `initDatabase()`, `ThemeContext`, `NetworkContext`, and auth listener**
- [ ] **Step 4: Verify JS bundle compiles with Metro**
  Run: `npx expo export --platform android --output-dir .tmp-bundle-check; Remove-Item -Recurse -Force .tmp-bundle-check`
  Expected: Bundle compiles cleanly with zero missing import errors (`node test/run_all.js` also stays green).
- [ ] **Step 5: Commit navigation, components & auth screens**
  Run: `git add App.js src/components src/navigation src/screens/auth; git commit -m "feat: add navigation shell, dark-navy components, and Firebase auth screens"`

---

### Task 9: Dashboard, Groups, Members/Invites, Expenses, Balances, Settlements & Profile Screens

**Files:**
- Create: `src/screens/main/DashboardScreen.js`, `src/screens/main/GroupsScreen.js`, `src/screens/main/ActivityScreen.js`, `src/screens/main/ProfileScreen.js`, `src/screens/groups/CreateGroupScreen.js`, `src/screens/groups/JoinGroupScreen.js`, `src/screens/groups/GroupDetailScreen.js`, `src/screens/groups/GroupMembersScreen.js`, `src/screens/groups/GroupSettingsScreen.js`, `src/screens/balances/GroupBalancesScreen.js`, `src/screens/expenses/AddEditExpenseScreen.js`, `src/screens/expenses/ExpenseDetailScreen.js`, `src/screens/settlements/RecordSettlementScreen.js`, `src/screens/profile/CsvExportScreen.js`
- Modify: `src/navigation/MainTabs.js`, `src/navigation/RootNavigator.js`

**Interfaces:**
- Consumes: Services from Tasks 5–7, calculations from Task 2, UI primitives from Task 8
- Produces: Complete interactive UI for all LetSplit workflows (Dashboard summary + quick add, Create/Join group, Admin guest/invite/member management + guest claiming + voluntary leave + archive/delete, Add/Edit/Delete expense with equal/custom/excluded participants & removed-member financial lock UI, Balances + Debt Simplification + Record Settlement, CSV/JSON Export, Profile + Logout unsynced guard)

- [ ] **Step 1: Implement `DashboardScreen`, `GroupsScreen`, `ActivityScreen`, and `ProfileScreen`**
  Ensure Dashboard counts active groups separately while including unsettled balances from archived groups and `PENDING` local expenses (`"Pending sync"` badge). Profile shows fixed `INR (₹)` and guards Logout against unsynced queue rows.
- [ ] **Step 2: Implement Group screens (`CreateGroup`, `JoinGroup`, `GroupDetail`, `GroupMembers`, `GroupSettings`)**
  Restrict Add Guest, Create/Revoke Invites (including guest-claim invites), Remove Member (`₹0` guard), Promote Admin, Archive/Unarchive, and Sole-Admin Delete to `ADMIN` role; provide Voluntary Leave (`₹0` guard) for non-admin `REGISTERED` members; disable group mutations offline.
- [ ] **Step 3: Implement Expense, Balance, Settlement & Export screens (`AddEditExpense`, `ExpenseDetail`, `GroupBalances`, `RecordSettlement`, `CsvExport`)**
  Support paid-by-other-member (including guests), equal/custom/excluded splitting, category filter, SQLite pagination ("Load more"), conflict alert on stale `version`, financial-lock banner for expenses referencing `REMOVED` members, and one-tap prefill from Suggested Settlements into `RecordSettlement` (online-only).
- [ ] **Step 4: Wire all screens in `MainTabs.js` & `RootNavigator.js` and verify Metro export**
  Run: `npx expo export --platform android --output-dir .tmp-bundle-check; Remove-Item -Recurse -Force .tmp-bundle-check; npm test`
  Expected: Bundle exports cleanly and all unit tests pass.
- [ ] **Step 5: Commit feature screens**
  Run: `git add src/screens src/navigation; git commit -m "feat: implement LetSplit group, guest, expense, balance, settlement, and export screens"`

---

### Task 10: Local Android Prebuild, Release Signing Setup, Gradle Build Verification & Documentation Sync

**Files:**
- Modify: `README.md`
- Create/Modify (via `expo prebuild --platform android` + signing setup): `android/gradle.properties`, `android/app/build.gradle`, `android/keystore.properties.example`, `docs/BUILD_AND_BACKUP.md`

**Interfaces:**
- Produces: Locally buildable Android project (`com.prabuchiyan.letsplit`), release signing config reading `android/keystore.properties`, updated `README.md`, and backup/Firebase Console deployment guide

- [ ] **Step 1: Run `npx expo prebuild --platform android` and configure local Gradle/signing properties**
  Preserve SpendoraX's verified Windows build settings in `android/gradle.properties` (`org.gradle.java.home=C:/Users/Prabu.S/tools/jdk-17.0.19+10`, `newArchEnabled=false`, `hermesEnabled=true`, Windows SSL `trustStore` properties). Update `android/app/build.gradle` with `signingConfigs.release` reading `keystore.properties` (never falling back to debug signing for release!). Create `android/keystore.properties.example`.
- [ ] **Step 2: Update `README.md` and create `docs/BUILD_AND_BACKUP.md`**
  Sync `README.md` to match the approved `LetSplit` + Firebase Spark + Expo 51 JS architecture, documenting Firestore Rules deployment, Spark free limits (no inactivity pause), `keytool` release keystore generation/backup, local `gradlew.bat assembleRelease` commands, and manual multi-device test checklist (Spec Tests 6 & 7).
- [ ] **Step 3: Verify full test suite and local Android APK build**
  Run: `npm test` and `cd android; .\gradlew.bat assembleDebug` (plus `.\gradlew.bat assembleRelease` once `android/keystore.properties` and `.env` are populated by the user).
  Expected: All unit tests pass; Gradle produces valid `app-debug.apk` (and `app-release.apk` once release keystore exists).
- [ ] **Step 4: Commit Android build config & updated documentation**
  Run: `git add README.md docs/BUILD_AND_BACKUP.md android; git commit -m "build: configure local Android release signing and sync README"`
