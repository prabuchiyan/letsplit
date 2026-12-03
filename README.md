# LetSplit

Private, zero-cost Android expense-sharing application built with **Expo 51 (React Native 0.74.5)**, **Firebase Spark (Auth + Cloud Firestore)**, and **Expo SQLite**.

Designed for small private and family groups (2–10 users) to track shared expenses in **INR (₹)** using exact integer **paise** arithmetic, simplify debts, record settlements, work offline for new expenses, and export CSV/JSON backups — with **₹0** mandatory operating costs and no Google Play Store or paid EAS subscription required.

---

## Architecture & Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| **Mobile App** | React Native `0.74.5` + Expo SDK `51` (JavaScript) | Standalone Android APK (`com.prabuchiyan.letsplit`) |
| **Navigation** | React Navigation v6 (`@react-navigation/native-stack`) + custom pure-JS bottom tabs (`MainTabs`) | Auth flow (`AuthNavigator`) & authenticated `AppStack` |
| **State Management** | Redux Toolkit (`auth`, `groups`, `ledger`, `sync` slices) | Reactive UI state hydrated from SQLite & Firestore |
| **UI & Theme** | React Native Paper (MD3 Dark Theme) + custom dark navy design tokens (`src/theme/tokens.js`) | Clean financial dashboard with high-contrast green/red balances |
| **Local Storage** | `expo-sqlite` (`src/database/`) + `AsyncStorage` (Firebase Auth persistence) | Local cache, `sync_queue` for offline expenses, `sync_meta` delta cursors |
| **Cloud Backend** | Firebase Spark Plan — Firebase Auth (Email/Password) + Cloud Firestore | Multi-device real-time sync (`onSnapshot`), ₹0 cost, never pauses on inactivity |
| **Security** | `firestore.rules` + `firestore.indexes.json` + `SHA-256` hashed invite codes | Group-isolated access control, atomic transactions, guest claiming |
| **Data Export** | `expo-file-system` + `expo-sharing` (`src/services/exportService.js`, `src/utils/csvExport.js`) | RFC-4180 formula-safe CSV exports & full JSON group backups |

---

## Core Features

- **Exact Integer Paise Ledger:** All amounts and splits are stored and computed in integer paise (`₹1,250.50 = 125050`) in `src/calculations/` (`money.js`, `splitCalculator.js`, `balanceEngine.js`, `debtSimplifier.js`) with zero floating-point drift.
- **Flexible Splitting:** Equal splits (with deterministic remainder distribution by sorted `memberId`), unequal/custom splits, excluded participants, and expenses paid by another member.
- **Guest Members & Account Claiming:** Group admins can add `GUEST` members before those people install the app, track their shares/payments immediately, and later issue a single-use claim invite code (`claimMemberId`). When the user signs up and redeems the code, their account atomically inherits the guest's entire ledger history.
- **Private Invite Codes:** Raw invite codes are generated client-side, hashed with `SHA-256` (`src/utils/cryptoUtils.js`), and stored only as `codeHash` in `invites/{codeHash}` and `groups/{groupId}/invites/{codeHash}` with expiration, max-use limits, and admin revocation.
- **Balance Engine & Debt Simplification:** Net balance formula per member (`paid - share + sent - received`) plus deterministic greedy debt simplification showing minimal suggested repayments.
- **Real-Time Delta Sync & Offline Queue:**
  - Online edits, settlements, group updates, and member changes synchronize across devices in real time via Firestore `onSnapshot` delta queries (`Timestamp.fromDate(>=)` cursors in `src/services/syncService.js`).
  - Creating a new expense offline writes to local SQLite (`sync_status = 'PENDING'`) and `sync_queue`, updates balances immediately, and flushes idempotently on reconnect (`PENDING` / `SYNCED` / `FAILED`).
  - Editing/deleting existing expenses and recording settlements require connectivity and enforce optimistic `version` conflict checks (`ConflictError`) plus removed-member financial locks.
  - Logout safety (`checkLogoutSafety` / `logoutUser`) prevents silently discarding unsynced offline expenses.
- **CSV & JSON Backups:** Export per-group **Expenses CSV**, **Expense Shares CSV**, **Settlements CSV**, **Balances CSV**, or a **Full JSON Backup** (`letsplit-group-backup-v1`) directly from `Profile -> Export Group Data (CSV / JSON)` (or `Group Settings -> Export Group Data (CSV / JSON)`).

---

## Project Structure

```text
letsplit/
├── App.js                        # Root providers, Auth listener, SQLite init, delta sync & reconnect flush
├── app.json                      # Expo Android config (package: com.prabuchiyan.letsplit)
├── firestore.rules               # Cloud Firestore security rules (group isolation, invites, locks)
├── firestore.indexes.json        # Composite Firestore indexes
├── .env.example                  # Required EXPO_PUBLIC_FIREBASE_* environment variables
├── android/                      # Native Android Gradle project (prebuild + release signing config)
├── docs/
│   └── BUILD_AND_BACKUP.md       # Firebase Spark setup, keystore generation, APK build & test checklist
├── src/
│   ├── calculations/             # money.js, splitCalculator.js, balanceEngine.js, debtSimplifier.js
│   ├── components/               # ScreenShell, SplitEditor, BalanceText, OfflineSyncBanner, ConfirmModal, EmptyState
│   ├── context/                  # ThemeContext, NetworkContext
│   ├── database/                 # sqliteClient.js, init.js, cacheRepository.js, queueRepository.js
│   ├── navigation/               # RootNavigator, AuthNavigator, MainTabs
│   ├── redux/                    # store.js & slices (authSlice, groupsSlice, ledgerSlice, syncSlice)
│   ├── screens/                  # auth/, main/, groups/, expenses/, balances/, settlements/, profile/
│   ├── services/                 # firebase.js, authService.js, groupService.js, inviteService.js,
│   │                             # expenseService.js, settlementService.js, syncService.js, exportService.js
│   ├── theme/                    # tokens.js (dark navy financial palette, spacing, typography)
│   └── utils/                    # cryptoUtils.js, csvExport.js, dateUtils.js
└── test/                         # 7 Node unit/integration test suites run via `npm test`
```

---

## Quick Start

### 1. Prerequisites
- Node.js 18+ and npm
- JDK 17 (`C:\Users\Prabu.S\tools\jdk-17.0.19+10` configured in `android/gradle.properties`)
- Android SDK (`android-34`, `build-tools 34.0.0`, `ndk 26.1.10909125` configured via `android/local.properties`)

### 2. Install & Configure Environment
```powershell
npm install
Copy-Item .env.example .env
# Edit .env with your Firebase Spark project values (EXPO_PUBLIC_FIREBASE_*)
```

### 3. Run Unit Tests
```powershell
npm test
```
Runs all 7 test suites in `test/` (`test_auth_and_network.js`, `test_calculations.js`, `test_database.js`, `test_groups_invites.js`, `test_screens_smoke.js`, `test_sync_and_conflicts.js`, `test_utils.js`).

### 4. Build Android APK Locally
- **Debug APK** (no release keystore needed):
  ```powershell
  cd android
  .\gradlew.bat assembleDebug
  ```
  Output: `android/app/build/outputs/apk/debug/app-debug.apk`

- **Signed Release APK** (requires `android/keystore.properties` + `android/letsplit-release.jks`):
  ```powershell
  cd android
  .\gradlew.bat assembleRelease
  ```
  Output: `android/app/build/outputs/apk/release/app-release.apk`

See [docs/BUILD_AND_BACKUP.md](docs/BUILD_AND_BACKUP.md) for complete instructions on Firebase Spark setup, deploying `firestore.rules` & `firestore.indexes.json`, generating and backing up your release keystore, manual backups, and multi-device verification.
