# LetSplit – Architecture & Design Specification

**Date:** December 2, 2026  
**Project Name:** LetSplit (`letsplit`)  
**Android Package:** `com.prabuchiyan.letsplit`  
**Target Users:** 2–10 private users (plus unregistered guest participants by name)  
**Budget:** ₹0 lifetime — no paid APIs, no credit card, no subscriptions, no services that pause for inactivity  

---

## 1. Intent & Why

Build a lightweight, private, zero-cost Android expense-sharing application (**LetSplit**) for small groups (family, friends, trips). Users record shared expenses in Indian Rupees (`₹` / integer paise), split equally or custom-wise across both registered app users and unregistered guest participants, track live balances and simplified repayment suggestions, record settlements, and queue new expenses offline.

**Relationship to SpendoraX:**  
LetSplit is a **completely independent, brand-new application** inside `letsplit/`. No SpendoraX screens, features, state slices, branding, or business logic are adopted, and the SpendoraX repository must never be modified. However, LetSplit intentionally locks onto **SpendoraX's exact Expo 51 / React Native `0.74.5` base package versions and local Windows Gradle/JDK/Android SDK build pipeline** so APKs compile reliably on the user's machine without upgrading native dependencies.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Private expense groups accessible only via admin-managed invitation codes.
- Support both **registered app accounts** and **guest participants added by name** (admin-managed), with seamless guest claiming when an invited person later registers.
- Equal and custom splits with deterministic integer-paise math and zero floating-point drift.
- Real-time multi-device sync and offline viewing/expense creation via local `expo-sqlite`.
- Server-enforced data isolation and permission checks via Firebase Security Rules.
- Standalone, release-signed Android `.apk` built locally on Windows via Gradle.
- CSV export for expenses, splits, settlements, and balances.

### Non-Goals
- Google Play Store distribution or EAS paid cloud builds.
- Multi-currency conversion or foreign exchange (fixed to `INR`).
- Payment gateway / UPI transaction execution (settlements are ledger entries only).
- Receipt photo/file uploads or OCR (avoids storage & egress consumption).
- Automated recurring expenses or SMS/push-notification paid gateways.

### Anti-Goals
- Any backend that pauses on inactivity (e.g., Supabase Free / Appwrite Cloud Free 7-day pause) or requires a credit card (e.g., Firebase Blaze / Cloud Functions).
- Upgrading SpendoraX's pinned Expo 51 / React Native 0.74.5 native packages or adding new native Android modules.
- Signing release APKs with `debug.keystore`.
- Silently overwriting another member's expense edits or creating duplicate offline submissions.

---

## 3. Approaches Considered

| Approach | Lifetime ₹0 & No Pause | Matches Locked Expo 51 Setup | Trade-offs |
|---|---|---|---|
| **1. Firebase Spark (Auth + Cloud Firestore) + `expo-sqlite` *(Chosen)*** | Yes — no credit card, never pauses/deletes on inactivity; 50K Auth MAUs, 1 GiB storage, 50K reads / 20K writes / 20K deletes per day | Yes — pure-JS `firebase` package + `AsyncStorage` (already installed) + 2-line `metro.config.js`; zero native Android changes | No Cloud Functions on Spark; solved via inline splits on expense docs and Firestore Security Rules with `getAfter` batch validation |
| **2. Convex Free** | Yes — no credit card, never pauses; 1M calls/mo, 0.5 GB DB | Friction — expects `react-native-get-random-values` native polyfill | Proprietary backend model; password-reset emails require an external email provider |
| **3. Supabase Free (+ keepalive) / Appwrite Cloud Free** | No — both pause free projects after 7 consecutive days of inactivity | Pure JS (`@supabase/supabase-js` + URL polyfill) | Requires fragile cron keepalive workarounds (which also stop after 60 days without GitHub commits) |

**Decision:** Approach 1 (**Firebase Spark + `expo-sqlite`**) gives true zero-maintenance lifetime free operation, built-in password reset, real-time `onSnapshot` listeners, and zero native Android package changes.

---

## 4. Locked Environment, Packages & Local APK Build Config

### Base Package Setup (Locked to SpendoraX Versions)
LetSplit uses JavaScript (no TypeScript) and React Navigation v6 (not Expo Router), matching SpendoraX's pinned versions without upgrading them:
- `expo`: `^51.0.39`
- `react`: `18.2.0`, `react-dom`: `18.2.0`, `react-native`: `0.74.5`
- Navigation: `@react-navigation/native` (`6.1.6`), `@react-navigation/native-stack` (`6.9.12`), `@react-navigation/drawer` (`^6.7.2`)
- State & UI: `@reduxjs/toolkit` (`^2.12.0`), `react-redux` (`^9.3.0`), `redux` (`^5.0.1`), `react-native-paper` (`^5.10.1`), `@expo/vector-icons`, `@expo-google-fonts/inter` (`^0.4.2`), `@expo-google-fonts/plus-jakarta-sans` (`^0.4.2`)
- Storage & Export: `expo-sqlite` (`~14.0.6`), `@react-native-async-storage/async-storage` (`1.23.1`), `expo-secure-store` (`~13.0.2`), `expo-file-system` (`~17.0.1`), `expo-sharing` (`~12.0.1`)
- Core Expo/RN dependencies: `expo-splash-screen` (`~0.27.7`), `expo-status-bar` (`~1.12.1`), `react-native-gesture-handler` (`~2.16.1`), `react-native-reanimated` (`~3.10.1`), `react-native-safe-area-context` (`4.10.5`), `react-native-screens` (`3.31.1`), `react-native-svg` (`^15.2.0`), `babel-preset-expo` (`~11.0.0`)
- **Only new runtime dependency:** `firebase` (pure-JS modular SDK, e.g. `^10.14.1` or `^11.x` verified with Expo 51 / Hermes, pinned without native Google Services plugins or `@react-native-firebase/*`).

*(Our Call: Omit SpendoraX packages LetSplit does not use—such as `expo-notifications`, `expo-background-fetch`, `expo-task-manager`, `expo-local-authentication`, `expo-document-picker`, `expo-updates`, `react-native-chart-kit`, `react-native-date-picker`, `react-native-wheel-color-picker`, `@react-native-community/datetimepicker`—unless needed, so APK size stays small and unused native permissions are avoided; if the user prefers cloning the full `package.json` verbatim, adding `firebase` on top also builds identically.)*

### Metro, Babel & Expo Config
- `metro.config.js`: extends `getDefaultConfig(__dirname)`, adds `'cjs'` to `resolver.sourceExts`, and sets `resolver.unstable_enablePackageExports = false` so `firebase/auth` initializes without `"Component auth has not been registered yet"` under Hermes.
- `babel.config.js`: `presets: ['babel-preset-expo']`, `plugins: ['react-native-reanimated/plugin']`.
- `app.json`:
  - `name`: `"LetSplit"`, `slug`: `"letsplit"`, `version`: `"1.0.0"`, `platforms`: `["android"]`
  - `android.package`: `"com.prabuchiyan.letsplit"`, `versionCode`: `1`
  - **Omit** `extra.eas`, `updates`, and `expo-updates` plugin so the APK has zero EAS/Expo Update coupling.
  - Firebase web config (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`) provided via `.env` (`EXPO_PUBLIC_FIREBASE_*`, gitignored, with `.env.example` committed).

### Local Windows Android Build & Release Signing
Matches SpendoraX's local build environment:
- JDK 17 (`org.gradle.java.home=C:/Users/Prabu.S/tools/jdk-17.0.19+10`)
- Android SDK (`C:\Users\Prabu.S\AppData\Local\Android\Sdk`): `compileSdkVersion 34`, `targetSdkVersion 34`, `minSdkVersion 23`, `buildToolsVersion 34.0.0`, `ndkVersion 26.1.10909125`
- Gradle `8.8`, `newArchEnabled=false`, `hermesEnabled=true`
- Windows SSL trustStore properties preserved in `android/gradle.properties`:
  - `systemProp.javax.net.ssl.trustStore=C:/Windows/win.ini`
  - `systemProp.javax.net.ssl.trustStoreType=Windows-ROOT`
- **Release Signing (Fixes SpendoraX's debug-signed release gap):** Generate a dedicated keystore (`letsplit-release.jks`) via JDK `keytool`, configure `signingConfigs.release` reading `android/keystore.properties` (excluded from git via `.gitignore`), and build locally using `cd android; .\gradlew.bat assembleRelease` to produce `android/app/build/outputs/apk/release/app-release.apk`. Document keystore backup instructions explicitly.

---

## 5. Application Architecture & Directory Layout

```text
letsplit/
├── App.js
├── app.json
├── babel.config.js
├── metro.config.js
├── package.json
├── firestore.rules
├── firestore.indexes.json
├── .env.example
├── assets/
├── android/                       # Generated via `npx expo prebuild --platform android`, tuned for release signing & local Gradle
├── src/
│   ├── calculations/              # Pure JS financial modules (no RN/Firebase imports)
│   │   ├── money.js               # Integer paise parsing, formatting (₹1,250.50)
│   │   ├── splitCalculator.js     # Equal (deterministic paise remainder) & custom split validation
│   │   ├── balanceEngine.js       # Net member balances & group totals
│   │   └── debtSimplifier.js      # Greedy min-cash-flow settlement suggestions
│   ├── database/                  # Local expo-sqlite cache & offline queue
│   │   ├── init.js
│   │   ├── cacheRepository.js
│   │   └── queueRepository.js
│   ├── services/                  # Firebase + sync + CSV export
│   │   ├── firebase.js
│   │   ├── authService.js
│   │   ├── groupService.js
│   │   ├── inviteService.js
│   │   ├── expenseService.js
│   │   ├── settlementService.js
│   │   ├── syncService.js
│   │   └── exportService.js
│   ├── redux/                     # Slices for auth, groups, members, expenses, settlements, sync
│   ├── context/                   # ThemeContext & network status context
│   ├── navigation/                # AuthNavigator, MainTabs, RootNavigator
│   ├── screens/                   # Auth, Dashboard, Groups, Members/Invites, Expenses, Balances, Settlements, Profile
│   ├── components/                # Reusable dark-navy cards, member/split pickers, status banners
│   └── utils/                     # UUID v4 helper (pure JS), SHA-256 helper (pure JS), CSV escaping, date helpers
└── test/                          # Node `assert` test scripts (matching SpendoraX pattern, zero extra test deps)
```

---

## 6. Authentication & Account Flow

- **Firebase Auth (Email + Password):**
  - Register (`createUserWithEmailAndPassword` + `updateProfile` + create `users/{uid}` doc).
  - Login (`signInWithEmailAndPassword`).
  - **Forgot Password** (`sendPasswordResetEmail` — free on Spark).
  - **Logout & Unsynced Queue Guard (`Our Call`):** If `sync_queue` has `PENDING`/`FAILED` items on Logout, the app first tries to flush them when online; if offline or items remain unsynced, it prompts the user (`Cancel` vs. `Discard Unsynced & Logout`) rather than silently wiping unsynced financial entries. Otherwise Logout signs out and clears local SQLite cache & Redux state so switching accounts never leaks cached data.
  - Profile view & display-name update (propagates `displayName` to `users/{uid}` and active `REGISTERED` member docs).
- **Session Persistence:** `initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) })`.
- **Email Verification Policy (`Our Call`):** Immediate sign-in without mandatory email-link blocking for private 2–10 user onboarding (an optional "Verify Email" button can live in Profile). Security implication: anyone with the APK can register an Auth account, **but Firestore Rules deny all group/expense/settlement reads and writes unless the account has redeemed a valid admin-generated private invite code**.

---

## 7. Firestore Data Model, Guest Ledger & Security Rules

### Unified Member Identity (`memberId`)
Every participant in a group—whether a registered user or an unregistered guest added by name—is represented by a member record `groups/{groupId}/members/{memberId}`. All financial references (`paidByMemberId`, `splits`, `fromMemberId`, `toMemberId`) use `memberId`, never raw Firebase `uid`s.

### Collections & Fields

1. **`users/{uid}`**
   - `uid` (string), `displayName` (string), `email` (string), `createdAt` (Timestamp), `updatedAt` (Timestamp).
2. **`groups/{groupId}`**
   - `id` (UUID), `name` (string), `description` (string), `currency` (`"INR"`), `status` (`"ACTIVE" | "ARCHIVED"`), `createdByUid` (string), `memberUserIds` (`string[]` of active `REGISTERED` Firebase `uid`s), `adminUserIds` (`string[]` of active `ADMIN` Firebase `uid`s), `removedMemberIds` (`string[]` of `memberId`s with `status == "REMOVED"`), `lastJoinInviteHash` (`string | null`), `createdAt` (Timestamp), `updatedAt` (Timestamp).
   - **Archiving & Deletion (`Our Call`):**
     - `ARCHIVED` groups are strictly read-only in Firestore Rules (blocking new expenses, settlements, member edits, and invites); only an `ADMIN` may toggle `status` between `"ACTIVE"` and `"ARCHIVED"`. Archived groups are separated from active group counts/lists in UI, while any remaining unsettled balances inside archived groups still count toward Dashboard `You owe` / `Owed to you` totals until settled.
     - An `ADMIN` who is the sole remaining active `REGISTERED` member may delete a group only when all member balances are `₹0` (no unsettled debt).
3. **`groups/{groupId}/members/{memberId}`**
   - `id` (UUID for `GUEST`; equal to `uid` for newly joined `REGISTERED`, or preserved UUID if claimed from `GUEST`), `groupId`, `displayName` (string), `type` (`"REGISTERED" | "GUEST"`), `userId` (`string | null`), `role` (`"ADMIN" | "MEMBER"`), `status` (`"ACTIVE" | "REMOVED"`), `createdByUid`, `joinedAt` (Timestamp), `claimedAt` (`Timestamp | null`).
   - **Membership, Leave & Admin Transfer Rules (`Our Call`):**
     - Only a group `ADMIN` may add a `GUEST` member (by name), remove another member, promote another `REGISTERED` member to `ADMIN`, or create/revoke invites.
     - Any non-admin `REGISTERED` member with a `₹0` net balance may leave a group voluntarily (batch-updating `memberUserIds`, appending to `removedMemberIds`, and setting `status = "REMOVED"`). A sole `ADMIN` cannot leave while other active `REGISTERED` members exist until promoting another `ADMIN`.
     - **Non-zero balance guard:** Removing or leaving is blocked unless the member's calculated group net balance equals `0` paise.
     - **Historical lock on removed members (`Our Call`):** When any expense or settlement references a member in `groups/{groupId}.removedMemberIds`, its financial fields (`amountPaise`, `paidByMemberId`, `splits`, `participantMemberIds`, `fromMemberId`, `toMemberId`) and `deletedAt` are locked in UI and Firestore Rules (only non-financial metadata like `description`, `category`, `notes` may still be edited) so a removed member's balance can never re-open to non-zero.
4. **`invites/{codeHash}` & `groups/{groupId}/invites/{codeHash}`** (document ID = SHA-256 hex digest of raw 8-char invite code)
   - Top-level `invites/{codeHash}`: `codeHash` (string), `groupId` (string), `groupName` (string), `claimMemberId` (`string | null` — optional link to an existing `GUEST` member), `createdByUid` (string), `expiresAt` (Timestamp), `maxUses` (integer; forced `1` when `claimMemberId != null`), `usedCount` (integer, starts at `0`), `revokedAt` (`Timestamp | null`), `lastRedeemedByUid` (`string | null`), `lastRedeemedAt` (`Timestamp | null`), `createdAt` (Timestamp).
   - Admin-listable mirror `groups/{groupId}/invites/{codeHash}` (`Our Call`): mirrors non-secret metadata (`codeHash`, `label`, `claimMemberId`, `createdByUid`, `expiresAt`, `maxUses`, `usedCount`, `revokedAt`, `createdAt`) inside the group subcollection so admins can list and revoke active invites across devices without relaxing `allow list: if false` on top-level `invites`.
   - **Private code handling:** Raw code is generated randomly on the admin's device, displayed once/copied for sharing, and **only its SHA-256 hash** is stored in Firestore (`allow list: if false` prevents querying/enumerating top-level invite codes).
5. **`groups/{groupId}/expenses/{expenseId}`**
   - `id` (UUID, client-generated for offline idempotency), `groupId`, `description` (string), `amountPaise` (integer > 0), `paidByMemberId` (string), `splitType` (`"EQUAL" | "CUSTOM"`), `participantMemberIds` (`string[]`, non-empty), `splits` (map `{ [memberId]: integerPaise }`, sum strictly equal to `amountPaise`), `category` (string), `expenseDate` (`YYYY-MM-DD`), `notes` (string), `createdByUid` (string), `updatedByUid` (string), `version` (integer, starts at `1`), `createdAt` (Timestamp), `updatedAt` (Timestamp), `deletedAt` (`Timestamp | null`).
   - **Why inline `splits`:** Eliminates partial multi-table writes on Firebase Spark (no Cloud Functions required) and halves Firestore read/write quota usage.
6. **`groups/{groupId}/settlements/{settlementId}`**
   - `id` (UUID), `groupId`, `fromMemberId` (string), `toMemberId` (string, `!= fromMemberId`), `amountPaise` (integer > 0), `settlementDate` (`YYYY-MM-DD`), `notes` (string), `createdByUid` (string), `updatedByUid` (string), `version` (integer, starts at `1`), `createdAt` (Timestamp), `updatedAt` (Timestamp), `deletedAt` (`Timestamp | null`).

### Firestore Security Rules Summary (`firestore.rules`)
- **Unauthenticated access:** Denied everywhere (`request.auth != null` required).
- **`users/{uid}`:** Read/write restricted strictly to the owning user (`request.auth.uid == uid`); display names inside groups are read from `groups/{groupId}/members`.
- **`groups/{groupId}`:**
  - Read: `request.auth.uid in resource.data.memberUserIds`.
  - Create: authenticated user sets `createdByUid == request.auth.uid`, `memberUserIds == [request.auth.uid]`, `adminUserIds == [request.auth.uid]`, `removedMemberIds == []`, `currency == 'INR'`, `status == 'ACTIVE'`, and atomically creates their own `ADMIN` doc in `members/{uid}`.
  - Update (settings/status/admin removal/voluntary leave): `isGroupAdmin(groupId)` (for settings, archiving/unarchiving, member removal, or role changes) OR voluntary self-leave by an active non-admin member removing only their own `uid` from `memberUserIds` and appending their own `memberId` to `removedMemberIds` while `getAfter(members/uid).data.status == 'REMOVED'`.
  - Update (joining via invite): group must be `ACTIVE`, `!(request.auth.uid in resource.data.memberUserIds)`, `memberUserIds` increases by exactly `[request.auth.uid]`, and `getAfter(/databases/$(database)/documents/invites/$(request.resource.data.lastJoinInviteHash))` proves the invite exists for `groupId`, `usedCount` incremented by 1 in the same batch, `lastRedeemedByUid == request.auth.uid`, not expired, not revoked.
  - Delete: `isGroupAdmin(groupId)` only when `resource.data.memberUserIds.size() <= 1` (sole active registered member).
- **`groups/{groupId}/members/{memberId}`:**
  - Read: `isGroupMember(groupId)`.
  - Create/Update/Delete by Admin (when group is `ACTIVE`): `isGroupAdmin(groupId)`.
  - Voluntary self-leave: `resource.data.userId == request.auth.uid && resource.data.role != 'ADMIN'` updating only `status` to `'REMOVED'` alongside the `groups/{groupId}` batch update.
  - Self-join/claim via invite (when group is `ACTIVE`): allowed inside the atomic join batch when `getAfter(group)` includes `request.auth.uid` and `invite` matches (`claimMemberId == null` creates `memberId == request.auth.uid` as `MEMBER`; `claimMemberId == memberId` converts that `GUEST` doc to `REGISTERED` with `userId == request.auth.uid`).
- **`invites/{codeHash}` & `groups/{groupId}/invites/{codeHash}`:**
  - Top-level `invites/{codeHash}`: `allow list: if false;`, `allow get: if request.auth != null;`, `allow create, delete: if isGroupAdmin(request.resource.data.groupId) && isGroupActive(request.resource.data.groupId);`, `allow update:` either admin revoking (`isGroupAdmin`), OR signed-in user atomically incrementing `usedCount` by `1` while `revokedAt == null && expiresAt > request.time && usedCount < maxUses && lastRedeemedByUid == request.auth.uid`.
  - Group subcollection `groups/{groupId}/invites/{codeHash}`: `allow read, write: if isGroupAdmin(groupId);` and `allow update` inside the valid join batch alongside top-level `invites/{codeHash}`.
- **`expenses` & `settlements`:**
  - Read: `isGroupMember(groupId)`.
  - Create: `isGroupActive(groupId)` AND `isGroupMember(groupId)` AND `createdByUid == request.auth.uid`, `amountPaise > 0`, `version == 1` (plus `fromMemberId != toMemberId` on settlements).
  - Update / Soft Delete: `isGroupActive(groupId)` AND `isGroupMember(groupId)` AND (`resource.data.createdByUid == request.auth.uid || isGroupAdmin(groupId)`) AND `request.resource.data.version == resource.data.version + 1`. If any referenced member (`paidByMemberId`, `participantMemberIds`, `fromMemberId`, or `toMemberId`) appears in `group.removedMemberIds` (checked via `in` / `hasAny`), financial fields and `deletedAt` must remain unchanged.

---

## 8. Financial Calculation Engine (`src/calculations/`)

All money values are **integer paise** (`1 Rupee = 100 paise`). Zero floating-point arithmetic is permitted.
- **Equal Split & Rounding (`Our Call` for remainder):**
  - `base = Math.floor(amountPaise / count)`, `remainder = amountPaise % count`.
  - Sort `participantMemberIds` lexicographically by `memberId`; the first `remainder` participants receive `base + 1` paise, and the rest receive `base` paise (e.g., `10000` paise among 3 -> `3334, 3333, 3333`, summing strictly to `10000`).
- **Custom Split Validation:** Sum of all split entries must exactly equal `amountPaise`; each split must be integer `>= 0`.
- **Net Balance per `memberId`** (excluding records where `deletedAt != null`):
  $$\text{netBalance} = \text{totalPaid} - \text{totalAssignedShare} + \text{settlementsSent} - \text{settlementsReceived}$$
  - Positive (`> 0`): member is owed money (green).
  - Negative (`< 0`): member owes the group (red).
  - Invariant: $\sum_{\text{all members}} \text{netBalance} = 0$.
- **Debt Simplification:** Greedy matching of maximum creditor against maximum debtor in integer paise until all non-zero balances settle. Total suggested repayment sum equals total positive balances. Suggestions are read-only and never auto-create settlement records.

---

## 9. Real-Time Sync & Offline Architecture (`expo-sqlite`)

- **Firestore Cache Mode:** Configure Firestore JS SDK with `memoryLocalCache()` (not browser IndexedDB, which fails on Hermes) and disable native persistence flags. **All persistent offline caching and queuing live in `expo-sqlite ~14.0.6`.**
- **Local SQLite Tables (`src/database/init.js`):** `groups`, `group_members`, `expenses` (with `splits_json` and `sync_status`), `settlements`, `sync_queue` (`id`, `entity_type`, `entity_id`, `group_id`, `payload_json`, `status: PENDING|SYNCING|FAILED`, `retry_count`, `last_error`, `created_at`), and `sync_meta` (`group_id`, `last_expenses_sync_at`, `last_settlements_sync_at`).
- **Incremental Cross-Group Sync & UI Pagination (`Our Call`):** To keep Dashboard cross-group totals, balances, debt simplification, and CSV exports exact without excessive Spark reads, sync runs **incremental `updatedAt` delta fetches/listeners across all joined groups into SQLite** (`sync_meta` tracks last sync timestamp per group; `onSnapshot` listens to `groups` where `memberUserIds array-contains uid` plus `updatedAt > lastSyncAt` deltas on `expenses`/`settlements`/`members` across joined groups). Expense history pagination (`LIMIT 30 OFFSET ...`) executes locally against SQLite.
- **Pure-JS Connectivity Detection:** Because SpendoraX's locked packages include neither `expo-network` nor `@react-native-community/netinfo`, `NetworkContext` detects connectivity in pure JS via `AppState` foreground checks, lightweight `fetch` reachability probes, Firestore `unavailable` error handling, and a manual `"Sync Now"` button on the offline/sync status bar.
- **Offline Capability Boundary (`Our Call`):**
  - **Allowed offline:** Viewing cached groups, balances, expenses, and **creating new expenses**. Offline expenses use a device-generated UUID v4 as `expenseId` (`docId`), save immediately into local SQLite (`sync_status = 'PENDING'`), enqueue into `sync_queue`, and **immediately reflect in local balances and Dashboard totals with a `"Pending sync"` badge**.
  - **Idempotent Sync Worker:** Runs on reconnect detection, app foreground, and manual retry. Writes via Firestore `runTransaction` checking `!existingDoc.exists()` before setting `expenses/{expenseId}`; if the doc already exists (e.g., retry after drop), marks local queue item `SYNCED` without duplicating. If the target group became `ARCHIVED` or the user was removed before sync, marks the queue item `FAILED` with a clear message (`Remove` or `Keep`).
  - **Requires online connection:** Recording settlements, editing/deleting expenses or settlements, creating/archiving/deleting groups, voluntary leave, and admin member/invite management (explicit offline banner & disabled submit with clear feedback).
- **Conflict Handling on Edits:** Edit/soft-delete forms carry `expectedVersion`. Firestore transaction/rule checks `current.version === expectedVersion`; on mismatch, surfaces a non-destructive conflict alert prompting the user to reload latest cloud data before re-applying changes.

---

## 10. UI/UX, Navigation & Screens

- **Navigation (React Navigation v6 — using SpendoraX's exact navigation packages `@react-navigation/native` + `@react-navigation/native-stack` + `@react-navigation/drawer`, without adding `@react-navigation/bottom-tabs`):**
  - `AuthStack`: `Login`, `Register`, `ForgotPassword`.
  - `MainTabs` (pure-JS bottom tab container screen inside `NativeStack` switching `Dashboard`, `Groups`, `Activity`, `Profile` with `BackHandler` support).
  - `AppStack` (Native Stack pushing above tabs): `CreateGroup`, `JoinGroup`, `GroupDetail`, `GroupMembers` (Admin: add guest, issue/revoke invites, link invite to guest, remove ₹0-balance member), `GroupBalances` (individual balances, simplified who-owes-whom, settlement history), `AddEditExpense`, `ExpenseDetail`, `RecordSettlement`, `CsvExport`.
- **Visual Theme (`Our Call`):** Dark navy palette aligned with `README.md` §14 (`#0B0F17` background, `#182234` card surface, `#334155` borders, `#4B7CF3` primary accent, `#10B981` positive green, `#EF4444` negative red, `#F59E0B` pending/warning), Inter & Plus Jakarta Sans typography, MaterialCommunityIcons, compact cards, small-screen safe layouts (`ScrollView` + `KeyboardAvoidingView` + `SafeAreaView`), Android hardware back handling, and explicit loading / empty / offline / error states. Currency fixed to `INR (₹)` across all displays and Profile (no currency-switcher screen).

---

## 11. Data Export & Backup

- **CSV Export (`expo-file-system` + `expo-sharing`):** RFC-4180 escaped CSVs with INR decimal formatting (`1250.50`) for Group Expenses, Individual Expense Shares, Settlements, and Group Balances.
- **Zero-Cost Backup Guide:** Because Firebase Spark does not include automated managed GCS exports, Profile/Admin includes a "Export Group JSON Backup" option (plus documentation for manual backup).

---

## 12. Testing & Verification Strategy

- **Automated Pure-JS Unit Tests (`test/` using Node `assert`, zero new test runner deps):**
  1. Equal split (₹1,200 / 3 -> ₹400 each).
  2. Unequal split validation (₹500 + ₹400 + ₹300 == ₹1,200; mismatch rejected).
  3. Deterministic paise rounding (₹100 / 3 -> ₹33.34, ₹33.33, ₹33.33; total == ₹100).
  4. Multi-payer balances (A pays ₹2,000, B pays ₹1,000, C pays ₹0 -> +₹1,000, ₹0, -₹1,000).
  5. Settlement balance update (C pays A ₹500 -> +₹500, ₹0, -₹500).
  6. Debt simplification & zero-sum invariant.
  7. Guest-member balance tracking & guest-claiming continuity.
  8. Offline queue idempotent dedupe & version conflict rejection logic.
  9. CSV escaping & INR formatting.
- **Integration & Device Verification (Manual / Multi-Device Checklist):**
  - Group isolation (User in Group A denied Group B read/write via Firestore Rules).
  - Guest claim via personal invite code (historical expenses preserve attribution).
  - Real-time sync between Android Device A and Android Device B.
  - Offline expense creation -> reconnect -> single synced cloud record.
  - Signed release APK installation and upgrade test on physical Android devices.

---

## 13. Development Phases

1. **Phase 1 – Foundation:** Initialize Expo 51 JS project with locked SpendoraX base packages + `firebase` + `metro.config.js`, navigation shell, dark-navy theme tokens, Firebase config, SQLite schema, `android/` prebuild & release keystore config.
2. **Phase 2 – Authentication:** Register, Login, Forgot Password, AsyncStorage auth persistence, Profile display name edit, clean logout cache wipe.
3. **Phase 3 – Groups, Guests & Invites:** Create group, admin-add guest members, generate/hash/revoke invites (general + guest-claim), atomic join/claim flow, Firestore Security Rules & indexes.
4. **Phase 4 – Expenses & Splitting:** Add/edit/soft-delete expenses, equal & custom split calculator, guest/registered payer & participant selection, pagination & category filtering.
5. **Phase 5 – Balances & Settlements:** Balance engine, debt simplification, record settlement (online-only), settlement history, member removal ₹0 balance guard.
6. **Phase 6 – Realtime & Offline Queue:** Firestore `onSnapshot` -> SQLite sync, offline new-expense queue + idempotent sync worker, version-based conflict detection, pending/synced/failed badges, CSV/JSON export.
7. **Phase 7 – Release & Verification:** Run all Node unit tests, verify Security Rules & two-device sync/offline scenarios, build local release-signed `.apk`, test install/upgrade, and update `README.md` to reflect final LetSplit architecture.

---

## 14. Design Calls Marked for User Review (`Our Call`)

1. **Subset vs. verbatim `package.json`:** Keep SpendoraX's exact pinned versions only for packages LetSplit actually uses plus `firebase` (omitting unused native packages like `expo-notifications` and `react-native-chart-kit`).
2. **Email verification:** Non-blocking immediately after registration (with Forgot Password enabled); group data remains protected by private invite codes + Firestore Rules.
3. **Deterministic rounding remainder:** Extra `1 paise` units assigned in lexicographical `memberId` order.
4. **Cross-group `updatedAt` delta sync + local pagination:** Sync all joined groups' deltas into `expo-sqlite` so Dashboard totals, balances, and exports stay exact; paginate lists in SQLite.
5. **Offline boundary & pure-JS connectivity:** Only creating new expenses works offline (included immediately in local balances with a `"Pending sync"` badge); logout warns if unsynced items remain; network state uses pure-JS probes + `AppState` + manual `"Sync Now"` without adding native `expo-network`/`NetInfo`.
6. **Archiving, leaving, deletion & removed-member lock:** Archived groups become read-only while unsettled balances stay in Dashboard totals; non-admin members with `₹0` balance may self-leave; sole admins may transfer role or delete at `₹0` balance; financial edits/deletes on records referencing `REMOVED` members are locked.
7. **Mirror group invites for admin listing:** Store non-secret invite metadata in `groups/{groupId}/invites/{codeHash}` alongside top-level `invites/{codeHash}` so admins can list/revoke invites across devices.
8. **Theme & `users/{uid}` privacy:** Dark navy theme only for v1 (matching `README.md` §14); `users/{uid}` readable/writable only by owning user.
9. **Sync `README.md`:** Update `README.md` during Phase 7 (or right after design approval) so project documentation matches Firebase Spark + `LetSplit`.

---

## 15. Left to the Builder

- Exact screen styling, spacing, icon selection from `@expo/vector-icons`, and component breakdown inside `src/components/`.
- Exact pure-JS UUID v4 and SHA-256 helper implementations (or using lightweight pure-JS helpers without adding native crypto dependencies).
- Local `android/keystore.properties` placeholder template and step-by-step `keytool` command in build docs.
