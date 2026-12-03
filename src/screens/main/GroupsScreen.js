const React = require('react');
const { View, Text, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const BalanceText = require('../../components/BalanceText');
const EmptyState = require('../../components/EmptyState');
const { formatPaiseToInr } = require('../../calculations/money');
const { computeUserDashboardStats } = require('../shared/groupHelpers');

function GroupsScreen({ navigation }) {
  const { colors, spacing, typography } = useTheme();
  const { isOnline } = useNetwork();

  const user = useSelector((state) => state.auth?.user);
  const groups = useSelector((state) => state.groups?.items || []);
  const membersByGroupId = useSelector((state) => state.groups?.membersByGroupId || {});
  const expensesByGroupId = useSelector((state) => state.ledger?.expensesByGroupId || {});
  const settlementsByGroupId = useSelector((state) => state.ledger?.settlementsByGroupId || {});

  const [filter, setFilter] = React.useState('ACTIVE');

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

  const filteredGroups = React.useMemo(
    () =>
      groups.filter((g) => {
        if (!g) return false;
        const status = g.status || 'ACTIVE';
        return filter === 'ARCHIVED' ? status === 'ARCHIVED' : status !== 'ARCHIVED';
      }),
    [groups, filter]
  );

  return (
    <ScreenShell
      title="Groups"
      subtitle="Shared INR ledgers"
      showBack={false}
      edges={['top', 'left', 'right']}
    >
      <View style={[styles.topActions, { gap: spacing.sm, marginBottom: spacing.md }]}>
        <Pressable
          disabled={!isOnline}
          onPress={() => navigation.navigate('CreateGroup')}
          style={({ pressed }) => [
            styles.actionBtn,
            {
              backgroundColor: colors.primary,
              opacity: !isOnline ? 0.5 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <MaterialCommunityIcons name="plus" size={18} color={colors.textPrimary} />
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
            styles.actionBtn,
            styles.outlineBtn,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              opacity: !isOnline ? 0.5 : pressed ? 0.8 : 1,
            },
          ]}
        >
          <MaterialCommunityIcons name="ticket-outline" size={18} color={colors.primary} />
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

      <View
        style={[
          styles.segmentWrap,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            marginBottom: spacing.md,
          },
        ]}
      >
        {[
          { key: 'ACTIVE', label: `Active (${stats.activeGroupCount})` },
          { key: 'ARCHIVED', label: `Archived (${stats.archivedGroupCount})` },
        ].map((tab) => {
          const selected = filter === tab.key;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setFilter(tab.key)}
              style={[
                styles.segmentBtn,
                selected && { backgroundColor: colors.primary },
              ]}
            >
              <Text
                style={{
                  color: selected ? colors.textPrimary : colors.textSecondary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {filteredGroups.length === 0 ? (
        <EmptyState
          icon={filter === 'ARCHIVED' ? 'archive-outline' : 'account-group-outline'}
          title={filter === 'ARCHIVED' ? 'No archived groups' : 'No active groups'}
          description={
            filter === 'ARCHIVED'
              ? 'Archived groups appear here in read-only mode.'
              : 'Create a new group or join one with an invite code to track shared INR expenses.'
          }
          actionLabel={filter === 'ACTIVE' && isOnline ? 'Create Group' : undefined}
          onAction={
            filter === 'ACTIVE' && isOnline
              ? () => navigation.navigate('CreateGroup')
              : undefined
          }
          secondaryActionLabel={filter === 'ACTIVE' && isOnline ? 'Join Group' : undefined}
          onSecondaryAction={
            filter === 'ACTIVE' && isOnline
              ? () => navigation.navigate('JoinGroup')
              : undefined
          }
        />
      ) : (
        <View style={{ gap: spacing.sm }}>
          {filteredGroups.map((group) => {
            const members = Array.isArray(membersByGroupId[group.id])
              ? membersByGroupId[group.id]
              : [];
            const activeMembersCount = members.filter((m) => m && m.status !== 'REMOVED').length;
            const displayMemberCount =
              activeMembersCount > 0
                ? activeMembersCount
                : Array.isArray(group.memberUserIds)
                  ? group.memberUserIds.length
                  : 1;
            const groupStats = stats.byGroupId[group.id] || {
              totalExpensesPaise: 0,
              userNetPaise: 0,
            };
            const isArchived = group.status === 'ARCHIVED';

            return (
              <Pressable
                key={group.id}
                onPress={() => navigation.navigate('GroupDetail', { groupId: group.id })}
                style={({ pressed }) => [
                  styles.groupCard,
                  {
                    backgroundColor: colors.cardBg,
                    borderColor: colors.border,
                    padding: spacing.md,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <View style={styles.groupHeader}>
                  <View style={styles.groupTitleWrap}>
                    <Text
                      numberOfLines={1}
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
                        numberOfLines={1}
                        style={{
                          color: colors.textSecondary,
                          fontFamily: typography.fontFamily.regular,
                          fontSize: typography.sizes.xs,
                          marginTop: 2,
                        }}
                      >
                        {group.description}
                      </Text>
                    ) : null}
                  </View>

                  <View
                    style={[
                      styles.statusBadge,
                      {
                        borderColor: isArchived ? colors.warning : colors.border,
                        backgroundColor: colors.cardBgSecondary,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: isArchived ? colors.warning : colors.textSecondary,
                        fontFamily: typography.fontFamily.semiBold,
                        fontSize: typography.sizes.xs,
                      }}
                    >
                      {isArchived ? 'ARCHIVED' : 'ACTIVE'}
                    </Text>
                  </View>
                </View>

                <View
                  style={[
                    styles.groupMetaRow,
                    {
                      borderTopColor: colors.border,
                      marginTop: spacing.md,
                      paddingTop: spacing.sm,
                    },
                  ]}
                >
                  <View>
                    <Text
                      style={{
                        color: colors.textMuted,
                        fontFamily: typography.fontFamily.regular,
                        fontSize: typography.sizes.xs,
                      }}
                    >
                      {`${displayMemberCount} member${displayMemberCount === 1 ? '' : 's'} · Total ${formatPaiseToInr(groupStats.totalExpensesPaise)}`}
                    </Text>
                  </View>

                  <View style={styles.netWrap}>
                    <Text
                      style={{
                        color: colors.textSecondary,
                        fontFamily: typography.fontFamily.regular,
                        fontSize: typography.sizes.xs,
                      }}
                    >
                      {groupStats.userNetPaise > 0
                        ? 'Owed to you'
                        : groupStats.userNetPaise < 0
                          ? 'You owe'
                          : 'Settled'}
                    </Text>
                    <BalanceText
                      paise={groupStats.userNetPaise}
                      showSign
                      variant="body"
                    />
                  </View>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  topActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  actionBtn: {
    flex: 1,
    minWidth: 135,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    borderRadius: 12,
    gap: 6,
    paddingHorizontal: 12,
  },
  outlineBtn: {
    borderWidth: 1,
  },
  segmentWrap: {
    flexDirection: 'row',
    borderWidth: 1,
    borderRadius: 12,
    padding: 3,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupCard: {
    borderWidth: 1,
    borderRadius: 14,
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  groupTitleWrap: {
    flex: 1,
  },
  statusBadge: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  groupMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    gap: 8,
  },
  netWrap: {
    alignItems: 'flex-end',
  },
});

module.exports = GroupsScreen;
module.exports.GroupsScreen = GroupsScreen;
