const React = require('react');
const { View, Text, Pressable, ScrollView, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const ScreenShell = require('../../components/ScreenShell');
const BalanceText = require('../../components/BalanceText');
const EmptyState = require('../../components/EmptyState');
const { cacheRepository } = require('../../database/cacheRepository');
const { calculateGroupBalances } = require('../../calculations/balanceEngine');
const { formatPaiseToInr } = require('../../calculations/money');
const {
  FILTER_CATEGORIES,
  buildMembersById,
  findMemberForUid,
  formatShortDate,
  getMemberDisplayName,
  getRemovedMemberSet,
  isExpenseLocked,
  sortByDateDesc,
} = require('../shared/groupHelpers');

const PAGE_SIZE = 20;

function GroupDetailScreen({ navigation, route }) {
  const { groupId } = route?.params || {};
  const { colors, spacing, typography } = useTheme();

  const user = useSelector((state) => state.auth?.user);
  const group = useSelector((state) =>
    (state.groups?.items || []).find((g) => g && g.id === groupId)
  );
  const members = useSelector(
    (state) => state.groups?.membersByGroupId?.[groupId] || []
  );
  const reduxExpenses = useSelector(
    (state) => state.ledger?.expensesByGroupId?.[groupId] || []
  );
  const reduxSettlements = useSelector(
    (state) => state.ledger?.settlementsByGroupId?.[groupId] || []
  );

  const [selectedCategory, setSelectedCategory] = React.useState('All');
  const [pagedExpenses, setPagedExpenses] = React.useState([]);
  const [hasMore, setHasMore] = React.useState(false);

  const membersById = React.useMemo(() => buildMembersById(members), [members]);
  const removedSet = React.useMemo(
    () => getRemovedMemberSet(group, members),
    [group, members]
  );

  const { totalExpensesPaise, userNetPaise } = React.useMemo(() => {
    const activeExp = reduxExpenses.filter((e) => e && e.deletedAt == null);
    const activeSet = reduxSettlements.filter((s) => s && s.deletedAt == null);
    const result = calculateGroupBalances({
      members,
      expenses: activeExp,
      settlements: activeSet,
    });
    const currentMember = findMemberForUid(members, user?.uid);
    const memberId = currentMember ? currentMember.id ?? currentMember.memberId : user?.uid;
    return {
      totalExpensesPaise: result.totalExpensesPaise,
      userNetPaise: memberId ? result.memberBalances[memberId] ?? 0 : 0,
    };
  }, [members, reduxExpenses, reduxSettlements, user?.uid]);

  const queryCategory = selectedCategory === 'All' ? null : selectedCategory;

  const reduxExpensesRef = React.useRef(reduxExpenses);
  reduxExpensesRef.current = reduxExpenses;

  const loadFromCacheOrFallback = React.useCallback(
    (limitToLoad) => {
      if (!groupId) {
        setPagedExpenses([]);
        setHasMore(false);
        return;
      }

      try {
        const repo = cacheRepository();
        const rows = repo.getExpensesPage(groupId, {
          limit: limitToLoad + 1,
          offset: 0,
          category: queryCategory,
        });
        setHasMore(rows.length > limitToLoad);
        setPagedExpenses(rows.slice(0, limitToLoad));
      } catch (_err) {
        const filtered = sortByDateDesc(
          reduxExpensesRef.current.filter(
            (e) =>
              e &&
              e.deletedAt == null &&
              (!queryCategory || e.category === queryCategory)
          ),
          'expenseDate'
        );
        setHasMore(filtered.length > limitToLoad);
        setPagedExpenses(filtered.slice(0, limitToLoad));
      }
    },
    [groupId, queryCategory]
  );

  const loadedCountRef = React.useRef(PAGE_SIZE);
  const prevLoaderRef = React.useRef(null);

  React.useEffect(() => {
    if (prevLoaderRef.current !== loadFromCacheOrFallback) {
      prevLoaderRef.current = loadFromCacheOrFallback;
      loadedCountRef.current = PAGE_SIZE;
      loadFromCacheOrFallback(PAGE_SIZE);
    } else {
      loadFromCacheOrFallback(Math.max(loadedCountRef.current, PAGE_SIZE));
    }
  }, [loadFromCacheOrFallback, reduxExpenses]);

  const handleLoadMore = React.useCallback(() => {
    if (!groupId) return;
    const offset = pagedExpenses.length;
    try {
      const repo = cacheRepository();
      const nextBatch = repo.getExpensesPage(groupId, {
        limit: PAGE_SIZE + 1,
        offset,
        category: queryCategory,
      });
      const more = nextBatch.length > PAGE_SIZE;
      const sliced = nextBatch.slice(0, PAGE_SIZE);
      loadedCountRef.current = offset + sliced.length;
      setHasMore(more);
      setPagedExpenses((prev) => [...prev, ...sliced]);
    } catch (_err) {
      const nextLimit = offset + PAGE_SIZE;
      loadedCountRef.current = nextLimit;
      loadFromCacheOrFallback(nextLimit);
    }
  }, [groupId, pagedExpenses.length, queryCategory, loadFromCacheOrFallback]);

  if (!group) {
    return (
      <ScreenShell title="Group" subtitle="Not found">
        <EmptyState
          icon="account-group-outline"
          title="Group unavailable"
          description="This group may have been deleted or you are no longer a member."
          actionLabel="Back to Groups"
          onAction={() => navigation.navigate('MainTabs', { tab: 'Groups' })}
        />
      </ScreenShell>
    );
  }

  const isArchived = group.status === 'ARCHIVED';

  return (
    <ScreenShell
      title={group.name}
      subtitle={isArchived ? 'Archived · Read-only ledger' : group.description || 'Active INR ledger'}
      rightAction={
        <Pressable
          onPress={() => navigation.navigate('GroupSettings', { groupId })}
          hitSlop={8}
          style={[
            styles.iconActionBtn,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
            },
          ]}
        >
          <MaterialCommunityIcons name="cog-outline" size={20} color={colors.textPrimary} />
        </Pressable>
      }
    >
      {isArchived ? (
        <View
          style={[
            styles.archivedBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.warning,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="archive-outline" size={18} color={colors.warning} />
          <Text
            style={{
              flex: 1,
              color: colors.warning,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            ARCHIVED · This group is read-only. Unarchive it in Settings to add or edit expenses.
          </Text>
        </View>
      ) : null}

      <View
        style={[
          styles.summaryCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.md,
            marginBottom: spacing.md,
          },
        ]}
      >
        <View style={styles.summaryRow}>
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.medium,
                fontSize: typography.sizes.xs,
              }}
            >
              Total Group Spend
            </Text>
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.heading,
                fontSize: typography.h2.fontSize,
                marginTop: 2,
                fontVariant: ['tabular-nums'],
              }}
            >
              {formatPaiseToInr(totalExpensesPaise)}
            </Text>
          </View>

          <View style={{ alignItems: 'flex-end' }}>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.medium,
                fontSize: typography.sizes.xs,
              }}
            >
              Your Net Balance
            </Text>
            <BalanceText
              paise={userNetPaise}
              showSign
              variant="h3"
              style={{ marginTop: 2 }}
            />
          </View>
        </View>

        <View style={[styles.quickRow, { gap: spacing.sm, marginTop: spacing.md }]}>
          <Pressable
            onPress={() => navigation.navigate('GroupBalances', { groupId })}
            style={({ pressed }) => [
              styles.quickPill,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="scale-balance" size={16} color={colors.primary} />
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              Balances
            </Text>
          </Pressable>

          <Pressable
            onPress={() => navigation.navigate('GroupMembers', { groupId })}
            style={({ pressed }) => [
              styles.quickPill,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="account-group-outline" size={16} color={colors.primary} />
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              Members ({members.filter((m) => m && m.status !== 'REMOVED').length})
            </Text>
          </Pressable>

          <Pressable
            onPress={() => navigation.navigate('GroupSettings', { groupId })}
            style={({ pressed }) => [
              styles.quickPill,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="cog-outline" size={16} color={colors.textSecondary} />
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              Settings
            </Text>
          </Pressable>
        </View>

        <Pressable
          disabled={isArchived}
          onPress={() => navigation.navigate('AddEditExpense', { groupId })}
          style={({ pressed }) => [
            styles.addExpenseBtn,
            {
              backgroundColor: colors.primary,
              opacity: isArchived ? 0.45 : pressed ? 0.85 : 1,
              marginTop: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="plus" size={18} color={colors.textPrimary} />
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.body.fontSize,
            }}
          >
            + Expense
          </Text>
        </Pressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.categoryRow, { gap: spacing.xs, marginBottom: spacing.md }]}
      >
        {FILTER_CATEGORIES.map((cat) => {
          const active = selectedCategory === cat;
          return (
            <Pressable
              key={cat}
              onPress={() => setSelectedCategory(cat)}
              style={[
                styles.catChip,
                {
                  backgroundColor: active ? colors.primary : colors.cardBg,
                  borderColor: active ? colors.primary : colors.border,
                },
              ]}
            >
              <Text
                style={{
                  color: active ? colors.textPrimary : colors.textSecondary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.sizes.xs,
                }}
              >
                {cat}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {pagedExpenses.length === 0 ? (
        <EmptyState
          icon="receipt-text-outline"
          title={selectedCategory === 'All' ? 'No expenses yet' : `No ${selectedCategory} expenses`}
          description={
            isArchived
              ? 'No matching expenses in this archived group.'
              : 'Tap "+ Expense" above to record an expense in INR (works offline too!).'
          }
        />
      ) : (
        <View style={{ gap: spacing.sm }}>
          {pagedExpenses.map((expense) => {
            const payerName = getMemberDisplayName(membersById, expense.paidByMemberId);
            const isPending = expense.syncStatus === 'PENDING';
            const isFailed = expense.syncStatus === 'FAILED';
            const locked = isExpenseLocked(expense, removedSet);

            return (
              <Pressable
                key={expense.id}
                onPress={() =>
                  navigation.navigate('ExpenseDetail', {
                    groupId,
                    expenseId: expense.id,
                  })
                }
                style={({ pressed }) => [
                  styles.expenseCard,
                  {
                    backgroundColor: colors.cardBg,
                    borderColor: colors.border,
                    padding: spacing.md,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <View style={styles.expenseMain}>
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
                    {`Paid by ${payerName} · ${formatShortDate(expense.expenseDate)}`}
                    {expense.category ? ` · ${expense.category}` : ''}
                  </Text>

                  {(isPending || isFailed || locked) ? (
                    <View style={[styles.badgeRow, { gap: 6, marginTop: 6 }]}>
                      {isPending || isFailed ? (
                        <View
                          style={[
                            styles.badge,
                            {
                              borderColor: isFailed ? colors.danger : colors.warning,
                              backgroundColor: colors.cardBgSecondary,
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

                      {locked ? (
                        <View
                          style={[
                            styles.badge,
                            {
                              borderColor: colors.border,
                              backgroundColor: colors.cardBgSecondary,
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
                            Locked
                          </Text>
                        </View>
                      ) : null}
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

          {hasMore ? (
            <Pressable
              onPress={handleLoadMore}
              style={({ pressed }) => [
                styles.loadMoreBtn,
                {
                  backgroundColor: colors.cardBg,
                  borderColor: colors.border,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: colors.primary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                Load more
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  iconActionBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  archivedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  summaryCard: {
    borderWidth: 1,
    borderRadius: 16,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  quickPill: {
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    minHeight: 38,
    gap: 6,
  },
  addExpenseBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    minHeight: 44,
    gap: 6,
  },
  categoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  catChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  expenseCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    gap: 12,
  },
  expenseMain: {
    flex: 1,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  badge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  loadMoreBtn: {
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
});

module.exports = GroupDetailScreen;
module.exports.GroupDetailScreen = GroupDetailScreen;
