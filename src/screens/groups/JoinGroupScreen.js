const React = require('react');
const {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const { normalizeInviteCode, redeemInviteCode } = require('../../services/inviteService');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');

function JoinGroupScreen({ navigation }) {
  const { colors, spacing, typography } = useTheme();
  const { isOnline, reportNetworkFailure } = useNetwork();
  const user = useSelector((state) => state.auth?.user);
  const groups = useSelector((state) => state.groups?.items || []);

  const [rawCode, setRawCode] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);
  const [joinResult, setJoinResult] = React.useState(null);

  const handleJoin = React.useCallback(async () => {
    if (!isOnline) {
      setErrorMsg('Joining a group requires an online connection.');
      return;
    }
    let normalized;
    try {
      normalized = normalizeInviteCode(rawCode);
    } catch (_err) {
      setErrorMsg('Please enter an invite code.');
      return;
    }
    if (!user?.uid) {
      setErrorMsg('You must be signed in to join a group.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const userDisplayName =
        (user.displayName && user.displayName.trim()) ||
        (user.email && user.email.trim()) ||
        'Member';

      const result = await redeemInviteCode({
        rawCode: normalized,
        userUid: user.uid,
        userDisplayName,
        joinedGroupIds: groups.map((g) => g && g.id).filter(Boolean),
      });
      setJoinResult(result);
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Joining a group requires an online connection.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  }, [isOnline, rawCode, user, groups, reportNetworkFailure]);

  return (
    <ScreenShell
      title="Join Group"
      subtitle="Enter an invite code from a group admin"
      error={errorMsg}
    >
      {!isOnline ? (
        <View
          style={[
            styles.offlineCard,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.warning,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="cloud-off-outline" size={18} color={colors.warning} />
          <Text
            style={{
              flex: 1,
              color: colors.warning,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            Joining via invite code requires internet access.
          </Text>
        </View>
      ) : null}

      {joinResult ? (
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.success,
              padding: spacing.lg,
            },
          ]}
        >
          <View style={styles.successHeader}>
            <MaterialCommunityIcons
              name={joinResult.claimedGuest ? 'account-check-outline' : 'check-circle-outline'}
              size={26}
              color={colors.success}
            />
            <Text
              style={{
                flex: 1,
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.headingSemiBold,
                fontSize: typography.h3.fontSize,
              }}
            >
              {joinResult.claimedGuest ? 'Guest Profile Claimed!' : 'Joined Group!'}
            </Text>
          </View>

          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
              lineHeight: typography.body.lineHeight,
              marginTop: spacing.sm,
              marginBottom: spacing.lg,
            }}
          >
            {joinResult.claimedGuest
              ? 'You claimed an existing guest profile and inherited all past expense splits and balances in this group.'
              : 'You have been added as a registered member of the group.'}
          </Text>

          <Pressable
            onPress={() => navigation.replace('GroupDetail', { groupId: joinResult.groupId })}
            style={({ pressed }) => [
              styles.submitBtn,
              {
                backgroundColor: colors.primary,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              Open Group
            </Text>
          </Pressable>
        </View>
      ) : (
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.lg,
            },
          ]}
        >
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.label.fontSize,
              marginBottom: spacing.xs,
            }}
          >
            Invite Code
          </Text>

          <TextInput
            value={rawCode}
            onChangeText={(text) => setRawCode(text.toUpperCase())}
            placeholder="e.g., A1B2C3D4"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="characters"
            autoCorrect={false}
            editable={isOnline && !submitting}
            style={[
              styles.codeInput,
              {
                backgroundColor: colors.bg,
                borderColor: colors.border,
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.bold,
                fontSize: typography.h3.fontSize,
                marginBottom: spacing.sm,
              },
            ]}
          />

          <Text
            style={{
              color: colors.textMuted,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.sizes.xs,
              marginBottom: spacing.lg,
            }}
          >
            If your admin generated a guest-claim invite for you, redeeming it links your account to that guest profile automatically.
          </Text>

          <Pressable
            disabled={!isOnline || submitting}
            onPress={handleJoin}
            style={({ pressed }) => [
              styles.submitBtn,
              {
                backgroundColor: colors.primary,
                opacity: !isOnline || submitting ? 0.55 : pressed ? 0.85 : 1,
              },
            ]}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={colors.textPrimary} />
            ) : (
              <Text
                style={{
                  color: colors.textPrimary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.body.fontSize,
                }}
              >
                Join Group
              </Text>
            )}
          </Pressable>
        </View>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  offlineCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  card: {
    borderWidth: 1,
    borderRadius: 16,
  },
  codeInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 52,
    letterSpacing: 2,
    textAlign: 'center',
  },
  successHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  submitBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

module.exports = JoinGroupScreen;
module.exports.JoinGroupScreen = JoinGroupScreen;
