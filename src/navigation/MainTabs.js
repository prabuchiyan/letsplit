const React = require('react');
const { View, Text, Pressable, BackHandler, StyleSheet } = require('react-native');
const { useSafeAreaInsets } = require('react-native-safe-area-context');
const { useFocusEffect } = require('@react-navigation/native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../context/ThemeContext');
const { useNetwork } = require('../context/NetworkContext');
const ScreenShell = require('../components/ScreenShell');
const EmptyState = require('../components/EmptyState');
const ConfirmModal = require('../components/ConfirmModal');
const BalanceText = require('../components/BalanceText');
const { checkLogoutSafety, logoutUser } = require('../services/authService');
const { resetAllState } = require('../redux/store');

const TAB_CONFIG = [
  {
    key: 'Dashboard',
    label: 'Dashboard',
    icon: 'view-dashboard-outline',
    activeIcon: 'view-dashboard',
  },
  {
    key: 'Groups',
    label: 'Groups',
    icon: 'account-group-outline',
    activeIcon: 'account-group',
  },
  {
    key: 'Activity',
    label: 'Activity',
    icon: 'history',
    activeIcon: 'history',
  },
  {
    key: 'Profile',
    label: 'Profile',
    icon: 'account-circle-outline',
    activeIcon: 'account-circle',
  },
];

function DashboardPlaceholder() {
  const { colors, spacing, typography } = useTheme();
  const user = useSelector((state) => state.auth?.user);
  const groups = useSelector((state) => state.groups?.items || []);
  const activeCount = groups.filter((g) => g.status === 'ACTIVE').length;

  return (
    <ScreenShell
      title="Dashboard"
      subtitle={`Welcome, ${user?.displayName || user?.email || 'Member'}`}
      showBack={false}
      edges={['top', 'left', 'right']}
    >
      <View
        style={[
          styles.summaryCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.lg,
            marginBottom: spacing.md,
          },
        ]}
      >
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.medium,
            fontSize: typography.caption.fontSize,
          }}
        >
          Overall Net Balance (INR)
        </Text>
        <BalanceText paise={0} variant="h1" style={{ marginTop: spacing.xs }} />
        <Text
          style={{
            color: colors.textMuted,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.sizes.xs,
            marginTop: spacing.xs,
          }}
        >
          {activeCount} active group{activeCount === 1 ? '' : 's'} synced
        </Text>
      </View>

      <EmptyState
        icon="view-dashboard-outline"
        title="Dashboard Overview"
        description="Group summaries, balances, and quick expense actions will appear here."
      />
    </ScreenShell>
  );
}

function GroupsPlaceholder() {
  return (
    <ScreenShell
      title="Groups"
      subtitle="Shared INR ledgers"
      showBack={false}
      edges={['top', 'left', 'right']}
    >
      <EmptyState
        icon="account-group-outline"
        title="No groups displayed yet"
        description="Create a group or join with an invite code to track shared expenses."
      />
    </ScreenShell>
  );
}

function ActivityPlaceholder() {
  return (
    <ScreenShell
      title="Activity"
      subtitle="Recent expenses & settlements"
      showBack={false}
      edges={['top', 'left', 'right']}
    >
      <EmptyState
        icon="history"
        title="No recent activity"
        description="Synced expenses, pending offline entries, and settlements will appear here."
      />
    </ScreenShell>
  );
}

function ProfilePlaceholder() {
  const { colors, spacing, typography } = useTheme();
  const { isOnline } = useNetwork();
  const dispatch = useDispatch();
  const user = useSelector((state) => state.auth?.user);

  const [confirmVisible, setConfirmVisible] = React.useState(false);
  const [unsyncedCounts, setUnsyncedCounts] = React.useState({
    pendingCount: 0,
    failedCount: 0,
  });
  const [loggingOut, setLoggingOut] = React.useState(false);
  const [logoutError, setLogoutError] = React.useState(null);

  const handleRequestLogout = React.useCallback(() => {
    setLogoutError(null);
    try {
      const safety = checkLogoutSafety();
      setUnsyncedCounts({
        pendingCount: safety.pendingCount,
        failedCount: safety.failedCount,
      });
    } catch (_err) {
      setUnsyncedCounts({ pendingCount: 0, failedCount: 0 });
    }
    setConfirmVisible(true);
  }, []);

  const handleConfirmLogout = React.useCallback(async () => {
    setLoggingOut(true);
    setLogoutError(null);
    try {
      const hasUnsynced =
        unsyncedCounts.pendingCount > 0 || unsyncedCounts.failedCount > 0;
      await logoutUser({ forceDiscard: hasUnsynced });
      resetAllState(dispatch);
      setConfirmVisible(false);
    } catch (err) {
      setLogoutError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoggingOut(false);
    }
  }, [unsyncedCounts, dispatch]);

  const hasUnsynced =
    unsyncedCounts.pendingCount > 0 || unsyncedCounts.failedCount > 0;

  return (
    <ScreenShell
      title="Profile"
      subtitle="Account & preferences"
      showBack={false}
      edges={['top', 'left', 'right']}
      error={logoutError}
    >
      <View
        style={[
          styles.summaryCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.lg,
            marginBottom: spacing.md,
          },
        ]}
      >
        <Text
          style={{
            color: colors.textPrimary,
            fontFamily: typography.fontFamily.headingSemiBold,
            fontSize: typography.h3.fontSize,
          }}
        >
          {user?.displayName || 'LetSplit Member'}
        </Text>
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.caption.fontSize,
            marginTop: spacing.xs,
          }}
        >
          {user?.email || 'Signed in'}
        </Text>
        <View style={[styles.metaRow, { marginTop: spacing.md }]}>
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            Currency: INR (₹)
          </Text>
          <Text
            style={{
              color: isOnline ? colors.success : colors.warning,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.sizes.xs,
            }}
          >
            {isOnline ? 'Online' : 'Offline'}
          </Text>
        </View>
      </View>

      <Pressable
        onPress={handleRequestLogout}
        style={({ pressed }) => [
          styles.logoutBtn,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.danger,
            opacity: pressed ? 0.8 : 1,
          },
        ]}
      >
        <MaterialCommunityIcons name="logout" size={18} color={colors.danger} />
        <Text
          style={{
            color: colors.danger,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.body.fontSize,
          }}
        >
          Log Out
        </Text>
      </Pressable>

      <ConfirmModal
        visible={confirmVisible}
        destructive
        loading={loggingOut}
        title={hasUnsynced ? 'Discard unsynced changes?' : 'Log out of LetSplit?'}
        message={
          hasUnsynced
            ? `You have ${unsyncedCounts.pendingCount} pending and ${unsyncedCounts.failedCount} failed offline expense(s). Logging out now will permanently discard unsynced local data.`
            : 'Logging out will clear cached local group data from this device.'
        }
        confirmLabel={hasUnsynced ? 'Discard & Log Out' : 'Log Out'}
        onCancel={() => setConfirmVisible(false)}
        onConfirm={handleConfirmLogout}
      />
    </ScreenShell>
  );
}

/**
 * Pure-JS bottom tab bar container inside NativeStack (zero external bottom-tabs dependency).
 * Handles Android hardware Back to return from secondary tabs to Dashboard before exit.
 */
function MainTabs({ navigation, route, tabScreens }) {
  const { colors, typography } = useTheme();
  const insets = useSafeAreaInsets();
  const requestedTab = route?.params?.tab || route?.params?.initialTab;
  const [activeTab, setActiveTab] = React.useState(
    TAB_CONFIG.some((t) => t.key === requestedTab) ? requestedTab : 'Dashboard'
  );

  React.useEffect(() => {
    if (requestedTab && TAB_CONFIG.some((t) => t.key === requestedTab)) {
      setActiveTab(requestedTab);
    }
  }, [requestedTab]);

  useFocusEffect(
    React.useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        if (activeTab !== 'Dashboard') {
          setActiveTab('Dashboard');
          return true;
        }
        return false;
      });
      return () => subscription.remove();
    }, [activeTab])
  );

  const screensMap = React.useMemo(
    () => ({
      Dashboard: DashboardPlaceholder,
      Groups: GroupsPlaceholder,
      Activity: ActivityPlaceholder,
      Profile: ProfilePlaceholder,
      ...(tabScreens || {}),
    }),
    [tabScreens]
  );

  const ActiveComponent = screensMap[activeTab] || DashboardPlaceholder;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <View style={styles.content}>
        <ActiveComponent
          navigation={navigation}
          route={route}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
        />
      </View>

      <View
        style={[
          styles.tabBar,
          {
            backgroundColor: colors.cardBg,
            borderTopColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 8),
          },
        ]}
      >
        {TAB_CONFIG.map((tab) => {
          const isActive = activeTab === tab.key;
          const tint = isActive ? colors.primary : colors.textSecondary;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setActiveTab(tab.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
              style={({ pressed }) => [
                styles.tabItem,
                { opacity: pressed ? 0.75 : 1 },
              ]}
            >
              <MaterialCommunityIcons
                name={isActive ? tab.activeIcon : tab.icon}
                size={22}
                color={tint}
              />
              <Text
                numberOfLines={1}
                style={{
                  color: tint,
                  fontFamily: isActive
                    ? typography.fontFamily.semiBold
                    : typography.fontFamily.medium,
                  fontSize: 11,
                  marginTop: 2,
                }}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    paddingTop: 8,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
  },
  summaryCard: {
    borderWidth: 1,
    borderRadius: 16,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 48,
    gap: 8,
  },
});

module.exports = MainTabs;
module.exports.MainTabs = MainTabs;
module.exports.TAB_CONFIG = TAB_CONFIG;
