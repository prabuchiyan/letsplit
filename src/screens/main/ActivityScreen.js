const React = require('react');
const { View, Text, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const ScreenShell = require('../../components/ScreenShell');
const EmptyState = require('../../components/EmptyState');
const { formatPaiseToInr } = require('../../calculations/money');
const {
  buildMembersById,
  formatShortDate,
  getMemberDisplayName,
} = require('../shared/groupHelpers');

function ActivityScreen({ navigation }) {
  const { colors, spacing, typography } = useTheme();

  const groups = useSelector((state) => state.groups?.items || []);
  const membersByGroupId = useSelector((state) => state.groups?.membersByGroupId || {});
  const expensesByGroupId = useSelector((state) => state.ledger?.expensesByGroupId || {});
  const settlementsByGroupId = useSelector((state) => state.ledger?.settlementsByGroupId || {});

  const [filterType, setFilterType] = React.useState('ALL');

  const feedItems = React.useMemo(() => {
    const groupMap = {};
    for (const group of groups) {
      if (group && group.id) {
        groupMap[group.id] = group;
      }
    }

    const items = [];

    for (const [groupId, expenses] of Object.entries(expensesByGroupId)) {
      const group = groupMap[groupId];
      if (!group || !Array.isArray(expenses)) continue;
      const membersById = buildMembersById(membersByGroupId[groupId] || []);

      for (const expense of expenses) {
        if (!expense || expense.deletedAt != null) continue;
        items.push({
          kind: 'EXPENSE',
          id: expense.id,
          groupId,
          groupName: group.name || 'Group',
          sortDate: String(expense.expenseDate || ''),
          createdAt: String(expense.createdAt || ''),
          title: expense.description || 'Expense',
          subtitle: `${group.name || 'Group'} · Paid by ${getMemberDisplayName(membersById, expense.paidByMemberId)}`,
          amountPaise: expense.amountPaise,
          syncStatus: expense.syncStatus || 'SYNCED',
          category: expense.category || '',
        });
      }
    }

    for (const [groupId, settlements] of Object.entries(settlementsByGroupId)) {
      const group = groupMap[groupId];
      if (!group || !Array.isArray(settlements)) continue;
      const membersById = buildMembersById(membersByGroupId[groupId] || []);

      for (const settlement of settlements) {
        if (!settlement || settlement.deletedAt != null) continue;
        const fromName = getMemberDisplayName(membersById, settlement.fromMemberId);
        const toName = getMemberDisplayName(membersById, settlement.toMemberId);
        items.push({
          kind: 'SETTLEMENT',
          id: settlement.id,
          groupId,
          groupName: group.name || 'Group',
          sortDate: String(settlement.settlementDate || ''),
          createdAt: String(settlement.createdAt || ''),
          title: `${fromName} paid ${toName}`,
          subtitle: `${group.name || 'Group'} · Settlement`,
          amountPaise: settlement.amountPaise,
          syncStatus: 'SYNCED',
        });
      }
    }

    items.sort((a, b) => {
      if (a.sortDate !== b.sortDate) {
        return b.sortDate.localeCompare(a.sortDate);
      }
      if (a.createdAt !== b.createdAt) {
        return b.createdAt.localeCompare(a.createdAt);
      }
      return String(b.id).localeCompare(String(a.id));
    });

    return items;
  }, [groups, membersByGroupId, expensesByGroupId, settlementsByGroupId]);

  const visibleItems = React.useMemo(() => {
    if (filterType === 'EXPENSES') {
      return feedItems.filter((item) => item.kind === 'EXPENSE');
    }
    if (filterType === 'SETTLEMENTS') {
      return feedItems.filter((item) => item.kind === 'SETTLEMENT');
    }
    return feedItems;
  }, [feedItems, filterType]);

  return (
    <ScreenShell
      title="Activity"
      subtitle="Recent expenses & settlements"
      showBack={false}
      edges={['top', 'left', 'right']}
    >
      <View style={[styles.chipRow, { gap: spacing.sm, marginBottom: spacing.md }]}>
        {[
          { key: 'ALL', label: 'All' },
          { key: 'EXPENSES', label: 'Expenses' },
          { key: 'SETTLEMENTS', label: 'Settlements' },
        ].map((chip) => {
          const selected = filterType === chip.key;
          return (
            <Pressable
              key={chip.key}
              onPress={() => setFilterType(chip.key)}
              style={[
                styles.chip,
                {
                  backgroundColor: selected ? colors.primary : colors.cardBg,
                  borderColor: selected ? colors.primary : colors.border,
                },
              ]}
            >
              <Text
                style={{
                  color: selected ? colors.textPrimary : colors.textSecondary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.sizes.xs,
                }}
              >
                {chip.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {visibleItems.length === 0 ? (
        <EmptyState
          icon="history"
          title="No recent activity"
          description="Synced expenses, pending offline entries, and settlements across your groups will appear here."
        />
      ) : (
        <View style={{ gap: spacing.sm }}>
          {visibleItems.map((item) => {
            const isSettlement = item.kind === 'SETTLEMENT';
            const isPending = item.syncStatus === 'PENDING';
            const isFailed = item.syncStatus === 'FAILED';

            return (
              <Pressable
                key={`${item.kind}-${item.id}`}
                onPress={() => {
                  if (isSettlement) {
                    navigation.navigate('GroupBalances', { groupId: item.groupId });
                  } else {
                    navigation.navigate('ExpenseDetail', {
                      groupId: item.groupId,
                      expenseId: item.id,
                    });
                  }
                }}
                style={({ pressed }) => [
                  styles.feedCard,
                  {
                    backgroundColor: colors.cardBg,
                    borderColor: colors.border,
                    padding: spacing.md,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <View
                  style={[
                    styles.iconBox,
                    {
                      backgroundColor: colors.cardBgSecondary,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name={isSettlement ? 'handshake-outline' : 'receipt-text-outline'}
                    size={18}
                    color={isSettlement ? colors.success : colors.primary}
                  />
                </View>

                <View style={styles.feedCenter}>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textPrimary,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.body.fontSize,
                    }}
                  >
                    {item.title}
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
                    {`${item.subtitle} · ${formatShortDate(item.sortDate)}`}
                  </Text>

                  {isPending || isFailed ? (
                    <View
                      style={[
                        styles.badge,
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
                    color: isSettlement ? colors.success : colors.textPrimary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.body.fontSize,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {formatPaiseToInr(item.amountPaise)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  feedCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  feedCenter: {
    flex: 1,
  },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
});

module.exports = ActivityScreen;
module.exports.ActivityScreen = ActivityScreen;
