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
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const { createGroup } = require('../../services/groupService');
const { cacheRepository } = require('../../database/cacheRepository');
const { upsertGroup, setGroupMembers } = require('../../redux/slices/groupsSlice');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');
const {
  normalizeGroupForRedux,
  normalizeMemberForRedux,
} = require('../shared/groupHelpers');

function CreateGroupScreen({ navigation }) {
  const { colors, spacing, typography } = useTheme();
  const { isOnline, reportNetworkFailure } = useNetwork();
  const dispatch = useDispatch();
  const user = useSelector((state) => state.auth?.user);

  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);

  const handleCreate = React.useCallback(async () => {
    if (!isOnline) {
      setErrorMsg('Creating a group requires an online connection.');
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('Please enter a group name.');
      return;
    }
    if (!user?.uid) {
      setErrorMsg('You must be signed in to create a group.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const creatorDisplayName =
        (user.displayName && user.displayName.trim()) ||
        (user.email && user.email.trim()) ||
        'Member';

      const { group, adminMember } = await createGroup({
        name: trimmedName,
        description: description.trim(),
        creatorUid: user.uid,
        creatorDisplayName,
      });

      const normalizedGroup = normalizeGroupForRedux(group);
      const normalizedAdmin = normalizeMemberForRedux(adminMember);
      try {
        const cache = cacheRepository();
        cache.upsertGroups([normalizedGroup]);
        cache.upsertMembers(group.id, [normalizedAdmin]);
      } catch (_err) {
        // Cache persistence is best-effort if local DB is not yet initialized.
      }
      dispatch(upsertGroup(normalizedGroup));
      dispatch(
        setGroupMembers({
          groupId: group.id,
          members: [normalizedAdmin],
        })
      );
      navigation.replace('GroupDetail', { groupId: group.id });
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Creating a group requires an online connection.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  }, [isOnline, name, description, user, dispatch, navigation, reportNetworkFailure]);

  return (
    <ScreenShell
      title="Create Group"
      subtitle="Start a new shared INR ledger"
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
            Creating a group is online-only. Reconnect to the internet to create a group.
          </Text>
        </View>
      ) : null}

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
          Group Name
        </Text>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="e.g., Goa Weekend Trip"
          placeholderTextColor={colors.textMuted}
          editable={isOnline && !submitting}
          style={[
            styles.input,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
              marginBottom: spacing.md,
            },
          ]}
        />

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Description (Optional)
        </Text>
        <TextInput
          value={description}
          onChangeText={setDescription}
          placeholder="Shared stays, food, and cab fares"
          placeholderTextColor={colors.textMuted}
          multiline
          numberOfLines={3}
          editable={isOnline && !submitting}
          style={[
            styles.input,
            styles.multilineInput,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
              marginBottom: spacing.md,
            },
          ]}
        />

        <View
          style={[
            styles.currencyRow,
            {
              backgroundColor: colors.cardBgSecondary,
              borderColor: colors.border,
              padding: spacing.md,
              marginBottom: spacing.lg,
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
            Group Currency
          </Text>
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.caption.fontSize,
            }}
          >
            INR (₹)
          </Text>
        </View>

        <Pressable
          disabled={!isOnline || submitting}
          onPress={handleCreate}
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
              Create Group
            </Text>
          )}
        </Pressable>
      </View>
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
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 46,
  },
  multilineInput: {
    minHeight: 84,
    textAlignVertical: 'top',
  },
  currencyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
  },
  submitBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

module.exports = CreateGroupScreen;
module.exports.CreateGroupScreen = CreateGroupScreen;
