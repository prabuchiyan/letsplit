const React = require('react');
const { View, Text, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const ConfirmModal = require('../../components/ConfirmModal');
const EmptyState = require('../../components/EmptyState');
const { formatPaiseToInr } = require('../../calculations/money');
const { cacheRepository } = require('../../database/cacheRepository');
const { queueRepository } = require('../../database/queueRepository');
const { softDeleteExpense } = require('../../services/expenseService');
const { setGroupExpenses } = require('../../redux/slices/ledgerSlice');
const { setSyncStatus } = require('../../redux/slices/syncSlice');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');
const {
  buildMembersById,
  formatShortDate,
  getMemberDisplayName,
  getRemovedMemberSet,
  isExpenseLocked,
  isGroupAdminForUid,
} = require('../shared/groupHelpers');

function ExpenseDetailScreen({ navigation, route }) {
  const { groupId, expenseId } = route?.params || {};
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
  const expense = useSelector((state) =>
    (state.ledger?.expensesByGroupId?.[groupId] || []).find(
      (e) => e && e.id === expenseId
    )
  );

  const [confirmMode, setConfirmMode] = React.useState(null); // null | 'DELETE' | 'DISCARD'
  const [actionBusy, setActionBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);
  const [queueError, setQueueError] = React.useState(null);

  const membersById = React.useMemo(() => buildMembersById(members), [members]);
  const removedSet = React.useMemo(
    () => getRemovedMemberSet(group, members),
    [group, members]
  );
  const isAdmin = React.useMemo(
    () => isGroupAdminForUid(group, members, user?.uid),
    [group, members, user?.uid]
  );

  const isPending = expense?.syncStatus === 'PENDING';
  const isFailed = expense?.syncStatus === 'FAILED';

  React.useEffect(() => {
    if (!expenseId || (!isPending && !isFailed)) {
      setQueueError(null);
      return;
    }
    try {
      const queueItem = queueRepository().getQueueItemForExpense(expenseId);
      setQueueError(queueItem && queueItem.lastError ? queueItem.lastError : null);
    } catch (_err) {
      setQueueError(null);
    }
  }, [expenseId, isPending, isFailed]);

  const handleConfirmAction = React.useCallback(async () => {
    if (!expense || !confirmMode) return;
    setActionBusy(true);
    setErrorMsg(null);

    if (confirmMode === 'DISCARD') {
      try {
        const queueRepo = queueRepository();
        const res = queueRepo.discardOfflineExpense(expenseId);
        const targetGroupId = res.groupId || groupId;
        if (targetGroupId) {
          dispatch(
            setGroupExpenses({
              groupId: targetGroupId,
              expenses: cacheRepository().getAllActiveExpenses(targetGroupId),
            })
          );
        }
        const counts = queueRepo.hasUnsyncedItems();
        const pendingCount = Number(counts.pendingCount || 0);
        const failedCount = Number(counts.failedCount || 0);
        const remainingFailed = queueRepo
          .getPendingQueueItems({ includeFailed: true })
          .filter((item) => item.status === 'FAILED');
        dispatch(
          setSyncStatus({
            status: failedCount > 0 ? 'ERROR' : 'IDLE',
            pendingCount,
            failedCount,
            lastError: remainingFailed.length > 0 ? remainingFailed[0].lastError || null : null,
          })
        );
        setConfirmMode(null);
        setActionBusy(false);
        navigation.goBack();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setConfirmMode(null);
        setActionBusy(false);
      }
      return;
    }

    if (!user?.uid) {
      setConfirmMode(null);
      setActionBusy(false);
      return;
    }

    try {
      await softDeleteExpense({
        groupId,
        expenseId,
        expectedVersion: expense.version || 1,
        currentUid: user.uid,
        isAdmin,
        groupRemovedMemberIds: Array.from(removedSet),
        isOnline,
        dispatch,
      });
      setConfirmMode(null);
      setActionBusy(false);
      navigation.goBack();
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Deleting expenses requires an online connection.'
        )
      );
      setConfirmMode(null);
      setActionBusy(false);
    }
  }, [
    expense,
    confirmMode,
    expenseId,
    groupId,
    dispatch,
    navigation,
    user?.uid,
    isAdmin,
    removedSet,
    isOnline,
    reportNetworkFailure,
  ]);

  if (!expense || expense.deletedAt != null) {
    return (
      <ScreenShell title="Expense Detail" subtitle={group?.name || ''}>
        <EmptyState
          icon="receipt-text-outline"
          title="Expense not found"
          description="This expense may have been deleted."
          actionLabel="Go Back"
          onAction={() => navigation.goBack()}
        />
      </ScreenShell>
    );
  }

  const isArchived = group?.status === 'ARCHIVED';
  const locked = isExpenseLocked(expense, removedSet);
  const hasPermission = expense.createdByUid === user?.uid || isAdmin;
  const canEdit = hasPermission && !isArchived && isOnline && !isPending && !isFailed;
  const canDelete = canEdit && !locked;
  const canDiscard = isFailed || isPending;

  const payerMember = membersById[expense.paidByMemberId];
  const splitEntries = Object.entries(expense.splits || {});

  return (
    <ScreenShell
      title="Expense Detail"
      subtitle={group?.name || 'INR Expense'}
      error={errorMsg}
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
        <View style={styles.heroTop}>
          <Text
            style={{
              flex: 1,
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.headingSemiBold,
              fontSize: typography.h2.fontSize,
            }}
          >
            {expense.description}
          </Text>
          <View
            style={[
              styles.statusBadge,
              {
                borderColor: isFailed
                  ? colors.danger
                  : isPending
                    ? colors.warning
                    : colors.success,
                backgroundColor: colors.cardBgSecondary,
              },
            ]}
          >
            <Text
              style={{
                color: isFailed
                  ? colors.danger
                  : isPending
                    ? colors.warning
                    : colors.success,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              {isFailed ? 'Sync failed' : isPending ? 'Pending sync' : 'Synced'}
            </Text>
          </View>
        </View>

        <Text
          style={{
            color: colors.textPrimary,
            fontFamily: typography.fontFamily.heading,
            fontSize: typography.h1.fontSize,
            marginTop: spacing.sm,
            fontVariant: ['tabular-nums'],
          }}
        >
          {formatPaiseToInr(expense.amountPaise)}
        </Text>

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.caption.fontSize,
            marginTop: spacing.xs,
          }}
        >
          {`Paid by ${getMemberDisplayName(membersById, expense.paidByMemberId)}${
            payerMember?.type === 'GUEST' ? ' (Guest)' : ''
          }`}
        </Text>

        <Text
          style={{
            color: colors.textMuted,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.sizes.xs,
            marginTop: 4,
          }}
        >
          {`${formatShortDate(expense.expenseDate)} · ${expense.splitType || 'EQUAL'} split`}
          {expense.category ? ` · ${expense.category}` : ''}
          {` · v${expense.version || 1}`}
        </Text>

        {expense.notes ? (
          <View
            style={[
              styles.notesBox,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.border,
                padding: spacing.sm,
                marginTop: spacing.md,
              },
            ]}
          >
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.caption.fontSize,
              }}
            >
              {expense.notes}
            </Text>
          </View>
        ) : null}
      </View>

      {isFailed || isPending ? (
        <View
          style={[
            styles.lockBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: isFailed ? colors.danger : colors.warning,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons
            name={isFailed ? 'alert-circle-outline' : 'cloud-upload-outline'}
            size={18}
            color={isFailed ? colors.danger : colors.warning}
          />
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: isFailed ? colors.danger : colors.warning,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.caption.fontSize,
              }}
            >
              {isFailed ? 'Sync failed' : 'Unsynced offline expense'}
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
                marginTop: 2,
              }}
            >
              {queueError
                ? `Reason: ${queueError}`
                : isFailed
                  ? 'This expense could not sync to the cloud. You can retry from the sync banner or discard it.'
                  : 'Saved locally on this device. It will sync automatically online, or you can discard it.'}
            </Text>
          </View>
        </View>
      ) : null}

      {locked ? (
        <View
          style={[
            styles.lockBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.warning,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="lock-outline" size={18} color={colors.warning} />
          <Text
            style={{
              flex: 1,
              color: colors.warning,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            This expense references a removed member. Amounts, participants, and deletion are locked; only Description, Category, and Notes may be edited.
          </Text>
        </View>
      ) : null}

      <View
        style={[
          styles.heroCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.md,
            marginBottom: spacing.lg,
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
          Split Breakdown ({splitEntries.length})
        </Text>

        <View style={{ gap: spacing.xs }}>
          {splitEntries.map(([memberId, sharePaise]) => {
            const member = membersById[memberId];
            return (
              <View
                key={memberId}
                style={[
                  styles.splitRow,
                  {
                    backgroundColor: colors.cardBgSecondary,
                    borderColor: colors.border,
                    padding: spacing.md,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.medium,
                    fontSize: typography.body.fontSize,
                  }}
                >
                  {getMemberDisplayName(membersById, memberId)}
                  {member?.type === 'GUEST' ? ' (Guest)' : ''}
                  {member?.status === 'REMOVED' ? ' (Removed)' : ''}
                </Text>
                <Text
                  style={{
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.body.fontSize,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {formatPaiseToInr(sharePaise)}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {hasPermission && !isArchived ? (
        <View style={[styles.actionsRow, { gap: spacing.sm }]}>
          <Pressable
            disabled={!canEdit}
            onPress={() =>
              navigation.navigate('AddEditExpense', { groupId, expenseId })
            }
            style={({ pressed }) => [
              styles.actionBtn,
              {
                backgroundColor: colors.primary,
                opacity: !canEdit ? 0.5 : pressed ? 0.85 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="pencil-outline" size={18} color={colors.textPrimary} />
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              Edit
            </Text>
          </Pressable>

          <Pressable
            disabled={!canDelete}
            onPress={() => setConfirmMode('DELETE')}
            style={({ pressed }) => [
              styles.actionBtn,
              styles.deleteBtn,
              {
                backgroundColor: colors.cardBg,
                borderColor: canDelete ? colors.danger : colors.border,
                opacity: !canDelete ? 0.5 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons
              name="delete-outline"
              size={18}
              color={canDelete ? colors.danger : colors.textMuted}
            />
            <Text
              style={{
                color: canDelete ? colors.danger : colors.textMuted,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              Delete
            </Text>
          </Pressable>
        </View>
      ) : null}

      {hasPermission && !isArchived && (!isOnline || isPending || isFailed) ? (
        <Text
          style={{
            color: colors.textMuted,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.sizes.xs,
            marginTop: spacing.sm,
          }}
        >
          {isPending || isFailed
            ? 'Sync this offline expense before editing or deleting it, or discard it below.'
            : 'Editing and deleting expenses require an online connection.'}
        </Text>
      ) : null}

      {canDiscard ? (
        <Pressable
          onPress={() => setConfirmMode('DISCARD')}
          style={({ pressed }) => [
            styles.discardBtn,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.danger,
              marginTop: spacing.md,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <MaterialCommunityIcons name="trash-can-outline" size={18} color={colors.danger} />
          <Text
            style={{
              color: colors.danger,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.body.fontSize,
            }}
          >
            Discard Unsynced Expense
          </Text>
        </Pressable>
      ) : null}

      <ConfirmModal
        visible={Boolean(confirmMode)}
        destructive
        loading={actionBusy}
        title={
          confirmMode === 'DISCARD'
            ? 'Discard unsynced expense?'
            : 'Delete this expense?'
        }
        message={
          confirmMode === 'DISCARD'
            ? 'This permanently removes this unsynced local expense from your device and updates group balances.'
            : 'This soft-deletes the expense and updates all member balances.'
        }
        confirmLabel={confirmMode === 'DISCARD' ? 'Discard' : 'Delete'}
        onCancel={() => setConfirmMode(null)}
        onConfirm={handleConfirmAction}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  heroCard: {
    borderWidth: 1,
    borderRadius: 16,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  statusBadge: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  notesBox: {
    borderWidth: 1,
    borderRadius: 10,
  },
  lockBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  splitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 10,
    gap: 10,
  },
  actionsRow: {
    flexDirection: 'row',
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    borderRadius: 12,
    gap: 6,
  },
  deleteBtn: {
    borderWidth: 1,
  },
  discardBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
});

module.exports = ExpenseDetailScreen;
module.exports.ExpenseDetailScreen = ExpenseDetailScreen;
