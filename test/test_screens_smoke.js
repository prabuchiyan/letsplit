const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  EXPENSE_CATEGORIES,
  FILTER_CATEGORIES,
  normalizeGroupForRedux,
  normalizeMemberForRedux,
  findMemberForUid,
  isGroupAdminForUid,
  getRemovedMemberSet,
  isExpenseLocked,
  isSettlementLocked,
  computeUserDashboardStats,
} = require('../src/screens/shared/groupHelpers');

function runTest(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

runTest('All 14 LetSplit screen files and navigation files exist', () => {
  const root = path.resolve(__dirname, '..');
  const expectedFiles = [
    'src/screens/main/DashboardScreen.js',
    'src/screens/main/GroupsScreen.js',
    'src/screens/main/ActivityScreen.js',
    'src/screens/main/ProfileScreen.js',
    'src/screens/groups/CreateGroupScreen.js',
    'src/screens/groups/JoinGroupScreen.js',
    'src/screens/groups/GroupDetailScreen.js',
    'src/screens/groups/GroupMembersScreen.js',
    'src/screens/groups/GroupSettingsScreen.js',
    'src/screens/balances/GroupBalancesScreen.js',
    'src/screens/expenses/AddEditExpenseScreen.js',
    'src/screens/expenses/ExpenseDetailScreen.js',
    'src/screens/settlements/RecordSettlementScreen.js',
    'src/screens/profile/CsvExportScreen.js',
    'src/navigation/MainTabs.js',
    'src/navigation/RootNavigator.js',
  ];

  for (const relPath of expectedFiles) {
    const absPath = path.join(root, relPath);
    assert.ok(fs.existsSync(absPath), `Missing file: ${relPath}`);
    const content = fs.readFileSync(absPath, 'utf8');
    assert.ok(content.length > 100, `File unexpectedly empty: ${relPath}`);
  }

  const rootNavContent = fs.readFileSync(
    path.join(root, 'src/navigation/RootNavigator.js'),
    'utf8'
  );
  const expectedRoutes = [
    'MainTabs',
    'CreateGroup',
    'JoinGroup',
    'GroupDetail',
    'GroupMembers',
    'GroupSettings',
    'GroupBalances',
    'AddEditExpense',
    'ExpenseDetail',
    'RecordSettlement',
    'CsvExport',
  ];
  for (const routeName of expectedRoutes) {
    assert.ok(
      rootNavContent.includes(`name="${routeName}"`),
      `RootNavigator missing route: ${routeName}`
    );
  }
  assert.ok(rootNavContent.includes('key="app"'), 'RootNavigator missing key="app"');
  assert.ok(rootNavContent.includes('key="auth"'), 'RootNavigator missing key="auth"');
});

runTest('EXPENSE_CATEGORIES and FILTER_CATEGORIES match expected INR categories', () => {
  assert.deepStrictEqual(EXPENSE_CATEGORIES, [
    'Food',
    'Travel',
    'Groceries',
    'Utilities',
    'Stay',
    'Other',
  ]);
  assert.deepStrictEqual(FILTER_CATEGORIES, [
    'All',
    'Food',
    'Travel',
    'Groceries',
    'Utilities',
    'Stay',
    'Other',
  ]);
});

runTest('findMemberForUid and isGroupAdminForUid handle claimed guests and SQLite cache hydration', () => {
  const members = [
    { id: 'guest_99', userId: 'uid_alice', role: 'MEMBER', status: 'ACTIVE', type: 'REGISTERED' },
    { id: 'uid_bob', userId: 'uid_bob', role: 'ADMIN', status: 'ACTIVE', type: 'REGISTERED' },
  ];

  const aliceMember = findMemberForUid(members, 'uid_alice');
  assert.strictEqual(aliceMember.id, 'guest_99');

  // Group hydrated from SQLite may omit adminUserIds; role === 'ADMIN' on member must still grant admin.
  const sqliteHydratedGroup = { id: 'g1', status: 'ACTIVE' };
  assert.strictEqual(isGroupAdminForUid(sqliteHydratedGroup, members, 'uid_bob'), true);
  assert.strictEqual(isGroupAdminForUid(sqliteHydratedGroup, members, 'uid_alice'), false);
});

runTest('computeUserDashboardStats counts active separately while including archived & PENDING balances', () => {
  const stats = computeUserDashboardStats({
    currentUid: 'uid_me',
    groups: [
      { id: 'g_active', name: 'Goa', status: 'ACTIVE' },
      { id: 'g_arch', name: 'Old Trip', status: 'ARCHIVED' },
    ],
    membersByGroupId: {
      g_active: [
        { id: 'guest_claimed', userId: 'uid_me', status: 'ACTIVE', type: 'REGISTERED' },
        { id: 'uid_peer', userId: 'uid_peer', status: 'ACTIVE', type: 'REGISTERED' },
      ],
      g_arch: [
        { id: 'uid_me', userId: 'uid_me', status: 'ACTIVE', type: 'REGISTERED' },
        { id: 'uid_peer', userId: 'uid_peer', status: 'ACTIVE', type: 'REGISTERED' },
      ],
    },
    expensesByGroupId: {
      g_active: [
        {
          id: 'e1',
          amountPaise: 10000,
          paidByMemberId: 'guest_claimed',
          splits: { guest_claimed: 5000, uid_peer: 5000 },
          syncStatus: 'PENDING',
          deletedAt: null,
        },
      ],
      g_arch: [
        {
          id: 'e2',
          amountPaise: 6000,
          paidByMemberId: 'uid_peer',
          splits: { uid_me: 3000, uid_peer: 3000 },
          syncStatus: 'SYNCED',
          deletedAt: null,
        },
      ],
    },
    settlementsByGroupId: {},
  });

  assert.strictEqual(stats.activeGroupCount, 1);
  assert.strictEqual(stats.archivedGroupCount, 1);
  assert.strictEqual(stats.totalGroupExpensesPaise, 16000);
  assert.strictEqual(stats.owedToYouPaise, 5000);
  assert.strictEqual(stats.youOwePaise, 3000);
  assert.strictEqual(stats.overallNetPaise, 2000);
});

runTest('isExpenseLocked and isSettlementLocked detect removed member references', () => {
  const group = { id: 'g1', removedMemberIds: ['m_removed'] };
  const members = [{ id: 'm_active', status: 'ACTIVE' }];
  const removedSet = getRemovedMemberSet(group, members);

  assert.strictEqual(
    isExpenseLocked(
      {
        paidByMemberId: 'm_active',
        participantMemberIds: ['m_active', 'm_removed'],
        splits: { m_active: 500, m_removed: 500 },
      },
      removedSet
    ),
    true
  );
  assert.strictEqual(
    isExpenseLocked(
      {
        paidByMemberId: 'm_active',
        participantMemberIds: ['m_active'],
        splits: { m_active: 500 },
      },
      removedSet
    ),
    false
  );
  assert.strictEqual(
    isSettlementLocked({ fromMemberId: 'm_removed', toMemberId: 'm_active' }, removedSet),
    true
  );
});

runTest('normalizeGroupForRedux and normalizeMemberForRedux strip FieldValue sentinels for Redux RTK', () => {
  const { isPlain } = require('@reduxjs/toolkit');
  const { createAppStore } = require('../src/redux/store');
  const { upsertGroup, setGroupMembers } = require('../src/redux/slices/groupsSlice');

  class FakeFieldValue {
    constructor(type) {
      this._methodName = type;
    }
  }
  const sentinel = new FakeFieldValue('serverTimestamp');
  const fallbackIso = '2026-12-02T16:10:00.000Z';

  const normalizedGroup = normalizeGroupForRedux(
    {
      id: 'g_new',
      name: 'Trip',
      status: 'ACTIVE',
      memberUserIds: ['u1'],
      adminUserIds: ['u1'],
      removedMemberIds: [],
      createdAt: sentinel,
      updatedAt: sentinel,
    },
    fallbackIso
  );

  const normalizedMember = normalizeMemberForRedux(
    {
      id: 'u1',
      groupId: 'g_new',
      displayName: 'Alice',
      type: 'REGISTERED',
      userId: 'u1',
      role: 'ADMIN',
      status: 'ACTIVE',
      joinedAt: sentinel,
      claimedAt: null,
      updatedAt: sentinel,
    },
    fallbackIso
  );

  assert.strictEqual(normalizedGroup.createdAt, fallbackIso);
  assert.strictEqual(normalizedGroup.updatedAt, fallbackIso);
  assert.strictEqual(normalizedMember.joinedAt, fallbackIso);
  assert.strictEqual(normalizedMember.updatedAt, fallbackIso);
  assert.strictEqual(normalizedMember.claimedAt, null);
  assert.strictEqual(isPlain(normalizedGroup), true);
  assert.strictEqual(isPlain(normalizedMember), true);
  assert.doesNotThrow(() => JSON.stringify({ normalizedGroup, normalizedMember }));

  const consoleErrors = [];
  const origError = console.error;
  console.error = (...args) => consoleErrors.push(args.join(' '));
  try {
    const testStore = createAppStore();
    testStore.dispatch(upsertGroup(normalizedGroup));
    testStore.dispatch(setGroupMembers({ groupId: 'g_new', members: [normalizedMember] }));
  } finally {
    console.error = origError;
  }
  assert.strictEqual(
    consoleErrors.length,
    0,
    `Expected no Redux serializableCheck errors, got: ${consoleErrors.join('; ')}`
  );
});

runTest('GroupDetailScreen preserves pagination depth across reduxExpenses updates', () => {
  const detailSrc = fs.readFileSync(
    path.resolve(__dirname, '..', 'src/screens/groups/GroupDetailScreen.js'),
    'utf8'
  );
  assert.ok(detailSrc.includes('reduxExpensesRef'), 'Expected reduxExpensesRef for stable loader');
  assert.ok(detailSrc.includes('[groupId, queryCategory]'), 'Expected loader deps without reduxExpenses');
  assert.ok(detailSrc.includes('prevLoaderRef'), 'Expected separate reset vs redux refresh tracking');
});

runTest('Final review wave UI contracts are wired across offline discard, cache pruning, connectivity fallback, and polish screens', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  const detailSrc = read('src/screens/expenses/ExpenseDetailScreen.js');
  assert.ok(detailSrc.includes('discardOfflineExpense'));
  assert.ok(detailSrc.includes('Discard Unsynced Expense'));
  assert.ok(detailSrc.includes('getQueueItemForExpense'));

  const bannerSrc = read('src/components/OfflineSyncBanner.js');
  assert.ok(bannerSrc.includes('discardOfflineExpense'));
  assert.ok(bannerSrc.includes('View / Discard'));
  assert.ok(bannerSrc.includes('isCheckingRelevant'));

  const addEditSrc = read('src/screens/expenses/AddEditExpenseScreen.js');
  assert.ok(addEditSrc.includes('hasInitializedSelectionRef'));
  assert.ok(addEditSrc.includes('isConnectivityError'));
  assert.ok(addEditSrc.includes('isOnline: false'));

  const membersSrc = read('src/screens/groups/GroupMembersScreen.js');
  assert.ok(membersSrc.includes('removeGroupCache(groupId, { forceClearQueue: true })'));
  assert.ok(membersSrc.includes('isMountedRef'));

  const settingsSrc = read('src/screens/groups/GroupSettingsScreen.js');
  assert.ok(settingsSrc.includes('removeGroupCache(groupId, { forceClearQueue: true })'));

  const profileSrc = read('src/screens/main/ProfileScreen.js');
  assert.ok(profileSrc.includes('flushBeforeLogout'));
  assert.ok(profileSrc.includes('flushOfflineQueue'));

  const shellSrc = read('src/components/ScreenShell.js');
  assert.ok(shellSrc.includes('typography.sizes?.lg || 20'));

  const dashboardSrc = read('src/screens/main/DashboardScreen.js');
  assert.ok(dashboardSrc.includes('maxHeight: 280'));
});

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

async function runAsyncTest(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

(async () => {
  await runAsyncTest('shareInviteMessage uses navigator.share, clipboard fallback on web, Share.share on native, and GroupMembersScreen wires it', async () => {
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

    const membersSrc = fs.readFileSync(
      path.resolve(__dirname, '..', 'src/screens/groups/GroupMembersScreen.js'),
      'utf8'
    );
    assert.ok(membersSrc.includes('shareInviteMessage'), 'GroupMembersScreen must wire shareInviteMessage');
  });

  runTest('All MaterialCommunityIcons icon names across src resolve cleanly in vector-icons glyphmap', () => {
    const root = path.resolve(__dirname, '..');
    const glyphMap = require('@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json');

    function walkJs(dir) {
      const files = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walkJs(full));
        else if (entry.isFile() && full.endsWith('.js')) files.push(full);
      }
      return files;
    }

    const missing = [];
    for (const file of walkJs(path.join(root, 'src'))) {
      const content = fs.readFileSync(file, 'utf8');
      for (const match of content.matchAll(/<MaterialCommunityIcons\b[\s\S]{0,260}?\bname=(?:\{([^}]+)\}|["']([a-z0-9-]+)["'])/g)) {
        const expr = match[1];
        const lit = match[2];
        if (lit && !(lit in glyphMap)) {
          missing.push(`${path.relative(root, file)}: ${lit}`);
        } else if (expr) {
          for (const strMatch of expr.matchAll(/["']([a-z0-9-]+)["']/g)) {
            if (!(strMatch[1] in glyphMap)) {
              missing.push(`${path.relative(root, file)}: ${strMatch[1]}`);
            }
          }
        }
      }
      for (const match of content.matchAll(/<EmptyState\b[\s\S]{0,260}?\bicon=(?:\{([^}]+)\}|["']([a-z0-9-]+)["'])/g)) {
        const expr = match[1];
        const lit = match[2];
        if (lit && !(lit in glyphMap)) {
          missing.push(`${path.relative(root, file)}: ${lit}`);
        } else if (expr) {
          for (const strMatch of expr.matchAll(/["']([a-z0-9-]+)["']/g)) {
            if (!(strMatch[1] in glyphMap)) {
              missing.push(`${path.relative(root, file)}: ${strMatch[1]}`);
            }
          }
        }
      }
      for (const match of content.matchAll(/\b(?:icon|activeIcon)\s*:\s*["']([a-z0-9-]+)["']/g)) {
        if (!(match[1] in glyphMap)) missing.push(`${path.relative(root, file)}: ${match[1]}`);
      }
    }

    assert.deepStrictEqual(missing, [], `Invalid MaterialCommunityIcons glyph names: ${missing.join(', ')}`);
  });

  runTest('CreateGroup, GroupDetail, GroupMembers, and GroupSettings handle group creation cache, settings fallback, delete/leave detach, and expense CTA label', () => {
    const root = path.resolve(__dirname, '..');
    const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

    const createSrc = read('src/screens/groups/CreateGroupScreen.js');
    assert.ok(createSrc.includes('cacheRepository'), 'CreateGroupScreen must import cacheRepository');
    assert.ok(createSrc.includes('upsertGroups'), 'CreateGroupScreen must cache newly created group to SQLite');
    assert.ok(createSrc.includes('upsertMembers'), 'CreateGroupScreen must cache admin member to SQLite');

    const settingsSrc = read('src/screens/groups/GroupSettingsScreen.js');
    assert.ok(
      settingsSrc.includes('detachGroupSyncListeners'),
      'GroupSettingsScreen must detach active group sync listeners before deleting a group'
    );
    assert.ok(
      settingsSrc.includes('isLeavingGroup'),
      'GroupSettingsScreen must guard delete transition against Group unavailable flash'
    );
    assert.ok(
      settingsSrc.includes('Back to Groups') && settingsSrc.includes('<EmptyState'),
      'GroupSettingsScreen must render EmptyState with Back to Groups recovery CTA when group is unavailable'
    );

    const membersUiSrc = read('src/screens/groups/GroupMembersScreen.js');
    assert.ok(
      membersUiSrc.includes('detachGroupSyncListeners'),
      'GroupMembersScreen must detach active group sync listeners before leaving a group'
    );

    const detailSrc = read('src/screens/groups/GroupDetailScreen.js');
    assert.ok(
      !/name=["']plus["'][\s\S]{0,220}\+\s*Expense/.test(detailSrc),
      'GroupDetailScreen add-expense button must not duplicate the + icon with "+ Expense" text'
    );
  });
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
