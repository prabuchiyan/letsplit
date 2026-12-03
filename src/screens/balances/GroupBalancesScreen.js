const React = require('react');
const { View, Text, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const BalanceText = require('../../components/BalanceText');
const ConfirmModal = require('../../components/ConfirmModal');
const EmptyState = require('../../components/EmptyState');
const { calculateGroupBalances } = require('../../calculations/balanceEngine');
const { simplifyDebts } = require('../../calculations/debtSimplifier');
const { formatPaiseToInr } = require('../../calculations/money');
const { softDeleteSettlement } = require('../../services/settlementService');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');
const {
  buildMembersById,
  formatShortDate,
  getMemberDisplayName,
  getRemovedMemberSet,
  isGroupAdminForUid,
  isSettlementLocked,
  sortByDateDesc,
} = require('../shared/groupHelpers');

function GroupBalancesScreen({ navigation, route }) {
  const { groupId } = route?.params || {};
  const { colors, spacing, typography } = useTheme();
  const { isOnline, reportNetworkFailure } = useNetwork();
  const dispatch = useDispatch();

  const user = useSelector((state) => state.auth?.user);
  const group = useSelector((state) =>
    (state.groups?.items || []).find((g) => g && g.id === groupId)
  );
  const members = useSelector(
    (state) => state.groups?.membersByGroupId?.[groupId] || []
  );
  const expenses = useSelector(
    (state) => state.ledger?.expensesByGroupId?.[groupId] || []
  );
  const settlements = useSelector(
    (state) => state.ledger?.settlementsByGroupId?.[groupId] || []
  );

  const [deleteTarget, setDeleteTarget] = React.useState(null);
  const [deleting, setDeleting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);

  const isArchived = group?.status === 'ARCHIVED';
  const isAdmin = React.useMemo(
    () => isGroupAdminForUid(group, members, user?.uid),
    [group, members, user?.uid]
  );
  const membersById = React.useMemo(() => buildMembersById(members), [members]);
  const removedSet = React.useMemo(
    () => getRemovedMemberSet(group, members),
    [group, members]
  );

  const activeSettlements = React.useMemo(
    () =>
      sortByDateDesc(
        settlements.filter((s) => s && s.deletedAt == null),
        'settlementDate'
      ),
    [settlements]
  );

  const { summaryByMember, suggestions } = React.useMemo(() => {
    const activeExp = expenses.filter((e) => e && e.deletedAt == null);
    const result = calculateGroupBalances({
      members,
      expenses: activeExp,
      settlements: activeSettlements,
    });
    let simplified = [];
    try {
      simplified = simplifyDebts(result.memberBalances);
    } catch (_err) {
      simplified = [];
    }
    return {
      summaryByMember: result.summaryByMember,
      suggestions: simplified,
    };
  }, [members, expenses, activeSettlements]);

  const handleConfirmDeleteSettlement = React.useCallback(async () => {
    if (!deleteTarget || !user?.uid) return;
    setDeleting(true);
    setErrorMsg(null);
    try {
      await softDeleteSettlement({
        groupId,
        settlementId: deleteTarget.id,
        expectedVersion: deleteTarget.version || 1,
        currentUid: user.uid,
        isAdmin,
        groupRemovedMemberIds: Array.from(removedSet),
        isOnline,
        dispatch,
      });
      setDeleteTarget(null);
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Deleting a settlement requires an online connection.'
        )
      );
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }, [
    deleteTarget,
    user?.uid,
    groupId,
    isAdmin,
    removedSet,
    isOnline,
    dispatch,
    reportNetworkFailure,
  ]);

  return (
    <ScreenShell
      title="Balances & Settlements"
      subtitle={group?.name || 'Group ledger'}
      error={errorMsg}
    >
      <View
        style={[
          styles.sectionCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.md,
            marginBottom: spacing.md,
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
          Member Net Balances
        </Text>

        {summaryByMember.length === 0 ? (
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.caption.fontSize,
            }}
          >
            No members in this group yet.
          </Text>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {summaryByMember.map((entry) => (
              <View
                key={entry.memberId}
                style={[
                  styles.memberRow,
                  {
                    backgroundColor: colors.cardBgSecondary,
                    borderColor: colors.border,
                    padding: spacing.md,
                  },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textPrimary,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.body.fontSize,
                    }}
                  >
                    {entry.displayName}
                    {entry.type === 'GUEST' ? ' (Guest)' : ''}
                    {entry.status === 'REMOVED' ? ' (Removed)' : ''}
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
                    {`Paid ${formatPaiseToInr(entry.paidPaise)} · Share ${formatPaiseToInr(entry.sharePaise)}`}
                  </Text>
                </View>

                <BalanceText
                  paise={entry.netBalancePaise}
                  showSign
                  variant="body"
                />
              </View>
            ))}
          </View>
        )}
      </View>

      <View
        style={[
          styles.sectionCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.md,
            marginBottom: spacing.md,
          },
        ]}
      >
        <View style={[styles.sectionHeader, { marginBottom: spacing.sm }]}>
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.headingSemiBold,
              fontSize: typography.h3.fontSize,
            }}
          >
            Suggested Settlements
          </Text>
          <Pressable
            disabled={isArchived || !isOnline}
            onPress={() => navigation.navigate('RecordSettlement', { groupId })}
            style={({ pressed }) => [
              styles.smallBtn,
              {
                borderColor: isArchived || !isOnline ? colors.border : colors.primary,
                opacity: isArchived || !isOnline ? 0.5 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text
              style={{
                color: isArchived || !isOnline ? colors.textMuted : colors.primary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              + Custom
            </Text>
          </Pressable>
        </View>

        {!isOnline && !isArchived ? (
          <Text
            style={{
              color: colors.warning,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.sizes.xs,
              marginBottom: spacing.sm,
            }}
          >
            Recording or deleting settlements is online-only.
          </Text>
        ) : null}

        {suggestions.length === 0 ? (
          <EmptyState
            icon="check-circle-outline"
            title="All settled up!"
            description="Everyone in this group has a ₹0.00 net balance."
          />
        ) : (
          <View style={{ gap: spacing.sm }}>
            {suggestions.map((item, idx) => {
              const fromName = getMemberDisplayName(membersById, item.fromMemberId);
              const toName = getMemberDisplayName(membersById, item.toMemberId);
              const disabled = isArchived || !isOnline;

              return (
                <View
                  key={`${item.fromMemberId}-${item.toMemberId}-${idx}`}
                  style={[
                    styles.suggestionCard,
                    {
                      backgroundColor: colors.cardBgSecondary,
                      borderColor: colors.border,
                      padding: spacing.md,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text
                      numberOfLines={2}
                      style={{
                        color: colors.textPrimary,
                        fontFamily: typography.fontFamily.semiBold,
                        fontSize: typography.body.fontSize,
                      }}
                    >
                      {`${fromName} → ${toName}`}
                    </Text>
                    <Text
                      style={{
                        color: colors.success,
                        fontFamily: typography.fontFamily.bold,
                        fontSize: typography.body.fontSize,
                        marginTop: 2,
                        fontVariant: ['tabular-nums'],
                      }}
                    >
                      {formatPaiseToInr(item.amountPaise)}
                    </Text>
                  </View>

                  <Pressable
                    disabled={disabled}
                    onPress={() =>
                      navigation.navigate('RecordSettlement', {
                        groupId,
                        fromMemberId: item.fromMemberId,
                        toMemberId: item.toMemberId,
                        amountPaise: item.amountPaise,
                      })
                    }
                    style={({ pressed }) => [
                      styles.settleBtn,
                      {
                        backgroundColor: colors.primary,
                        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: colors.textPrimary,
                        fontFamily: typography.fontFamily.semiBold,
                        fontSize: typography.sizes.xs,
                      }}
                    >
                      Settle Up
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}
      </View>

      <View
        style={[
          styles.sectionCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.md,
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
          Settlement History ({activeSettlements.length})
        </Text>

        {activeSettlements.length === 0 ? (
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.caption.fontSize,
            }}
          >
            No settlements recorded yet.
          </Text>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {activeSettlements.map((settlement) => {
              const fromName = getMemberDisplayName(membersById, settlement.fromMemberId);
              const toName = getMemberDisplayName(membersById, settlement.toMemberId);
              const locked = isSettlementLocked(settlement, removedSet);
              const hasPermission =
                settlement.createdByUid === user?.uid || isAdmin;
              const canDelete = hasPermission && isOnline && !isArchived && !locked;

              return (
                <View
                  key={settlement.id}
                  style={[
                    styles.historyRow,
                    {
                      backgroundColor: colors.cardBgSecondary,
                      borderColor: colors.border,
                      padding: spacing.md,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: colors.textPrimary,
                        fontFamily: typography.fontFamily.semiBold,
                        fontSize: typography.body.fontSize,
                      }}
                    >
                      {`${fromName} paid ${toName}`}
                    </Text>
                    <Text
                      style={{
                        color: colors.textSecondary,
                        fontFamily: typography.fontFamily.regular,
                        fontSize: typography.sizes.xs,
                        marginTop: 2,
                      }}
                    >
                      {formatShortDate(settlement.settlementDate)}
                      {settlement.notes ? ` · ${settlement.notes}` : ''}
                    </Text>
                    {locked ? (
                      <Text
                        style={{
                          color: colors.warning,
                          fontFamily: typography.fontFamily.semiBold,
                          fontSize: typography.sizes.xs,
                          marginTop: 4,
                        }}
                      >
                        Locked (references removed member)
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.historyRight}>
                    <Text
                      style={{
                        color: colors.success,
                        fontFamily: typography.fontFamily.semiBold,
                        fontSize: typography.body.fontSize,
                        fontVariant: ['tabular-nums'],
                      }}
                    >
                      {formatPaiseToInr(settlement.amountPaise)}
                    </Text>

                    {hasPermission && !isArchived ? (
                      <Pressable
                        disabled={!canDelete}
                        onPress={() => setDeleteTarget(settlement)}
                        hitSlop={6}
                        style={{ opacity: canDelete ? 1 : 0.4, marginTop: 4 }}
                      >
                        <MaterialCommunityIcons
                          name="delete-outline"
                          size={18}
                          color={colors.danger}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      <ConfirmModal
        visible={Boolean(deleteTarget)}
        destructive
        loading={deleting}
        title="Delete settlement?"
        message="This will soft-delete the settlement record and recalculate group balances."
        confirmLabel="Delete"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDeleteSettlement}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  sectionCard: {
    borderWidth: 1,
    borderRadius: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  smallBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  suggestionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  settleBtn: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  historyRight: {
    alignItems: 'flex-end',
  },
});

module.exports = GroupBalancesScreen;
module.exports.GroupBalancesScreen = GroupBalancesScreen;
