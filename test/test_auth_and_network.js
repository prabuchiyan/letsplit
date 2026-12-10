const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const babel = require('@babel/core');
const React = require('react');
const { deleteApp } = require('firebase/app');

const { initDatabase, clearAllLocalData } = require('../src/database/init');
const { queueRepository } = require('../src/database/queueRepository');
const { DARK_THEME, SPACING, TYPOGRAPHY } = require('../src/theme/tokens');

const {
  getFirebaseClients,
  isFirebaseConfigured,
  resetFirebaseClients,
} = require('../src/services/firebase');
const {
  UnsyncedDataError,
  createAuthService,
} = require('../src/services/authService');
const {
  ThemeProvider,
  useTheme,
  ThemeContext,
} = require('../src/context/ThemeContext');
const {
  defaultFetchProbe,
  interpretProbeOutcome,
  createReachabilityChecker,
  NetworkProvider,
  useNetwork,
} = require('../src/context/NetworkContext');
const {
  store,
  createAppStore,
  resetAllState,
} = require('../src/redux/store');
const {
  setAuthUser,
  setAuthLoading,
  setAuthError,
  updateDisplayNameLocal,
  clearAuthState,
} = require('../src/redux/slices/authSlice');
const {
  setGroups,
  upsertGroup,
  removeGroup,
  setActiveGroupId,
  setGroupMembers,
  clearGroupsState,
} = require('../src/redux/slices/groupsSlice');
const {
  setGroupExpenses,
  upsertExpenseLocal,
  appendExpensePage,
  setGroupSettlements,
  upsertSettlementLocal,
  clearLedgerState,
} = require('../src/redux/slices/ledgerSlice');
const {
  setSyncStatus,
  clearSyncState,
} = require('../src/redux/slices/syncSlice');
const {
  isConnectivityError,
  formatMutationError,
} = require('../src/utils/networkErrors');

function createLightweightSqliteDb() {
  const tables = new Map([
    ['groups', []],
    ['group_members', []],
    ['expenses', []],
    ['settlements', []],
    ['sync_queue', []],
    ['sync_meta', []],
  ]);

  function snapshot() {
    const copy = new Map();
    for (const [name, rows] of tables.entries()) {
      copy.set(name, rows.map((r) => ({ ...r })));
    }
    return copy;
  }

  return {
    execSync() {},
    withTransactionSync(fn) {
      const prev = snapshot();
      try {
        return fn();
      } catch (err) {
        tables.clear();
        for (const [k, v] of prev.entries()) {
          tables.set(k, v);
        }
        throw err;
      }
    },
    runSync(sql, params = []) {
      const trimmed = sql.trim().replace(/\s+/g, ' ');
      if (/^DELETE FROM ([a-z_]+)$/i.test(trimmed)) {
        const [, tableName] = trimmed.match(/^DELETE FROM ([a-z_]+)$/i);
        if (tables.has(tableName)) {
          tables.set(tableName, []);
        }
        return { changes: 1 };
      }
      if (/^INSERT INTO sync_queue/i.test(trimmed)) {
        const [
          id,
          entity_type,
          entity_id,
          group_id,
          payload_json,
          status,
          retry_count,
          last_error,
          created_at,
          updated_at,
        ] = params;
        tables.get('sync_queue').push({
          id,
          entity_type,
          entity_id,
          group_id,
          payload_json,
          status,
          retry_count,
          last_error,
          created_at,
          updated_at,
        });
        return { changes: 1 };
      }
      if (/^UPDATE sync_queue SET status = \?, retry_count = \?, last_error = \?, updated_at = \? WHERE id = \?$/i.test(trimmed)) {
        const [status, retry_count, last_error, updated_at, id] = params;
        for (const row of tables.get('sync_queue')) {
          if (row.id === id) {
            row.status = status;
            row.retry_count = retry_count;
            row.last_error = last_error;
            row.updated_at = updated_at;
          }
        }
        return { changes: 1 };
      }
      if (/^UPDATE sync_queue SET status = \?, last_error = \?, updated_at = \? WHERE entity_type = \? AND entity_id = \?$/i.test(trimmed)) {
        const [status, last_error, updated_at, entityType, entityId] = params;
        for (const row of tables.get('sync_queue')) {
          if (row.entity_type === entityType && row.entity_id === entityId) {
            row.status = status;
            row.last_error = last_error;
            row.updated_at = updated_at;
          }
        }
        return { changes: 1 };
      }
      if (/^UPDATE expenses SET sync_status = \? WHERE id = \?$/i.test(trimmed)) {
        const [syncStatus, id] = params;
        for (const row of tables.get('expenses')) {
          if (row.id === id) {
            row.sync_status = syncStatus;
          }
        }
        return { changes: 1 };
      }
      throw new Error(`Unsupported runSync SQL in test double: ${trimmed}`);
    },
    getAllSync(sql, params = []) {
      const trimmed = sql.trim().replace(/\s+/g, ' ');
      if (/^SELECT \* FROM sync_queue WHERE entity_id = \?$/i.test(trimmed)) {
        return tables.get('sync_queue').filter((r) => r.entity_id === params[0]).map((r) => ({ ...r }));
      }
      if (/^SELECT \* FROM sync_queue WHERE id = \?$/i.test(trimmed)) {
        return tables.get('sync_queue').filter((r) => r.id === params[0]).map((r) => ({ ...r }));
      }
      if (/^SELECT COUNT\(\*\) AS count FROM sync_queue WHERE status IN \('PENDING', 'SYNCING'\)$/i.test(trimmed)) {
        const count = tables
          .get('sync_queue')
          .filter((r) => r.status === 'PENDING' || r.status === 'SYNCING').length;
        return [{ count }];
      }
      if (/^SELECT COUNT\(\*\) AS count FROM sync_queue WHERE status = 'FAILED'$/i.test(trimmed)) {
        const count = tables.get('sync_queue').filter((r) => r.status === 'FAILED').length;
        return [{ count }];
      }
      if (/^SELECT \* FROM ([a-z_]+)$/i.test(trimmed)) {
        const [, tableName] = trimmed.match(/^SELECT \* FROM ([a-z_]+)$/i);
        return (tables.get(tableName) || []).map((r) => ({ ...r }));
      }
      throw new Error(`Unsupported getAllSync SQL in test double: ${trimmed}`);
    },
    _seed(tableName, row) {
      tables.get(tableName).push({ ...row });
    },
  };
}

function createFirebaseTestDouble() {
  const state = {
    currentUser: null,
    users: new Map(),
    members: new Map(), // key: `${groupId}/${memberId}`
    passwordResets: [],
    signOutCalls: 0,
    profileUpdates: [],
  };

  const auth = {
    get currentUser() {
      return state.currentUser;
    },
  };
  const db = { __mockDb: true };

  const firebaseDeps = {
    auth,
    db,
    async createUserWithEmailAndPassword(_auth, email) {
      const user = { uid: 'uid_new_1', email, displayName: '' };
      state.currentUser = user;
      return { user };
    },
    async signInWithEmailAndPassword(_auth, email) {
      const user = { uid: 'uid_1', email, displayName: 'Alice' };
      state.currentUser = user;
      return { user };
    },
    async sendPasswordResetEmail(_auth, email) {
      state.passwordResets.push(email);
    },
    async updateProfile(user, profile) {
      Object.assign(user, profile);
      state.profileUpdates.push({ uid: user.uid, ...profile });
    },
    async signOut() {
      state.signOutCalls += 1;
      state.currentUser = null;
    },
    doc(_db, ...segments) {
      return { path: segments.join('/'), segments };
    },
    collection(_db, ...segments) {
      return { path: segments.join('/'), segments };
    },
    where(field, op, value) {
      return { field, op, value };
    },
    query(colRef, ...constraints) {
      return { colRef, constraints };
    },
    async setDoc(docRef, data, options = {}) {
      if (docRef.segments[0] === 'users') {
        const uid = docRef.segments[1];
        const prev = state.users.get(uid) || {};
        state.users.set(uid, options.merge ? { ...prev, ...data } : { ...data });
      }
    },
    async updateDoc(docRef, data) {
      if (docRef.segments[0] === 'users') {
        const uid = docRef.segments[1];
        const prev = state.users.get(uid);
        if (!prev) throw new Error('User doc not found');
        state.users.set(uid, { ...prev, ...data });
      } else if (docRef.segments[0] === 'groups' && docRef.segments[2] === 'members') {
        const key = `${docRef.segments[1]}/${docRef.segments[3]}`;
        const prev = state.members.get(key);
        if (!prev) throw new Error(`Member doc not found: ${key}`);
        state.members.set(key, { ...prev, ...data });
      }
    },
    async getDoc(docRef) {
      if (docRef.segments[0] === 'groups' && docRef.segments[2] === 'members') {
        const key = `${docRef.segments[1]}/${docRef.segments[3]}`;
        const data = state.members.get(key);
        return {
          id: docRef.segments[3],
          ref: docRef,
          exists: () => Boolean(data),
          data: () => (data ? { ...data } : undefined),
        };
      }
      return { id: docRef.segments[docRef.segments.length - 1], ref: docRef, exists: () => false, data: () => undefined };
    },
    async getDocs(queryObj) {
      const colSegments = queryObj.colRef.segments;
      const groupId = colSegments[1];
      const userIdFilter = queryObj.constraints.find((c) => c.field === 'userId')?.value;
      const docs = [];
      for (const [key, data] of state.members.entries()) {
        const [gId, mId] = key.split('/');
        if (gId === groupId && (!userIdFilter || data.userId === userIdFilter)) {
          const ref = { path: `groups/${gId}/members/${mId}`, segments: ['groups', gId, 'members', mId] };
          docs.push({
            id: mId,
            ref,
            data: () => ({ ...data }),
          });
        }
      }
      return { docs };
    },
    serverTimestamp() {
      return 'SERVER_TIMESTAMP';
    },
  };

  return { state, firebaseDeps };
}

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

async function main() {
  await runTest('firebase.js does not throw when env vars are absent and initializes lazily when configured', async () => {
    const prevEnv = {
      apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
      projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
      appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
    };
    delete process.env.EXPO_PUBLIC_FIREBASE_API_KEY;
    delete process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
    delete process.env.EXPO_PUBLIC_FIREBASE_APP_ID;
    resetFirebaseClients();

    try {
      assert.strictEqual(isFirebaseConfigured(), false);
      assert.deepStrictEqual(getFirebaseClients(), { app: null, auth: null, db: null });

      process.env.EXPO_PUBLIC_FIREBASE_API_KEY = 'test-key';
      process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = 'test-project';
      process.env.EXPO_PUBLIC_FIREBASE_APP_ID = '1:123:web:abc';
      assert.strictEqual(isFirebaseConfigured(), true);

      // Stubbed initialization checks getApps guard, persistence, memoryLocalCache, caching, and auth fallback
      let apps = [];
      let initAppCalls = 0;
      let initAuthCalls = 0;
      let getAuthCalls = 0;
      let initFirestoreCalls = 0;
      let persistenceStorageReceived = null;
      let firestoreCacheArg = null;
      const fakeAsyncStorage = { getItem: async () => null };
      const fakeApp = { name: '[DEFAULT]' };
      const fakeAuth = { name: 'auth' };
      const fakeDb = { name: 'db' };
      let throwAlreadyInit = false;

      const stubDeps = {
        asyncStorage: { default: fakeAsyncStorage },
        firebaseApp: {
          getApps: () => apps,
          getApp: () => apps[0],
          initializeApp: (cfg) => {
            initAppCalls += 1;
            assert.strictEqual(cfg.apiKey, 'test-key');
            apps = [fakeApp];
            return fakeApp;
          },
        },
        firebaseAuth: {
          getReactNativePersistence: (storage) => {
            persistenceStorageReceived = storage;
            return { type: 'RN_PERSISTENCE', storage };
          },
          initializeAuth: (_app, options) => {
            initAuthCalls += 1;
            if (throwAlreadyInit) {
              const err = new Error('Already initialized');
              err.code = 'auth/already-initialized';
              throw err;
            }
            assert.strictEqual(options.persistence.type, 'RN_PERSISTENCE');
            return fakeAuth;
          },
          getAuth: () => {
            getAuthCalls += 1;
            return fakeAuth;
          },
        },
        firebaseFirestore: {
          memoryLocalCache: () => ({ type: 'MEMORY_LOCAL_CACHE' }),
          initializeFirestore: (_app, options) => {
            initFirestoreCalls += 1;
            firestoreCacheArg = options.localCache;
            return fakeDb;
          },
          getFirestore: () => fakeDb,
        },
      };

      const first = getFirebaseClients(stubDeps);
      assert.strictEqual(first.app, fakeApp);
      assert.strictEqual(first.auth, fakeAuth);
      assert.strictEqual(first.db, fakeDb);
      assert.strictEqual(initAppCalls, 1);
      assert.strictEqual(initAuthCalls, 1);
      assert.strictEqual(initFirestoreCalls, 1);
      assert.strictEqual(persistenceStorageReceived, fakeAsyncStorage);
      assert.deepStrictEqual(firestoreCacheArg, { type: 'MEMORY_LOCAL_CACHE' });

      // Second call returns cachedClients without re-initializing
      const second = getFirebaseClients(stubDeps);
      assert.strictEqual(second, first);
      assert.strictEqual(initAppCalls, 1);

      // resetFirebaseClients clears cache; existing app triggers getApp + auth/already-initialized -> getAuth fallback
      resetFirebaseClients();
      throwAlreadyInit = true;
      const third = getFirebaseClients(stubDeps);
      assert.strictEqual(third.app, fakeApp);
      assert.strictEqual(third.auth, fakeAuth);
      assert.strictEqual(initAppCalls, 1);
      assert.strictEqual(getAuthCalls, 1);

      // Also verify real Firebase SDK initialization with default getFirebaseClients()
      resetFirebaseClients();
      const realClients = getFirebaseClients();
      assert.ok(realClients.app);
      assert.ok(realClients.auth);
      assert.ok(realClients.db);
      await deleteApp(realClients.app);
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

  await runTest('authService registers, logs in, resets password, and updates display name across profile & active REGISTERED members', async () => {
    const { state, firebaseDeps } = createFirebaseTestDouble();
    const svc = createAuthService(firebaseDeps);

    const registered = await svc.registerUser({
      email: 'alice@example.com',
      password: 'password123',
      displayName: 'Alice',
    });
    assert.strictEqual(registered.uid, 'uid_new_1');
    assert.strictEqual(registered.displayName, 'Alice');
    assert.strictEqual(state.users.get('uid_new_1').displayName, 'Alice');

    await svc.sendPasswordReset('alice@example.com');
    assert.deepStrictEqual(state.passwordResets, ['alice@example.com']);

    const loggedIn = await svc.loginUser({ email: 'alice@example.com', password: 'password123' });
    assert.strictEqual(loggedIn.uid, 'uid_1');

    state.users.set('uid_1', { uid: 'uid_1', email: 'alice@example.com', displayName: 'Alice' });
    state.members.set('grp_1/uid_1', {
      id: 'uid_1',
      userId: 'uid_1',
      type: 'REGISTERED',
      status: 'ACTIVE',
      displayName: 'Alice',
    });
    state.members.set('grp_2/shadow_claimed', {
      id: 'shadow_claimed',
      userId: 'uid_1',
      type: 'REGISTERED',
      status: 'ACTIVE',
      displayName: 'Alice',
    });
    state.members.set('grp_2/removed_member', {
      id: 'removed_member',
      userId: 'uid_1',
      type: 'REGISTERED',
      status: 'REMOVED',
      displayName: 'Alice',
    });

    await svc.updateUserDisplayName('uid_1', 'Alice Updated', ['grp_1', 'grp_2']);
    assert.strictEqual(state.currentUser.displayName, 'Alice Updated');
    assert.strictEqual(state.users.get('uid_1').displayName, 'Alice Updated');
    assert.strictEqual(state.members.get('grp_1/uid_1').displayName, 'Alice Updated');
    assert.strictEqual(state.members.get('grp_2/shadow_claimed').displayName, 'Alice Updated');
    assert.strictEqual(state.members.get('grp_2/removed_member').displayName, 'Alice');
  });

  await runTest('checkLogoutSafety blocks logout when queue has PENDING or FAILED items', async () => {
    const dbClient = createLightweightSqliteDb();
    initDatabase(dbClient);
    const repo = queueRepository(dbClient);
    const { firebaseDeps } = createFirebaseTestDouble();
    const svc = createAuthService(firebaseDeps);

    assert.deepStrictEqual(svc.checkLogoutSafety(repo), {
      canLogoutDirectly: true,
      pendingCount: 0,
      failedCount: 0,
    });

    repo.enqueuePendingExpense({
      id: 'exp_1',
      groupId: 'grp_1',
      description: 'Coffee',
      amountPaise: 25000,
    });

    assert.deepStrictEqual(svc.checkLogoutSafety(repo), {
      canLogoutDirectly: false,
      pendingCount: 1,
      failedCount: 0,
    });

    const items = dbClient.getAllSync('SELECT * FROM sync_queue');
    repo.markQueueItemStatus(items[0].id, 'FAILED', 'Network timeout');
    assert.deepStrictEqual(svc.checkLogoutSafety(repo), {
      canLogoutDirectly: false,
      pendingCount: 0,
      failedCount: 1,
    });
  });

  await runTest('logoutUser({ forceDiscard: false }) throws UnsyncedDataError and preserves local SQLite + auth', async () => {
    const dbClient = createLightweightSqliteDb();
    initDatabase(dbClient);
    dbClient._seed('groups', { id: 'grp_1', name: 'Trip' });
    const repo = queueRepository(dbClient);
    repo.enqueuePendingExpense({
      id: 'exp_1',
      groupId: 'grp_1',
      description: 'Cab',
      amountPaise: 50000,
    });

    const { state, firebaseDeps } = createFirebaseTestDouble();
    const svc = createAuthService(firebaseDeps);

    await assert.rejects(
      () => svc.logoutUser({ forceDiscard: false, queueRepo: repo, dbClient }),
      (err) => err instanceof UnsyncedDataError && err.pendingCount === 1 && err.failedCount === 0
    );

    assert.strictEqual(state.signOutCalls, 0);
    assert.strictEqual(dbClient.getAllSync('SELECT * FROM groups').length, 1);
    assert.strictEqual(dbClient.getAllSync('SELECT * FROM sync_queue').length, 1);
  });

  await runTest('logoutUser flushes before logout when flushBeforeLogout clears queue, and forceDiscard wipes SQLite & calls signOut', async () => {
    const dbClient = createLightweightSqliteDb();
    initDatabase(dbClient);
    dbClient._seed('groups', { id: 'grp_1', name: 'Trip' });
    const repo = queueRepository(dbClient);
    repo.enqueuePendingExpense({
      id: 'exp_1',
      groupId: 'grp_1',
      description: 'Dinner',
      amountPaise: 90000,
    });

    const { state, firebaseDeps } = createFirebaseTestDouble();
    const svc = createAuthService(firebaseDeps);

    // Flush fails to clear queue -> throws UnsyncedDataError
    await assert.rejects(
      () =>
        svc.logoutUser({
          forceDiscard: false,
          queueRepo: repo,
          dbClient,
          flushBeforeLogout: async () => {
            throw new Error('Still offline');
          },
        }),
      UnsyncedDataError
    );
    assert.strictEqual(state.signOutCalls, 0);

    // Force discard -> wipes SQLite and signs out
    await svc.logoutUser({ forceDiscard: true, queueRepo: repo, dbClient });
    assert.strictEqual(state.signOutCalls, 1);
    assert.strictEqual(dbClient.getAllSync('SELECT * FROM groups').length, 0);
    assert.strictEqual(dbClient.getAllSync('SELECT * FROM sync_queue').length, 0);

    // Re-seed and test successful flushBeforeLogout
    dbClient._seed('groups', { id: 'grp_2', name: 'Dinner Club' });
    repo.enqueuePendingExpense({
      id: 'exp_2',
      groupId: 'grp_2',
      description: 'Snacks',
      amountPaise: 15000,
    });
    await svc.logoutUser({
      forceDiscard: false,
      queueRepo: repo,
      dbClient,
      flushBeforeLogout: async () => {
        repo.markExpenseSynced('exp_2');
      },
    });
    assert.strictEqual(state.signOutCalls, 2);
    assert.strictEqual(dbClient.getAllSync('SELECT * FROM groups').length, 0);
  });

  await runTest('NetworkContext reachability checker transitions isOnline cleanly on probe success, failure, timeout, and manual hooks without native modules', async () => {
    const networkSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'context', 'NetworkContext.js'),
      'utf8'
    );
    assert.strictEqual(networkSrc.includes('expo-network'), false);
    assert.strictEqual(networkSrc.includes('netinfo'), false);
    assert.strictEqual(typeof NetworkProvider, 'function');
    assert.strictEqual(typeof useNetwork, 'function');

    let probeResult = true;
    const checker = createReachabilityChecker({
      timeoutMs: 50,
      probeFn: async ({ signal }) => {
        if (probeResult === 'hang') {
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('Aborted')));
          });
        }
        if (probeResult instanceof Error) {
          throw probeResult;
        }
        return probeResult;
      },
    });

    assert.strictEqual(checker.getState().isOnline, true);
    assert.strictEqual(checker.getState().lastCheckedAt, null);

    probeResult = new Error('Network down');
    const offlineResult = await checker.checkReachability();
    assert.strictEqual(offlineResult, false);
    assert.strictEqual(checker.getState().isOnline, false);
    assert.notStrictEqual(checker.getState().lastCheckedAt, null);

    probeResult = true;
    const onlineResult = await checker.checkReachability();
    assert.strictEqual(onlineResult, true);
    assert.strictEqual(checker.getState().isOnline, true);

    probeResult = 'hang';
    const timeoutResult = await checker.checkReachability();
    assert.strictEqual(timeoutResult, false);
    assert.strictEqual(checker.getState().isOnline, false);

    checker.reportNetworkSuccess();
    assert.strictEqual(checker.getState().isOnline, true);

    checker.reportNetworkFailure();
    assert.strictEqual(checker.getState().isOnline, false);
  });

  await runTest('defaultFetchProbe and interpretProbeOutcome handle status 0, 199, 204, 404, 500 consistently', async () => {
    assert.strictEqual(interpretProbeOutcome({ status: 0, ok: false }), false);
    assert.strictEqual(interpretProbeOutcome({ status: 0 }), false);
    assert.strictEqual(interpretProbeOutcome({ status: 199, ok: false }), false);
    assert.strictEqual(interpretProbeOutcome({ status: 204, ok: true }), true);
    assert.strictEqual(interpretProbeOutcome({ status: 404, ok: false }), true);
    assert.strictEqual(interpretProbeOutcome({ status: 500, ok: false }), false);
    assert.strictEqual(interpretProbeOutcome({ ok: true }), true);
    assert.strictEqual(interpretProbeOutcome({ ok: false }), false);
    assert.strictEqual(interpretProbeOutcome(null), false);

    const prevFetch = globalThis.fetch;
    try {
      let nextMockResponse = { status: 0, ok: false };
      globalThis.fetch = async () => nextMockResponse;

      assert.strictEqual(await defaultFetchProbe({ url: 'https://example.com' }), false);

      nextMockResponse = { status: 204, ok: true };
      assert.strictEqual(await defaultFetchProbe({ url: 'https://example.com' }), true);

      nextMockResponse = { status: 404, ok: false };
      assert.strictEqual(await defaultFetchProbe({ url: 'https://example.com' }), true);

      nextMockResponse = { status: 500, ok: false };
      assert.strictEqual(await defaultFetchProbe({ url: 'https://example.com' }), false);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  await runTest('NetworkProvider maintains stable callback identities across state transitions', async () => {
    const dispatcherSlot = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher;
    const prevDispatcher = dispatcherSlot.current;

    const hookStates = [];
    const hookRefs = [];
    const hookMemos = [];
    const hookCallbacks = [];
    const pendingEffects = [];
    let stateIdx = 0;
    let refIdx = 0;
    let memoIdx = 0;
    let cbIdx = 0;
    let latestElement = null;

    function depsChanged(prevDeps, nextDeps) {
      if (!prevDeps || !nextDeps || prevDeps.length !== nextDeps.length) return true;
      for (let i = 0; i < prevDeps.length; i += 1) {
        if (!Object.is(prevDeps[i], nextDeps[i])) return true;
      }
      return false;
    }

    const hookDispatcher = {
      useState(initial) {
        const idx = stateIdx++;
        if (!(idx in hookStates)) {
          hookStates[idx] = typeof initial === 'function' ? initial() : initial;
        }
        const setState = (updater) => {
          hookStates[idx] = typeof updater === 'function' ? updater(hookStates[idx]) : updater;
        };
        return [hookStates[idx], setState];
      },
      useRef(initial) {
        const idx = refIdx++;
        if (!(idx in hookRefs)) {
          hookRefs[idx] = { current: initial };
        }
        return hookRefs[idx];
      },
      useMemo(factory, deps) {
        const idx = memoIdx++;
        const prev = hookMemos[idx];
        if (!prev || depsChanged(prev.deps, deps)) {
          hookMemos[idx] = { value: factory(), deps };
        }
        return hookMemos[idx].value;
      },
      useCallback(fn, deps) {
        const idx = cbIdx++;
        const prev = hookCallbacks[idx];
        if (!prev || depsChanged(prev.deps, deps)) {
          hookCallbacks[idx] = { fn, deps };
        }
        return hookCallbacks[idx].fn;
      },
      useEffect(effectFn) {
        pendingEffects.push(effectFn);
      },
      useContext(ctx) {
        return ctx._currentValue;
      },
    };

    let probeOutcome = { status: 204, ok: true };
    const renderProvider = () => {
      stateIdx = 0;
      refIdx = 0;
      memoIdx = 0;
      cbIdx = 0;
      dispatcherSlot.current = hookDispatcher;
      latestElement = NetworkProvider({
        children: null,
        probeFn: async () => probeOutcome,
      });
      return latestElement.props.value;
    };

    let cleanupEffect = null;
    try {
      const firstValue = renderProvider();
      while (pendingEffects.length > 0) {
        const effect = pendingEffects.shift();
        const cleanup = effect();
        if (typeof cleanup === 'function') cleanupEffect = cleanup;
      }
      await firstValue.checkReachability();
      const afterProbeValue = renderProvider();

      assert.strictEqual(afterProbeValue.isOnline, true);
      assert.notStrictEqual(afterProbeValue.lastCheckedAt, null);
      assert.strictEqual(afterProbeValue.checkReachability, firstValue.checkReachability);
      assert.strictEqual(afterProbeValue.reportNetworkFailure, firstValue.reportNetworkFailure);
      assert.strictEqual(afterProbeValue.reportNetworkSuccess, firstValue.reportNetworkSuccess);

      afterProbeValue.reportNetworkFailure();
      const afterFailureValue = renderProvider();
      assert.strictEqual(afterFailureValue.isOnline, false);
      assert.strictEqual(afterFailureValue.checkReachability, firstValue.checkReachability);
      assert.strictEqual(afterFailureValue.reportNetworkFailure, firstValue.reportNetworkFailure);
      assert.strictEqual(afterFailureValue.reportNetworkSuccess, firstValue.reportNetworkSuccess);

      probeOutcome = { status: 0, ok: false };
      await afterFailureValue.checkReachability();
      const afterStatusZeroValue = renderProvider();
      assert.strictEqual(afterStatusZeroValue.isOnline, false);
      assert.strictEqual(afterStatusZeroValue.checkReachability, firstValue.checkReachability);
    } finally {
      if (cleanupEffect) cleanupEffect();
      dispatcherSlot.current = prevDispatcher;
    }
  });

  await runTest('ThemeContext exposes DARK_THEME, SPACING, and TYPOGRAPHY', async () => {
    assert.strictEqual(typeof ThemeProvider, 'function');
    assert.strictEqual(typeof useTheme, 'function');
    assert.ok(ThemeContext);
    assert.strictEqual(DARK_THEME.bg, '#0B0F17');
    assert.strictEqual(SPACING.lg, 16);
    assert.strictEqual(TYPOGRAPHY.sizes.md, 15);
  });

  await runTest('Redux store and slices manage auth, groups, members, expenses, settlements, sync status, and resetAllState', async () => {
    const testStore = createAppStore();
    assert.ok(store.getState());

    testStore.dispatch(setAuthLoading(true));
    assert.strictEqual(testStore.getState().auth.loading, true);

    testStore.dispatch(setAuthUser({ uid: 'u1', email: 'a@b.com', displayName: 'Alice' }));
    assert.strictEqual(testStore.getState().auth.isAuthenticated, true);
    assert.strictEqual(testStore.getState().auth.loading, false);

    testStore.dispatch(updateDisplayNameLocal('Alice B.'));
    assert.strictEqual(testStore.getState().auth.user.displayName, 'Alice B.');

    testStore.dispatch(setAuthError('Invalid credentials'));
    assert.strictEqual(testStore.getState().auth.error, 'Invalid credentials');

    testStore.dispatch(setGroups([{ id: 'g1', name: 'Goa' }]));
    testStore.dispatch(upsertGroup({ id: 'g2', name: 'Flat' }));
    testStore.dispatch(upsertGroup({ id: 'g1', name: 'Goa 2026' }));
    assert.strictEqual(testStore.getState().groups.items.length, 2);
    assert.strictEqual(
      testStore.getState().groups.items.find((g) => g.id === 'g1').name,
      'Goa 2026'
    );

    testStore.dispatch(setActiveGroupId('g1'));
    testStore.dispatch(setGroupMembers({ groupId: 'g1', members: [{ id: 'm1', displayName: 'Alice' }] }));
    assert.strictEqual(testStore.getState().groups.activeGroupId, 'g1');
    assert.strictEqual(testStore.getState().groups.membersByGroupId.g1.length, 1);

    testStore.dispatch(setGroupExpenses({ groupId: 'g1', expenses: [{ id: 'e1', amountPaise: 1000 }] }));
    testStore.dispatch(upsertExpenseLocal({ groupId: 'g1', expense: { id: 'e2', amountPaise: 2000 } }));
    testStore.dispatch(
      appendExpensePage({
        groupId: 'g1',
        expenses: [
          { id: 'e2', amountPaise: 2500 },
          { id: 'e3', amountPaise: 3000 },
        ],
      })
    );
    assert.strictEqual(testStore.getState().ledger.expensesByGroupId.g1.length, 3);
    assert.strictEqual(
      testStore.getState().ledger.expensesByGroupId.g1.find((e) => e.id === 'e2').amountPaise,
      2500
    );

    testStore.dispatch(setGroupSettlements({ groupId: 'g1', settlements: [{ id: 's1', amountPaise: 500 }] }));
    testStore.dispatch(upsertSettlementLocal({ groupId: 'g1', settlement: { id: 's2', amountPaise: 700 } }));
    assert.strictEqual(testStore.getState().ledger.settlementsByGroupId.g1.length, 2);

    testStore.dispatch(setSyncStatus({ status: 'SYNCING', pendingCount: 2, failedCount: 1 }));
    assert.strictEqual(testStore.getState().sync.status, 'SYNCING');
    assert.strictEqual(testStore.getState().sync.pendingCount, 2);

    testStore.dispatch(removeGroup('g1'));
    assert.strictEqual(testStore.getState().groups.activeGroupId, null);
    assert.strictEqual(testStore.getState().groups.items.length, 1);
    assert.strictEqual(testStore.getState().ledger.expensesByGroupId.g1, undefined);
    assert.strictEqual(testStore.getState().ledger.settlementsByGroupId.g1, undefined);

    resetAllState(testStore.dispatch);
    assert.strictEqual(testStore.getState().auth.isAuthenticated, false);
    assert.strictEqual(testStore.getState().auth.user, null);
    assert.strictEqual(testStore.getState().groups.items.length, 0);
    assert.deepStrictEqual(testStore.getState().ledger.expensesByGroupId, {});
    assert.deepStrictEqual(testStore.getState().ledger.settlementsByGroupId, {});
    assert.strictEqual(testStore.getState().sync.status, 'IDLE');
    assert.strictEqual(testStore.getState().sync.pendingCount, 0);

    // Individual clear actions are also exported and callable
    testStore.dispatch(clearAuthState());
    testStore.dispatch(clearGroupsState());
    testStore.dispatch(clearLedgerState());
    testStore.dispatch(clearSyncState());
  });

  await runTest('isConnectivityError and formatMutationError classify transient offline errors accurately', async () => {
    assert.strictEqual(isConnectivityError(null), false);
    assert.strictEqual(isConnectivityError(undefined), false);

    const unavailableErr = new Error('The service is currently unavailable.');
    unavailableErr.code = 'unavailable';
    assert.strictEqual(isConnectivityError(unavailableErr), true);

    const networkCodeErr = new Error('Auth request failed');
    networkCodeErr.code = 'auth/network-request-failed';
    assert.strictEqual(isConnectivityError(networkCodeErr), true);

    assert.strictEqual(isConnectivityError(new Error('Failed to get document because the client is offline.')), true);
    assert.strictEqual(isConnectivityError(new Error('TypeError: Failed to fetch')), true);
    assert.strictEqual(isConnectivityError(new Error('Network error occurred')), true);
    assert.strictEqual(isConnectivityError(new Error('Request timeout after 4000ms')), true);

    const permErr = new Error('Missing or insufficient permissions.');
    permErr.code = 'permission-denied';
    assert.strictEqual(isConnectivityError(permErr), false);
    assert.strictEqual(isConnectivityError(new Error('Version conflict detected')), false);

    assert.strictEqual(
      formatMutationError(unavailableErr, 'Connection lost. Saved offline.'),
      'Connection lost. Saved offline.'
    );
    assert.strictEqual(
      formatMutationError(permErr, 'Connection lost. Saved offline.'),
      'Missing or insufficient permissions.'
    );
  });

  await runTest('firebase.js preserves EXPO_PUBLIC_FIREBASE_* values after babel-preset-expo production transform', async () => {
    const firebasePath = path.resolve(__dirname, '../src/services/firebase.js');
    const source = fs.readFileSync(firebasePath, 'utf8');
    const envKeys = [
      'EXPO_PUBLIC_FIREBASE_API_KEY',
      'EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN',
      'EXPO_PUBLIC_FIREBASE_PROJECT_ID',
      'EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET',
      'EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
      'EXPO_PUBLIC_FIREBASE_APP_ID',
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
    }

    try {
      process.env.EXPO_PUBLIC_FIREBASE_API_KEY = 'AIzaSyTestInlineKey';
      process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN = 'letsplit-test.firebaseapp.com';
      process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = 'letsplit-test';
      process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET = 'letsplit-test.firebasestorage.app';
      process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID = '1234567890';
      process.env.EXPO_PUBLIC_FIREBASE_APP_ID = '1:1234567890:web:abcdef123456';

      const transformed = babel.transformSync(source, {
        filename: firebasePath,
        cwd: path.resolve(__dirname, '..'),
        caller: {
          name: 'metro',
          bundler: 'metro',
          platform: 'android',
          isDev: false,
        },
      });

      const sandboxModule = { exports: {} };
      const sandbox = {
        module: sandboxModule,
        exports: sandboxModule.exports,
        process: { env: { NODE_ENV: 'production' } },
        require: (id) => {
          throw new Error(`Unexpected runtime require during config read: ${id}`);
        },
      };
      vm.runInNewContext(transformed.code, sandbox);

      const config = sandboxModule.exports.getFirebaseConfig();
      assert.strictEqual(config.apiKey, 'AIzaSyTestInlineKey');
      assert.strictEqual(config.authDomain, 'letsplit-test.firebaseapp.com');
      assert.strictEqual(config.projectId, 'letsplit-test');
      assert.strictEqual(config.storageBucket, 'letsplit-test.firebasestorage.app');
      assert.strictEqual(config.messagingSenderId, '1234567890');
      assert.strictEqual(config.appId, '1:1234567890:web:abcdef123456');
      assert.strictEqual(sandboxModule.exports.isFirebaseConfigured(), true);
    } finally {
      for (const key of envKeys) {
        if (savedEnv[key] !== undefined) {
          process.env[key] = savedEnv[key];
        } else {
          delete process.env[key];
        }
      }
    }
  });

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
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
