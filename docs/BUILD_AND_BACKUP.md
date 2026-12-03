# LetSplit — Build, Firebase Deployment & Backup Guide

This guide covers everything needed to configure Firebase Spark, deploy Firestore security rules and indexes, generate and back up the Android release signing key, build standalone debug/release APKs on Windows, back up group data, and run multi-device verification.

---

## 1. Firebase Spark Setup (₹0 Free Plan)

LetSplit uses **Firebase Authentication** and **Cloud Firestore** on the **Spark (No-Cost)** plan:
- **Cost:** ₹0 (no credit card required).
- **No inactivity pause:** Unlike some hosted free-tier databases, Firebase Spark projects do not auto-pause after periods of inactivity.
- **Spark daily limits:** 50,000 reads, 20,000 writes, 20,000 deletes per day, 1 GiB stored data, and 10 GiB/month egress — well above what a private group of 2–10 users consumes with LetSplit's SQLite caching and delta sync.

### 1.1 Create Project & Enable Services
1. Open the [Firebase Console](https://console.firebase.google.com/) and create a new project (e.g., `letsplit-private`). Google Analytics can be left disabled.
2. **Authentication:**
   - Go to **Build -> Authentication -> Get started**.
   - Under **Sign-in method**, enable **Email/Password** (leave Email link / SMS disabled to keep everything free).
3. **Cloud Firestore:**
   - Go to **Build -> Firestore Database -> Create database**.
   - Select **Start in production mode** and choose a nearby region (for example, `asia-south1` / Mumbai).
4. **Web App Config -> `.env`:**
   - Go to **Project Settings -> General -> Your apps -> Add app -> Web (`</>`)**.
   - Copy `.env.example` to `.env` in the repository root and fill in the 6 values:
     ```env
     EXPO_PUBLIC_FIREBASE_API_KEY=...
     EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=...
     EXPO_PUBLIC_FIREBASE_PROJECT_ID=...
     EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET=...
     EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=...
     EXPO_PUBLIC_FIREBASE_APP_ID=...
     ```
   - Never commit `.env` (it is listed in `.gitignore`).

### 1.2 Deploy `firestore.rules` & `firestore.indexes.json`
You can deploy rules and composite indexes using the Firebase CLI or the Firebase Console:

**Option A — Firebase CLI (recommended):**
```powershell
npm install -g firebase-tools
firebase login
firebase use --add   # select your Firebase project
firebase deploy --only firestore:rules,firestore:indexes
```

**Option B — Firebase Console (manual):**
1. Open **Firestore Database -> Rules**, replace the rules editor contents with the full contents of `firestore.rules`, and click **Publish**.
2. Open **Firestore Database -> Indexes -> Composite**, and create each composite index defined in `firestore.indexes.json` (or click the direct index-creation links printed in Metro/logcat the first time a filtered query runs).

---

## 2. Release Keystore Generation & Backup (CRITICAL)

LetSplit's `android/app/build.gradle` explicitly forbids falling back to `signingConfigs.debug` for release builds. Running `assembleRelease` without a valid `android/keystore.properties` and `.jks` file throws a `GradleException`.

### 2.1 Generate `android/letsplit-release.jks`
Run `keytool.exe` from the project root using JDK 17:
```powershell
& "C:\Users\Prabu.S\tools\jdk-17.0.19+10\bin\keytool.exe" -genkeypair -v `
  -keystore android\letsplit-release.jks `
  -alias letsplit `
  -keyalg RSA `
  -keysize 2048 `
  -validity 10000
```
Enter a strong store password and key password, plus your name/organizational details when prompted.

### 2.2 Create `android/keystore.properties`
Copy the template and fill in your real passwords:
```powershell
Copy-Item android\keystore.properties.example android\keystore.properties
```
Edit `android\keystore.properties`:
```properties
storeFile=letsplit-release.jks
storePassword=YOUR_STORE_PASSWORD
keyAlias=letsplit
keyPassword=YOUR_KEY_PASSWORD
```

### 2.3 Back Up the Keystore & Credentials Safely
> **WARNING:** Never commit `android/letsplit-release.jks` or `android/keystore.properties` to Git (both are gitignored).
>
> **Never lose `android/letsplit-release.jks` or its passwords.** Android rejects APK updates signed with a different key (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), which would force every user to uninstall the app (wiping local SQLite caches/pending items) before installing a new build.

Store copies of `android/letsplit-release.jks`, `storePassword`, `keyAlias`, and `keyPassword` in **at least two** independent, encrypted backups (for example, an encrypted password manager attachment plus an offline encrypted USB drive).

---

## 3. Local Windows Android APK Builds

### 3.1 Verify Local Windows Environment Files
1. `android/gradle.properties` (tracked) configures:
   - `org.gradle.java.home=C:/Users/Prabu.S/tools/jdk-17.0.19+10`
   - `systemProp.javax.net.ssl.trustStore=C:/Windows/win.ini`
   - `systemProp.javax.net.ssl.trustStoreType=Windows-ROOT`
   - `newArchEnabled=false`, `hermesEnabled=true`, `android.useAndroidX=true`, `android.enableJetifier=true`
2. `android/local.properties` (gitignored) points to your local Android SDK:
   ```properties
   sdk.dir=C:\\Users\\Prabu.S\\AppData\\Local\\Android\\Sdk
   ```
   Ensure `android-34`, `build-tools 34.0.0`, and `ndk 26.1.10909125` are installed in that SDK directory.

### 3.2 Build Debug APK (No Release Keystore Required)
```powershell
cd android
.\gradlew.bat assembleDebug
```
- **Output:** `android/app/build/outputs/apk/debug/app-debug.apk`
- Useful for quick emulator/USB testing; connects to Metro or bundles JS depending on build configuration.

### 3.3 Build Signed Standalone Release APK
Ensure `.env`, `android/letsplit-release.jks`, and `android/keystore.properties` exist first:
```powershell
cd android
.\gradlew.bat assembleRelease
```
- **Output:** `android/app/build/outputs/apk/release/app-release.apk`
- Verify the APK signature before sharing privately:
  ```powershell
  & "C:\Users\Prabu.S\tools\jdk-17.0.19+10\bin\keytool.exe" -printcert -jarfile android\app\build\outputs\apk\release\app-release.apk
  ```
- Distribute `app-release.apk` privately (e.g., direct USB/ADB, local network, or private chat).

---

## 4. Manual Data Backup & Recovery

Firebase Spark does not provide automatic scheduled Firestore bucket backups. Maintain periodic backups using LetSplit's built-in exports:

1. **In-App Group Exports (`Profile -> Export Group Data (CSV / JSON)` or `Group Settings -> Export Group Data (CSV / JSON)`):**
   - **Full JSON Backup (`letsplit-group-backup-v1`):** Exports complete group metadata, members (including claimed/guest status), all expenses (including soft-deleted audit records), settlements, and computed INR/paise member summaries into a timestamped `.json` file (`letsplit-<group>-backup-<timestamp>.json`) and opens the Android share sheet.
   - **CSV Reports:** Exports `Expenses CSV`, `Expense Shares CSV`, `Settlements CSV`, or `Balances CSV` with RFC-4180 quoting, formula-injection sanitization, and INR formatting.
   - Save exported `.json` / `.csv` files monthly (or after major trips) to personal cloud storage or a PC.
2. **Manual Firestore Inspection:**
   - The administrator can inspect `groups/{groupId}`, `groups/{groupId}/members`, `groups/{groupId}/expenses`, `groups/{groupId}/settlements`, and `invites/{codeHash}` directly in **Firebase Console -> Firestore Database** if troubleshooting or auditing records.

---

## 5. Multi-Device Verification Checklist (Before Sharing APK)

Run `npm test` (all 7 suites passing) and then verify these end-to-end flows on physical Android devices using the signed `app-release.apk`:

- [ ] **Spec Test 6 — Group Isolation:**
  Sign in as User A (member of Group A only) and User B (member of Group B only). Confirm neither user sees the other's group in `Groups`, and any direct query or join attempt without a valid invite code is denied by `firestore.rules`.
- [ ] **Guest Ledger & Claiming:**
  On Device A (Admin), add a `GUEST` member (e.g., "Alex"), record an expense paid for/split with "Alex", and generate a claim invite code for "Alex". On Device B, register a new account and redeem the code on `JoinGroup`. Confirm "Alex" transitions to `REGISTERED` with the historical balance intact.
- [ ] **Spec Test 7 — Real-Time Two-Device Sync:**
  Keep Group Detail open on Device B while Device A creates, edits, or settles an expense. Confirm Device B updates automatically within seconds via Firestore `onSnapshot` delta sync without manual reload.
- [ ] **Spec Test 8 & 9 — Offline Queue, Reconnect & Idempotency:**
  Turn on Airplane Mode on Device A, create a new expense (`PENDING` badge/banner appears and balances reflect it locally). Restore connectivity and confirm `flushOfflineQueue` syncs the expense **exactly once** to Firestore (`SYNCED`) and appears once on Device B with no duplicate records. Also verify attempting to log out while `PENDING` items exist prompts/blocks instead of silently losing data.
- [ ] **Release APK Install & In-Place Update:**
  Install `app-release.apk` on two different Android devices, sign in, and optionally verify an in-place upgrade build (bumped `versionCode` in `app.json` / `android/app/build.gradle`) installs cleanly over the previous APK without uninstalling.
