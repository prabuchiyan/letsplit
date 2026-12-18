const React = require('react');
const {
  View,
  Text,
  TextInput,
  Pressable,
  Share,
  Platform,
  ActivityIndicator,
  StyleSheet,
} = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const BalanceText = require('../../components/BalanceText');
const ConfirmModal = require('../../components/ConfirmModal');
const { calculateGroupBalances } = require('../../calculations/balanceEngine');
const {
  addGuestMember,
  removeMember,
  leaveGroupVoluntarily,
  promoteMemberToAdmin,
} = require('../../services/groupService');
const {
  createGroupInvite,
  listGroupInvites,
  revokeGroupInvite,
} = require('../../services/inviteService');
const { detachGroupSyncListeners } = require('../../services/syncService');
const { cacheRepository } = require('../../database/cacheRepository');
const { removeGroup, setGroupMembers } = require('../../redux/slices/groupsSlice');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');
const { shareInviteMessage } = require('../../utils/platformHelpers');
const {
  findMemberForUid,
  isGroupAdminForUid,
  normalizeMemberForRedux,
} = require('../shared/groupHelpers');

function GroupMembersScreen({ navigation, route }) {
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

  const [guestName, setGuestName] = React.useState('');
  const [addingGuest, setAddingGuest] = React.useState(false);

  const [inviteLabel, setInviteLabel] = React.useState('');
  const [claimMemberId, setClaimMemberId] = React.useState(null);
  const [creatingInvite, setCreatingInvite] = React.useState(false);
  const [generatedInvite, setGeneratedInvite] = React.useState(null);

  const [invites, setInvites] = React.useState([]);
  const [loadingInvites, setLoadingInvites] = React.useState(false);
  const [showRemoved, setShowRemoved] = React.useState(false);

  const [busyAction, setBusyAction] = React.useState(false);
  const [confirmState, setConfirmState] = React.useState(null);
  const [errorMsg, setErrorMsg] = React.useState(null);
  const [infoMsg, setInfoMsg] = React.useState(null);

  const isMountedRef = React.useRef(true);
  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isArchived = group?.status === 'ARCHIVED';
  const currentMember = React.useMemo(
    () => findMemberForUid(members, user?.uid),
    [members, user?.uid]
  );
  const isAdmin = React.useMemo(
    () => isGroupAdminForUid(group, members, user?.uid),
    [group, members, user?.uid]
  );

  const activeMembers = React.useMemo(
    () => members.filter((m) => m && m.status !== 'REMOVED'),
    [members]
  );
  const removedMembers = React.useMemo(
    () => members.filter((m) => m && m.status === 'REMOVED'),
    [members]
  );
  const activeGuests = React.useMemo(
    () => activeMembers.filter((m) => m.type === 'GUEST'),
    [activeMembers]
  );
  const activeAdminsCount = React.useMemo(
    () => activeMembers.filter((m) => m.role === 'ADMIN').length,
    [activeMembers]
  );

  const { memberBalances } = React.useMemo(() => {
    const activeExp = expenses.filter((e) => e && e.deletedAt == null);
    const activeSet = settlements.filter((s) => s && s.deletedAt == null);
    return calculateGroupBalances({
      members,
      expenses: activeExp,
      settlements: activeSet,
    });
  }, [members, expenses, settlements]);

  const loadInvites = React.useCallback(async () => {
    if (!groupId || !isAdmin || !isOnline) {
      return;
    }
    setLoadingInvites(true);
    try {
      const list = await listGroupInvites(groupId);
      if (isMountedRef.current) {
        setInvites(list);
      }
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      // Ignore silent invite refresh error when offline or unavailable.
    } finally {
      if (isMountedRef.current) {
        setLoadingInvites(false);
      }
    }
  }, [groupId, isAdmin, isOnline, reportNetworkFailure]);

  React.useEffect(() => {
    loadInvites();
  }, [loadInvites]);

  const handleAddGuest = React.useCallback(async () => {
    if (!isOnline || isArchived || !isAdmin) return;
    const trimmed = guestName.trim();
    if (!trimmed) {
      setErrorMsg('Enter a guest name.');
      return;
    }

    setErrorMsg(null);
    setInfoMsg(null);
    setAddingGuest(true);
    try {
      const newMember = await addGuestMember({
        groupId,
        displayName: trimmed,
        adminUid: user.uid,
      });
      const normalizedMember = normalizeMemberForRedux(newMember);
      const deduped = [
        ...members.filter((m) => m.id !== normalizedMember.id),
        normalizedMember,
      ];
      dispatch(setGroupMembers({ groupId, members: deduped }));
      setGuestName('');
      setInfoMsg(`Added guest "${trimmed}".`);
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(err, 'Connection lost. Adding a guest requires an online connection.')
      );
    } finally {
      setAddingGuest(false);
    }
  }, [
    isOnline,
    isArchived,
    isAdmin,
    guestName,
    groupId,
    user?.uid,
    members,
    dispatch,
    reportNetworkFailure,
  ]);

  const handleCreateInvite = React.useCallback(async () => {
    if (!isOnline || isArchived || !isAdmin || !group) return;
    setErrorMsg(null);
    setInfoMsg(null);
    setCreatingInvite(true);
    try {
      const created = await createGroupInvite({
        groupId,
        groupName: group.name,
        adminUid: user.uid,
        label: inviteLabel.trim(),
        claimMemberId,
        maxUses: claimMemberId ? 1 : 5,
        expiresInDays: 7,
      });
      setGeneratedInvite({
        rawCode: created.rawCode,
        claimMemberId,
      });
      setInviteLabel('');
      setClaimMemberId(null);
      await loadInvites();
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Creating an invite requires an online connection.'
        )
      );
    } finally {
      setCreatingInvite(false);
    }
  }, [
    isOnline,
    isArchived,
    isAdmin,
    group,
    groupId,
    user?.uid,
    inviteLabel,
    claimMemberId,
    loadInvites,
    reportNetworkFailure,
  ]);

  const handleShareInvite = React.useCallback(async () => {
    if (!generatedInvite?.rawCode || !group) return;
    try {
      const outcome = await shareInviteMessage({
        code: generatedInvite.rawCode,
        message: `Join "${group.name}" on LetSplit using invite code: ${generatedInvite.rawCode}`,
        Platform,
        Share,
      });
      if (outcome === 'copied') {
        setInfoMsg(`Copied invite code ${generatedInvite.rawCode} to clipboard.`);
      }
    } catch (_err) {
      // User dismissed share sheet.
    }
  }, [generatedInvite, group]);

  const handleConfirmAction = React.useCallback(async () => {
    if (!confirmState) return;
    setBusyAction(true);
    setErrorMsg(null);
    setInfoMsg(null);

    try {
      if (confirmState.type === 'PROMOTE') {
        await promoteMemberToAdmin({
          groupId,
          targetMemberId: confirmState.member.id,
        });
        setInfoMsg(`${confirmState.member.displayName} promoted to Admin.`);
      } else if (confirmState.type === 'REMOVE') {
        const net = memberBalances[confirmState.member.id] ?? 0;
        await removeMember({
          groupId,
          targetMemberId: confirmState.member.id,
          memberNetBalancePaise: net,
          actingUid: user.uid,
          members,
          expenses,
          settlements,
        });
        setInfoMsg(`Removed ${confirmState.member.displayName}.`);
      } else if (confirmState.type === 'LEAVE') {
        const myId = currentMember?.id || user.uid;
        const net = memberBalances[myId] ?? 0;
        const restoreSyncListeners = detachGroupSyncListeners(groupId);
        try {
          await leaveGroupVoluntarily({
            groupId,
            memberId: myId,
            uid: user.uid,
            memberNetBalancePaise: net,
            members,
            expenses,
            settlements,
          });
        } catch (leaveErr) {
          restoreSyncListeners();
          throw leaveErr;
        }
        cacheRepository().removeGroupCache(groupId, { forceClearQueue: true });
        setConfirmState(null);
        setBusyAction(false);
        navigation.navigate('MainTabs', { tab: 'Groups' });
        dispatch(removeGroup(groupId));
        return;
      } else if (confirmState.type === 'REVOKE_INVITE') {
        await revokeGroupInvite({
          groupId,
          codeHash: confirmState.invite.codeHash,
        });
        await loadInvites();
        setInfoMsg('Invite code revoked.');
      }
      setConfirmState(null);
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(err, 'Connection lost. Please reconnect and try again.')
      );
      setConfirmState(null);
    } finally {
      setBusyAction(false);
    }
  }, [
    confirmState,
    groupId,
    memberBalances,
    user?.uid,
    members,
    expenses,
    settlements,
    currentMember?.id,
    dispatch,
    navigation,
    loadInvites,
    reportNetworkFailure,
  ]);

  const myMemberId = currentMember ? currentMember.id ?? currentMember.memberId : user?.uid;
  const myBalancePaise = myMemberId ? memberBalances[myMemberId] ?? 0 : 0;
  const canVoluntaryLeave =
    !isAdmin &&
    !isArchived &&
    isOnline &&
    currentMember?.type === 'REGISTERED' &&
    currentMember?.status === 'ACTIVE' &&
    myBalancePaise === 0;

  return (
    <ScreenShell
      title="Members & Invites"
      subtitle={group?.name || 'Group roster'}
      error={errorMsg}
    >
      {infoMsg ? (
        <View
          style={[
            styles.infoBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.success,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="check-circle-outline" size={18} color={colors.success} />
          <Text
            style={{
              flex: 1,
              color: colors.success,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            {infoMsg}
          </Text>
        </View>
      ) : null}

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
          Active Members ({activeMembers.length})
        </Text>

        <View style={{ gap: spacing.sm }}>
          {activeMembers.map((member) => {
            const net = memberBalances[member.id] ?? 0;
            const isSelf = member.userId === user?.uid;
            const isMemberAdmin = member.role === 'ADMIN';
            const isGuest = member.type === 'GUEST';
            const isSoleAdminSelf = isMemberAdmin && activeAdminsCount <= 1;
            const canRemoveThisMember =
              isAdmin && isOnline && !isArchived && net === 0 && !isSoleAdminSelf;

            return (
              <View
                key={member.id}
                style={[
                  styles.memberCard,
                  {
                    backgroundColor: colors.cardBgSecondary,
                    borderColor: colors.border,
                    padding: spacing.md,
                  },
                ]}
              >
                <View style={styles.memberTopRow}>
                  <View style={{ flex: 1 }}>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: colors.textPrimary,
                        fontFamily: typography.fontFamily.semiBold,
                        fontSize: typography.body.fontSize,
                      }}
                    >
                      {member.displayName}
                      {isSelf ? ' (You)' : ''}
                    </Text>
                    <View style={[styles.tagRow, { marginTop: 4, gap: 6 }]}>
                      <View
                        style={[
                          styles.tag,
                          {
                            borderColor: isMemberAdmin
                              ? colors.primary
                              : isGuest
                                ? colors.warning
                                : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: isMemberAdmin
                              ? colors.primary
                              : isGuest
                                ? colors.warning
                                : colors.textSecondary,
                            fontFamily: typography.fontFamily.semiBold,
                            fontSize: typography.sizes.xs,
                          }}
                        >
                          {isMemberAdmin ? 'ADMIN' : isGuest ? 'GUEST' : 'MEMBER'}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <BalanceText paise={net} showSign variant="body" />
                </View>

                {isAdmin && !isArchived ? (
                  <View style={[styles.memberActions, { marginTop: spacing.sm, gap: spacing.sm }]}>
                    {!isGuest && !isMemberAdmin ? (
                      <Pressable
                        disabled={!isOnline}
                        onPress={() =>
                          setConfirmState({
                            type: 'PROMOTE',
                            member,
                          })
                        }
                        style={({ pressed }) => [
                          styles.smallBtn,
                          {
                            borderColor: colors.primary,
                            opacity: !isOnline ? 0.5 : pressed ? 0.8 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: colors.primary,
                            fontFamily: typography.fontFamily.semiBold,
                            fontSize: typography.sizes.xs,
                          }}
                        >
                          Promote Admin
                        </Text>
                      </Pressable>
                    ) : null}

                    <Pressable
                      disabled={!canRemoveThisMember}
                      onPress={() =>
                        setConfirmState({
                          type: 'REMOVE',
                          member,
                        })
                      }
                      style={({ pressed }) => [
                        styles.smallBtn,
                        {
                          borderColor: canRemoveThisMember ? colors.danger : colors.border,
                          opacity: !canRemoveThisMember ? 0.5 : pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: canRemoveThisMember ? colors.danger : colors.textMuted,
                          fontFamily: typography.fontFamily.semiBold,
                          fontSize: typography.sizes.xs,
                        }}
                      >
                        Remove
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                {isAdmin && !isArchived && net !== 0 ? (
                  <Text
                    style={{
                      color: colors.textMuted,
                      fontFamily: typography.fontFamily.regular,
                      fontSize: typography.sizes.xs,
                      marginTop: 4,
                    }}
                  >
                    Settle ₹0 balance before removing this member.
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>

        {removedMembers.length > 0 ? (
          <View style={{ marginTop: spacing.md }}>
            <Pressable
              onPress={() => setShowRemoved((prev) => !prev)}
              style={styles.removedToggle}
            >
              <Text
                style={{
                  color: colors.textSecondary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                {showRemoved
                  ? `Hide Removed Members (${removedMembers.length})`
                  : `Show Removed Members (${removedMembers.length})`}
              </Text>
              <MaterialCommunityIcons
                name={showRemoved ? 'chevron-up' : 'chevron-down'}
                size={18}
                color={colors.textSecondary}
              />
            </Pressable>

            {showRemoved ? (
              <View style={{ gap: spacing.xs, marginTop: spacing.sm }}>
                {removedMembers.map((member) => (
                  <View
                    key={member.id}
                    style={[
                      styles.removedRow,
                      {
                        backgroundColor: colors.bg,
                        borderColor: colors.border,
                        padding: spacing.sm,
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
                      {member.displayName}
                    </Text>
                    <Text
                      style={{
                        color: colors.danger,
                        fontFamily: typography.fontFamily.semiBold,
                        fontSize: typography.sizes.xs,
                      }}
                    >
                      REMOVED
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {isAdmin ? (
        <>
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
                marginBottom: spacing.xs,
              }}
            >
              Add Guest Member
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
                marginBottom: spacing.sm,
              }}
            >
              Track expenses for someone who has not created an account yet.
            </Text>

            <View style={[styles.inlineInputRow, { gap: spacing.sm }]}>
              <TextInput
                value={guestName}
                onChangeText={setGuestName}
                placeholder="Guest name"
                placeholderTextColor={colors.textMuted}
                editable={isOnline && !isArchived && !addingGuest}
                style={[
                  styles.input,
                  {
                    flex: 1,
                    backgroundColor: colors.bg,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.regular,
                    fontSize: typography.body.fontSize,
                  },
                ]}
              />
              <Pressable
                disabled={!isOnline || isArchived || addingGuest}
                onPress={handleAddGuest}
                style={({ pressed }) => [
                  styles.inlineBtn,
                  {
                    backgroundColor: colors.primary,
                    opacity: !isOnline || isArchived || addingGuest ? 0.5 : pressed ? 0.85 : 1,
                  },
                ]}
              >
                {addingGuest ? (
                  <ActivityIndicator size="small" color={colors.textPrimary} />
                ) : (
                  <Text
                    style={{
                      color: colors.textPrimary,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.caption.fontSize,
                    }}
                  >
                    Add Guest
                  </Text>
                )}
              </Pressable>
            </View>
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
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.headingSemiBold,
                fontSize: typography.h3.fontSize,
                marginBottom: spacing.xs,
              }}
            >
              Invite Codes
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
                marginBottom: spacing.sm,
              }}
            >
              Create a general invite or link one to an active guest so they claim that guest profile.
            </Text>

            <TextInput
              value={inviteLabel}
              onChangeText={setInviteLabel}
              placeholder="Optional label (e.g., For Rohan)"
              placeholderTextColor={colors.textMuted}
              editable={isOnline && !isArchived && !creatingInvite}
              style={[
                styles.input,
                {
                  backgroundColor: colors.bg,
                  borderColor: colors.border,
                  color: colors.textPrimary,
                  fontFamily: typography.fontFamily.regular,
                  fontSize: typography.body.fontSize,
                  marginBottom: spacing.sm,
                },
              ]}
            />

            <View style={[styles.targetWrap, { gap: spacing.xs, marginBottom: spacing.md }]}>
              <Pressable
                disabled={!isOnline || isArchived || creatingInvite}
                onPress={() => setClaimMemberId(null)}
                style={[
                  styles.targetChip,
                  {
                    backgroundColor: claimMemberId === null ? colors.primary : colors.bg,
                    borderColor: claimMemberId === null ? colors.primary : colors.border,
                    opacity: !isOnline || isArchived || creatingInvite ? 0.5 : 1,
                  },
                ]}
              >
                <Text
                  style={{
                    color: claimMemberId === null ? colors.textPrimary : colors.textSecondary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.sizes.xs,
                  }}
                >
                  New Member
                </Text>
              </Pressable>

              {activeGuests.map((guest) => {
                const selected = claimMemberId === guest.id;
                return (
                  <Pressable
                    key={guest.id}
                    disabled={!isOnline || isArchived || creatingInvite}
                    onPress={() => setClaimMemberId(guest.id)}
                    style={[
                      styles.targetChip,
                      {
                        backgroundColor: selected ? colors.primary : colors.bg,
                        borderColor: selected ? colors.primary : colors.border,
                        opacity: !isOnline || isArchived || creatingInvite ? 0.5 : 1,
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
                      {`Claim: ${guest.displayName}`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              disabled={!isOnline || isArchived || creatingInvite}
              onPress={handleCreateInvite}
              style={({ pressed }) => [
                styles.fullBtn,
                {
                  backgroundColor: colors.primary,
                  opacity: !isOnline || isArchived || creatingInvite ? 0.5 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {creatingInvite ? (
                <ActivityIndicator size="small" color={colors.textPrimary} />
              ) : (
                <Text
                  style={{
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.body.fontSize,
                  }}
                >
                  Generate Invite Code
                </Text>
              )}
            </Pressable>

            {generatedInvite ? (
              <View
                style={[
                  styles.codeBox,
                  {
                    backgroundColor: colors.bg,
                    borderColor: colors.success,
                    padding: spacing.md,
                    marginTop: spacing.md,
                  },
                ]}
              >
                <Text
                  style={{
                    color: colors.success,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.sizes.xs,
                  }}
                >
                  Share this code now (shown once — only a hash is saved in Firestore):
                </Text>
                <Text
                  selectable
                  style={{
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.bold,
                    fontSize: typography.h2.fontSize,
                    letterSpacing: 2,
                    marginVertical: spacing.sm,
                  }}
                >
                  {generatedInvite.rawCode}
                </Text>
                <Pressable
                  onPress={handleShareInvite}
                  style={[
                    styles.smallBtn,
                    {
                      borderColor: colors.primary,
                      alignSelf: 'flex-start',
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: colors.primary,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.sizes.xs,
                    }}
                  >
                    Share Invite Code
                  </Text>
                </Pressable>
              </View>
            ) : null}

            <View style={[styles.invitesHeader, { marginTop: spacing.lg, marginBottom: spacing.xs }]}>
              <Text
                style={{
                  color: colors.textSecondary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                Group Invites ({invites.length})
              </Text>
              {isOnline ? (
                <Pressable onPress={loadInvites} hitSlop={8}>
                  <Text
                    style={{
                      color: colors.primary,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.sizes.xs,
                    }}
                  >
                    {loadingInvites ? 'Refreshing...' : 'Refresh'}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {invites.length === 0 ? (
              <Text
                style={{
                  color: colors.textMuted,
                  fontFamily: typography.fontFamily.regular,
                  fontSize: typography.sizes.xs,
                }}
              >
                No invites generated yet.
              </Text>
            ) : (
              <View style={{ gap: spacing.xs }}>
                {invites.map((inv) => {
                  const isRevoked = inv.revokedAt != null;
                  const usedCount = Number(inv.usedCount || 0);
                  const maxUses = Number(inv.maxUses || 1);
                  const isExhausted = usedCount >= maxUses;

                  return (
                    <View
                      key={inv.codeHash}
                      style={[
                        styles.inviteRow,
                        {
                          backgroundColor: colors.cardBgSecondary,
                          borderColor: colors.border,
                          padding: spacing.sm,
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text
                          numberOfLines={1}
                          style={{
                            color: colors.textPrimary,
                            fontFamily: typography.fontFamily.semiBold,
                            fontSize: typography.caption.fontSize,
                          }}
                        >
                          {inv.label || (inv.claimMemberId ? 'Guest Claim Invite' : 'General Invite')}
                        </Text>
                        <Text
                          style={{
                            color: colors.textSecondary,
                            fontFamily: typography.fontFamily.regular,
                            fontSize: typography.sizes.xs,
                          }}
                        >
                          {`Uses: ${usedCount}/${maxUses} · ${
                            isRevoked ? 'Revoked' : isExhausted ? 'Used' : 'Active'
                          }`}
                        </Text>
                      </View>

                      {!isRevoked && !isExhausted && !isArchived ? (
                        <Pressable
                          disabled={!isOnline}
                          onPress={() =>
                            setConfirmState({
                              type: 'REVOKE_INVITE',
                              invite: inv,
                            })
                          }
                          style={[
                            styles.smallBtn,
                            {
                              borderColor: colors.danger,
                              opacity: !isOnline ? 0.5 : 1,
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color: colors.danger,
                              fontFamily: typography.fontFamily.semiBold,
                              fontSize: typography.sizes.xs,
                            }}
                          >
                            Revoke
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </>
      ) : null}

      {!isAdmin && currentMember?.type === 'REGISTERED' && currentMember?.status === 'ACTIVE' ? (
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
              marginBottom: spacing.xs,
            }}
          >
            Leave Group
          </Text>
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.sizes.xs,
              marginBottom: spacing.md,
            }}
          >
            {myBalancePaise === 0
              ? 'Your balance is ₹0.00. You may leave this group whenever you wish.'
              : 'Settle your net balance to ₹0.00 before leaving this group.'}
          </Text>
          <Pressable
            disabled={!canVoluntaryLeave}
            onPress={() => setConfirmState({ type: 'LEAVE' })}
            style={({ pressed }) => [
              styles.fullBtn,
              styles.leaveBtn,
              {
                borderColor: canVoluntaryLeave ? colors.danger : colors.border,
                opacity: !canVoluntaryLeave ? 0.5 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text
              style={{
                color: canVoluntaryLeave ? colors.danger : colors.textMuted,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              Leave Group
            </Text>
          </Pressable>
        </View>
      ) : null}

      <ConfirmModal
        visible={Boolean(confirmState)}
        destructive={confirmState?.type !== 'PROMOTE'}
        loading={busyAction}
        title={
          confirmState?.type === 'PROMOTE'
            ? `Promote ${confirmState.member.displayName}?`
            : confirmState?.type === 'REMOVE'
              ? `Remove ${confirmState.member.displayName}?`
              : confirmState?.type === 'LEAVE'
                ? 'Leave this group?'
                : 'Revoke invite code?'
        }
        message={
          confirmState?.type === 'PROMOTE'
            ? 'They will be able to add guests, manage invites, remove settled members, and archive the group.'
            : confirmState?.type === 'REMOVE'
              ? 'Removed members stay visible in historical expenses, and expenses referencing them become financially locked.'
              : confirmState?.type === 'LEAVE'
                ? 'You will lose access to this group unless an admin invites you again.'
                : 'Anyone with this code will no longer be able to join.'
        }
        confirmLabel={
          confirmState?.type === 'PROMOTE'
            ? 'Promote'
            : confirmState?.type === 'REMOVE'
              ? 'Remove'
              : confirmState?.type === 'LEAVE'
                ? 'Leave'
                : 'Revoke'
        }
        onCancel={() => setConfirmState(null)}
        onConfirm={handleConfirmAction}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  sectionCard: {
    borderWidth: 1,
    borderRadius: 16,
  },
  memberCard: {
    borderWidth: 1,
    borderRadius: 12,
  },
  memberTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  tag: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  memberActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  smallBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  removedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  removedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 10,
  },
  inlineInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    minHeight: 44,
  },
  inlineBtn: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  targetWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  targetChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  fullBtn: {
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  leaveBtn: {
    borderWidth: 1,
    backgroundColor: 'transparent',
  },
  codeBox: {
    borderWidth: 1,
    borderRadius: 12,
  },
  invitesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  inviteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 10,
    gap: 10,
  },
});

module.exports = GroupMembersScreen;
module.exports.GroupMembersScreen = GroupMembersScreen;
