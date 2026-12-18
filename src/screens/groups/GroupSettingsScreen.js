const React = require('react');
const { View, Text, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const EmptyState = require('../../components/EmptyState');
const ConfirmModal = require('../../components/ConfirmModal');
const { calculateGroupBalances } = require('../../calculations/balanceEngine');
const {
  setGroupArchiveStatus,
  deleteGroupAsSoleAdmin,
} = require('../../services/groupService');
const { detachGroupSyncListeners } = require('../../services/syncService');
const { cacheRepository } = require('../../database/cacheRepository');
const { upsertGroup, removeGroup } = require('../../redux/slices/groupsSlice');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');
const { isGroupAdminForUid } = require('../shared/groupHelpers');

function GroupSettingsScreen({ navigation, route }) {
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

  const [confirmMode, setConfirmMode] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [isLeavingGroup, setIsLeavingGroup] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);

  const isAdmin = React.useMemo(
    () => isGroupAdminForUid(group, members, user?.uid),
    [group, members, user?.uid]
  );

  const isArchived = group?.status === 'ARCHIVED';

  const activeRegisteredMembers = React.useMemo(
    () =>
      members.filter(
        (m) => m && m.status !== 'REMOVED' && (m.type || 'REGISTERED') === 'REGISTERED'
      ),
    [members]
  );

  const allMembersZeroBalance = React.useMemo(() => {
    const activeExp = expenses.filter((e) => e && e.deletedAt == null);
    const activeSet = settlements.filter((s) => s && s.deletedAt == null);
    const { memberBalances } = calculateGroupBalances({
      members,
      expenses: activeExp,
      settlements: activeSet,
    });
    return Object.values(memberBalances).every((b) => b === 0);
  }, [members, expenses, settlements]);

  const isSoleRegisteredAdmin =
    isAdmin &&
    activeRegisteredMembers.length <= 1 &&
    (!Array.isArray(group?.memberUserIds) || group.memberUserIds.length <= 1);

  const canDelete = isOnline && isSoleRegisteredAdmin && allMembersZeroBalance;

  const handleConfirm = React.useCallback(async () => {
    if (!group || !confirmMode) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (confirmMode === 'ARCHIVE') {
        const nextStatus = isArchived ? 'ACTIVE' : 'ARCHIVED';
        await setGroupArchiveStatus({ groupId, status: nextStatus });
        dispatch(upsertGroup({ id: groupId, status: nextStatus }));
        setConfirmMode(null);
      } else if (confirmMode === 'DELETE') {
        const restoreSyncListeners = detachGroupSyncListeners(groupId);
        try {
          await deleteGroupAsSoleAdmin({
            groupId,
            allMembersZeroBalance,
            actingUid: user?.uid,
            members,
            expenses: expenses.filter((e) => e && e.deletedAt == null),
            settlements: settlements.filter((s) => s && s.deletedAt == null),
          });
        } catch (deleteErr) {
          restoreSyncListeners();
          throw deleteErr;
        }
        cacheRepository().removeGroupCache(groupId, { forceClearQueue: true });
        setIsLeavingGroup(true);
        setConfirmMode(null);
        setBusy(false);
        navigation.navigate('MainTabs', { tab: 'Groups' });
        dispatch(removeGroup(groupId));
        return;
      }
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Group settings changes require an online connection.'
        )
      );
      setConfirmMode(null);
    } finally {
      setBusy(false);
    }
  }, [
    group,
    confirmMode,
    isArchived,
    groupId,
    dispatch,
    allMembersZeroBalance,
    user?.uid,
    members,
    expenses,
    settlements,
    navigation,
    reportNetworkFailure,
  ]);

  if (isLeavingGroup) {
    return (
      <ScreenShell
        title="Group Settings"
        subtitle="Returning to groups..."
        showBack={false}
        loading
        loadingText="Group deleted. Returning to groups..."
      />
    );
  }

  if (!group) {
    return (
      <ScreenShell title="Group Settings" subtitle="Group unavailable">
        <EmptyState
          icon="account-group-outline"
          title="Group unavailable"
          description="This group may have been deleted, is still syncing, or you no longer have access."
          actionLabel="Back to Groups"
          onAction={() => navigation.navigate('MainTabs', { tab: 'Groups' })}
        />
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      title="Group Settings"
      subtitle={group.name}
      error={errorMsg}
    >
      <View
        style={[
          styles.card,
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
          {group.name}
        </Text>
        {group.description ? (
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.caption.fontSize,
              marginTop: spacing.xs,
            }}
          >
            {group.description}
          </Text>
        ) : null}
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
              color: isArchived ? colors.warning : colors.success,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.sizes.xs,
            }}
          >
            {isArchived ? 'ARCHIVED' : 'ACTIVE'}
          </Text>
        </View>
      </View>

      <Pressable
        onPress={() => navigation.navigate('CsvExport', { groupId })}
        style={({ pressed }) => [
          styles.actionCard,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.md,
            marginBottom: spacing.md,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={styles.actionLeft}>
          <MaterialCommunityIcons name="file-export-outline" size={20} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              Export Group Data (CSV / JSON)
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
              }}
            >
              Download a backup before archiving or deleting
            </Text>
          </View>
        </View>
        <MaterialCommunityIcons name="chevron-right" size={20} color={colors.textSecondary} />
      </Pressable>

      {isAdmin ? (
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.lg,
              gap: spacing.md,
            },
          ]}
        >
          <View>
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.headingSemiBold,
                fontSize: typography.h3.fontSize,
                marginBottom: 4,
              }}
            >
              Admin Controls
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
              }}
            >
              Archiving switches the group to read-only mode. Only the sole remaining registered admin can permanently delete a settled group.
            </Text>
          </View>

          <Pressable
            disabled={!isOnline}
            onPress={() => setConfirmMode('ARCHIVE')}
            style={({ pressed }) => [
              styles.btn,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.warning,
                borderWidth: 1,
                opacity: !isOnline ? 0.5 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons
              name={isArchived ? 'archive-arrow-up-outline' : 'archive-outline'}
              size={18}
              color={colors.warning}
            />
            <Text
              style={{
                color: colors.warning,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              {isArchived ? 'Unarchive Group' : 'Archive Group'}
            </Text>
          </Pressable>

          <View>
            <Pressable
              disabled={!canDelete}
              onPress={() => setConfirmMode('DELETE')}
              style={({ pressed }) => [
                styles.btn,
                {
                  backgroundColor: colors.cardBgSecondary,
                  borderColor: canDelete ? colors.danger : colors.border,
                  borderWidth: 1,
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
                Delete Group Permanently
              </Text>
            </Pressable>

            {!canDelete ? (
              <Text
                style={{
                  color: colors.textMuted,
                  fontFamily: typography.fontFamily.regular,
                  fontSize: typography.sizes.xs,
                  marginTop: 6,
                }}
              >
                {!isOnline
                  ? 'Requires online connection.'
                  : !isSoleRegisteredAdmin
                    ? 'Delete is enabled only when you are the sole active registered member.'
                    : 'All member balances must be ₹0.00 before deleting.'}
              </Text>
            ) : null}
          </View>
        </View>
      ) : (
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.md,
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
            Only group admins can archive, unarchive, or delete this group.
          </Text>
        </View>
      )}

      <ConfirmModal
        visible={Boolean(confirmMode)}
        destructive={confirmMode === 'DELETE'}
        loading={busy}
        title={
          confirmMode === 'DELETE'
            ? 'Delete group permanently?'
            : isArchived
              ? 'Unarchive this group?'
              : 'Archive this group?'
        }
        message={
          confirmMode === 'DELETE'
            ? 'This permanently deletes the group document. Export a JSON/CSV backup first if you want a personal record.'
            : isArchived
              ? 'Members will be able to add expenses and record settlements again.'
              : 'Archived groups remain visible for viewing and unsettled balance totals, but block new expenses and edits.'
        }
        confirmLabel={
          confirmMode === 'DELETE'
            ? 'Delete Group'
            : isArchived
              ? 'Unarchive'
              : 'Archive'
        }
        onCancel={() => setConfirmMode(null)}
        onConfirm={handleConfirm}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 16,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 14,
    gap: 10,
  },
  actionLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    borderRadius: 12,
    gap: 8,
  },
});

module.exports = GroupSettingsScreen;
module.exports.GroupSettingsScreen = GroupSettingsScreen;
