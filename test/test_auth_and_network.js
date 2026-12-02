const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { initDatabase, clearAllLocalData } = require('../src/database/init');
const { queueRepository } = require('../src/database/queueRepository');
const { DARK_THEME, SPACING, TYPOGRAPHY } = require('../src/theme/tokens');

const {
  getFirebaseClients,
  isFirebaseConfigured,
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
  await runTest('firebase.js does not throw when env vars are absent and reports unconfigured', () => {
    const prevEnv = {
      apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
      projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
      appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
    };
    delete process.env.EXPO_PUBLIC_FIREBASE_API_KEY;
    delete process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
    delete process.env.EXPO_PUBLIC_FIREBASE_APP_ID;

    try {
      assert.strictEqual(isFirebaseConfigured(), false);
      const clients = getFirebaseClients();
      assert.deepStrictEqual(clients, { app: null, auth: null, db: null });

      process.env.EXPO_PUBLIC_FIREBASE_API_KEY = 'test-key';
      process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = 'test-project';
      process.env.EXPO_PUBLIC_FIREBASE_APP_ID = '1:123:web:abc';
      assert.strictEqual(isFirebaseConfigured(), true);
    } finally {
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
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
