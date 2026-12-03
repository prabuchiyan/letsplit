const React = require('react');
const { View, Text, Pressable, Modal, ScrollView, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const BalanceText = require('../../components/BalanceText');
const EmptyState = require('../../components/EmptyState');
const { formatPaiseToInr } = require('../../calculations/money');
const {
  buildMembersById,
  computeUserDashboardStats,
  formatShortDate,
  getMemberDisplayName,
} = require('../shared/groupHelpers');

function DashboardScreen({ navigation, setActiveTab }) {
  const { colors, spacing, typography } = useTheme();
  const { isOnline } = useNetwork();

  const user = useSelector((state) => state.auth?.user);
  const groups = useSelector((state) => state.groups?.items || []);
  const membersByGroupId = useSelector((state) => state.groups?.membersByGroupId || {});
  const expensesByGroupId = useSelector((state) => state.ledger?.expensesByGroupId || {});
  const settlementsByGroupId = useSelector((state) => state.ledger?.settlementsByGroupId || {});

  const [pickerVisible, setPickerVisible] = React.useState(false);

  const activeGroups = React.useMemo(
    () => groups.filter((g) => g && g.status !== 'ARCHIVED'),
    [groups]
  );

  const stats = React.useMemo(
    () =>
      computeUserDashboardStats({
        groups,
        membersByGroupId,
        expensesByGroupId,
        settlementsByGroupId,
        currentUid: user?.uid || null,
      }),
    [groups, membersByGroupId, expensesByGroupId, settlementsByGroupId, user?.uid]
  );

  const recentExpenses = React.useMemo(() => {
    const groupMap = {};
    for (const group of groups) {
      if (group && group.id) {
        groupMap[group.id] = group;
      }
    }

    const combined = [];
    for (const [groupId, list] of Object.entries(expensesByGroupId)) {
      const group = groupMap[groupId];
      if (!group || !Array.isArray(list)) continue;
      const membersById = buildMembersById(membersByGroupId[groupId] || []);
      for (const exp of list) {
        if (!exp || exp.deletedAt != null) continue;
        combined.push({
          ...exp,
          groupName: group.name || 'Group',
          payerName: getMemberDisplayName(membersById, exp.paidByMemberId),
        });
      }
    }

    combined.sort((a, b) => {
      const da = String(a.expenseDate || '');
      const db = String(b.expenseDate || '');
      if (da !== db) return db.localeCompare(da);
      const ca = String(a.createdAt || '');
      const cb = String(b.createdAt || '');
      if (ca !== cb) return cb.localeCompare(ca);
      return String(b.id || '').localeCompare(String(a.id || ''));
    });

    return combined.slice(0, 6);
  }, [groups, expensesByGroupId, membersByGroupId]);

  const handleQuickAddExpense = React.useCallback(() => {
    if (activeGroups.length === 0) {
      if (isOnline) {
        navigation.navigate('CreateGroup');
      } else if (typeof setActiveTab === 'function') {
        setActiveTab('Groups');
      }
      return;
    }
    if (activeGroups.length === 1) {
      navigation.navigate('AddEditExpense', { groupId: activeGroups[0].id });
      return;
    }
    setPickerVisible(true);
  }, [activeGroups, isOnline, navigation, setActiveTab]);

  return (
    <ScreenShell
      title="Dashboard"
      subtitle={`Welcome, ${user?.displayName || user?.email || 'Member'}`}
      showBack={false}
      edges={['top', 'left', 'right']}
    >
      <View
        style={[
          styles.heroCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.lg,
            marginBottom: spacing.md,
          },
        ]}
      >
        <View style={styles.heroTopRow}>
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            Overall Net Balance (INR)
          </Text>
          <View
            style={[
              styles.currencyPill,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.border,
              },
            ]}
          >
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              INR (₹)
            </Text>
          </View>
        </View>

        <BalanceText
          paise={stats.overallNetPaise}
          showSign
          variant="h1"
          style={{ marginTop: spacing.xs }}
        />

        <Text
          style={{
            color: colors.textMuted,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.sizes.xs,
            marginTop: spacing.xs,
          }}
        >
          {stats.activeGroupCount} active group{stats.activeGroupCount === 1 ? '' : 's'}
          {stats.archivedGroupCount > 0
            ? ` · ${stats.archivedGroupCount} archived (unsettled balances included)`
            : ''}
        </Text>
      </View>

      <View style={[styles.kpiGrid, { gap: spacing.sm, marginBottom: spacing.md }]}>
        <View
          style={[
            styles.kpiCard,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.md,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.sizes.xs,
            }}
          >
            Active Groups
          </Text>
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.heading,
              fontSize: typography.h2.fontSize,
              marginTop: 4,
              fontVariant: ['tabular-nums'],
            }}
          >
            {stats.activeGroupCount}
          </Text>
          {stats.archivedGroupCount > 0 ? (
            <Text
              numberOfLines={1}
              style={{
                color: colors.textMuted,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
                marginTop: 2,
              }}
            >
              {stats.archivedGroupCount} archived
            </Text>
          ) : null}
        </View>

        <View
          style={[
            styles.kpiCard,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.md,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.sizes.xs,
            }}
          >
            Total Group Expenses
          </Text>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.heading,
              fontSize: typography.h3.fontSize,
              marginTop: 4,
              fontVariant: ['tabular-nums'],
            }}
          >
            {formatPaiseToInr(stats.totalGroupExpensesPaise)}
          </Text>
        </View>

        <View
          style={[
            styles.kpiCard,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.md,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.sizes.xs,
            }}
          >
            Amount You Owe
          </Text>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              color: stats.youOwePaise > 0 ? colors.danger : colors.textSecondary,
              fontFamily: typography.fontFamily.heading,
              fontSize: typography.h3.fontSize,
              marginTop: 4,
              fontVariant: ['tabular-nums'],
            }}
          >
            {formatPaiseToInr(stats.youOwePaise)}
          </Text>
        </View>

        <View
          style={[
            styles.kpiCard,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.md,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.sizes.xs,
            }}
          >
            Amount Owed to You
          </Text>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              color: stats.owedToYouPaise > 0 ? colors.success : colors.textSecondary,
              fontFamily: typography.fontFamily.heading,
              fontSize: typography.h3.fontSize,
              marginTop: 4,
              fontVariant: ['tabular-nums'],
            }}
          >
            {formatPaiseToInr(stats.owedToYouPaise)}
          </Text>
        </View>
      </View>

      <View style={[styles.actionsBlock, { gap: spacing.sm, marginBottom: spacing.lg }]}>
        <Pressable
          onPress={handleQuickAddExpense}
          style={({ pressed }) => [
            styles.primaryCta,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <MaterialCommunityIcons name="plus-circle-outline" size={20} color={colors.textPrimary} />
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.body.fontSize,
            }}
          >
            {activeGroups.length > 0 ? 'Quick Add Expense' : 'Create Your First Group'}
          </Text>
        </Pressable>

        <View style={[styles.secondaryRow, { gap: spacing.sm }]}>
          <Pressable
            disabled={!isOnline}
            onPress={() => navigation.navigate('CreateGroup')}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
                opacity: !isOnline ? 0.5 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="account-multiple-plus-outline" size={18} color={colors.primary} />
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.caption.fontSize,
              }}
            >
              Create Group
            </Text>
          </Pressable>

          <Pressable
            disabled={!isOnline}
            onPress={() => navigation.navigate('JoinGroup')}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
                opacity: !isOnline ? 0.5 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="ticket-confirmation-outline" size={18} color={colors.primary} />
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.caption.fontSize,
              }}
            >
              Join Group
            </Text>
          </Pressable>
        </View>

        {!isOnline ? (
          <Text
            style={{
              color: colors.textMuted,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.sizes.xs,
            }}
          >
            Offline mode: You can add expenses to active groups, while creating or joining groups requires internet.
          </Text>
        ) : null}
      </View>

      <View style={[styles.sectionHeader, { marginBottom: spacing.sm }]}>
        <Text
          style={{
            color: colors.textPrimary,
            fontFamily: typography.fontFamily.headingSemiBold,
            fontSize: typography.h3.fontSize,
          }}
        >
          Recent Activity
        </Text>
        {recentExpenses.length > 0 && typeof setActiveTab === 'function' ? (
          <Pressable onPress={() => setActiveTab('Activity')} hitSlop={8}>
            <Text
              style={{
                color: colors.primary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.caption.fontSize,
              }}
            >
              See all
            </Text>
          </Pressable>
        ) : null}
      </View>

      {recentExpenses.length === 0 ? (
        <EmptyState
          icon="receipt-text-outline"
          title="No expenses recorded yet"
          description={
            activeGroups.length > 0
              ? 'Tap Quick Add Expense above to split a bill in INR.'
              : 'Create a group or join one with an invite code to start splitting expenses.'
          }
        />
      ) : (
        <View style={{ gap: spacing.sm }}>
          {recentExpenses.map((expense) => {
            const isPending = expense.syncStatus === 'PENDING';
            const isFailed = expense.syncStatus === 'FAILED';
            return (
              <Pressable
                key={expense.id}
                onPress={() =>
                  navigation.navigate('ExpenseDetail', {
                    groupId: expense.groupId,
                    expenseId: expense.id,
                  })
                }
                style={({ pressed }) => [
                  styles.activityCard,
                  {
                    backgroundColor: colors.cardBg,
                    borderColor: colors.border,
                    padding: spacing.md,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <View style={styles.activityLeft}>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textPrimary,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.body.fontSize,
                    }}
                  >
                    {expense.description}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textSecondary,
                      fontFamily: typography.fontFamily.regular,
                      fontSize: typography.sizes.xs,
                      marginTop: 2,
                    }}
                  >
                    {`${expense.groupName} · Paid by ${expense.payerName} · ${formatShortDate(expense.expenseDate)}`}
                  </Text>
                  {isPending || isFailed ? (
                    <View
                      style={[
                        styles.syncBadge,
                        {
                          borderColor: isFailed ? colors.danger : colors.warning,
                          backgroundColor: colors.cardBgSecondary,
                          marginTop: 6,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: isFailed ? colors.danger : colors.warning,
                          fontFamily: typography.fontFamily.semiBold,
                          fontSize: typography.sizes.xs,
                        }}
                      >
                        {isFailed ? 'Sync failed' : 'Pending sync'}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <Text
                  style={{
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.body.fontSize,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {formatPaiseToInr(expense.amountPaise)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <Modal
        visible={pickerVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setPickerVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setPickerVisible(false)}
          />
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
                padding: spacing.lg,
              },
            ]}
          >
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.headingSemiBold,
                fontSize: typography.h3.fontSize,
                marginBottom: spacing.sm,
              }}
            >
              Select Active Group
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.caption.fontSize,
                marginBottom: spacing.md,
              }}
            >
              Choose which group to add an expense to:
            </Text>

            <ScrollView
              style={{ maxHeight: 280 }}
              contentContainerStyle={{ gap: spacing.sm }}
              showsVerticalScrollIndicator={false}
            >
              {activeGroups.map((group) => (
                <Pressable
                  key={group.id}
                  onPress={() => {
                    setPickerVisible(false);
                    navigation.navigate('AddEditExpense', { groupId: group.id });
                  }}
                  style={({ pressed }) => [
                    styles.groupPickRow,
                    {
                      backgroundColor: colors.cardBgSecondary,
                      borderColor: colors.border,
                      padding: spacing.md,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      color: colors.textPrimary,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.body.fontSize,
                    }}
                  >
                    {group.name}
                  </Text>
                  <MaterialCommunityIcons
                    name="chevron-right"
                    size={20}
                    color={colors.textSecondary}
                  />
                </Pressable>
              ))}
            </ScrollView>

            <Pressable
              onPress={() => setPickerVisible(false)}
              style={[
                styles.cancelModalBtn,
                {
                  borderColor: colors.border,
                  marginTop: spacing.md,
                },
              ]}
            >
              <Text
                style={{
                  color: colors.textSecondary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  heroCard: {
    borderWidth: 1,
    borderRadius: 16,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  currencyPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  kpiCard: {
    width: '48.5%',
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: 14,
  },
  actionsBlock: {},
  primaryCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    borderRadius: 12,
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  secondaryBtn: {
    flex: 1,
    minWidth: 135,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 44,
    gap: 8,
    paddingHorizontal: 12,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  activityCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    gap: 12,
  },
  activityLeft: {
    flex: 1,
  },
  syncBadge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 8, 15, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 400,
    borderWidth: 1,
    borderRadius: 16,
  },
  groupPickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    gap: 8,
  },
  cancelModalBtn: {
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

module.exports = DashboardScreen;
module.exports.DashboardScreen = DashboardScreen;
