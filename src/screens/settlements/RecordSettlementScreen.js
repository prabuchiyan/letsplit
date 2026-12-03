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
const {
  parseRupeesToPaise,
  formatPaiseToDecimal,
} = require('../../calculations/money');
const { formatIsoDate } = require('../../utils/dateUtils');
const { recordSettlement } = require('../../services/settlementService');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');
const { getRemovedMemberSet } = require('../shared/groupHelpers');

function RecordSettlementScreen({ navigation, route }) {
  const {
    groupId,
    fromMemberId: initialFrom,
    toMemberId: initialTo,
    amountPaise: initialAmountPaise,
  } = route?.params || {};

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

  const activeMembers = React.useMemo(
    () => members.filter((m) => m && m.status !== 'REMOVED'),
    [members]
  );
  const removedSet = React.useMemo(
    () => getRemovedMemberSet(group, members),
    [group, members]
  );

  const [fromMemberId, setFromMemberId] = React.useState(
    initialFrom || activeMembers[0]?.id || ''
  );
  const [toMemberId, setToMemberId] = React.useState(
    initialTo || activeMembers[1]?.id || activeMembers[0]?.id || ''
  );
  const [amountText, setAmountText] = React.useState(
    Number.isSafeInteger(initialAmountPaise) && initialAmountPaise > 0
      ? formatPaiseToDecimal(initialAmountPaise)
      : ''
  );
  const [settlementDate, setSettlementDate] = React.useState(formatIsoDate());
  const [notes, setNotes] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);

  const isArchived = group?.status === 'ARCHIVED';
  const isDisabled = !isOnline || isArchived || submitting;

  const handleSave = React.useCallback(async () => {
    if (!isOnline) {
      setErrorMsg('Recording a settlement requires an online connection.');
      return;
    }
    if (isArchived) {
      setErrorMsg('Cannot record a settlement in an archived group.');
      return;
    }
    if (!fromMemberId || !toMemberId) {
      setErrorMsg('Select both payer and recipient.');
      return;
    }
    if (fromMemberId === toMemberId) {
      setErrorMsg('Payer and recipient must be different members.');
      return;
    }

    let amountPaise;
    try {
      amountPaise = parseRupeesToPaise(amountText);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Enter a valid INR amount.');
      return;
    }

    const trimmedDate = settlementDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      setErrorMsg('Enter settlement date as YYYY-MM-DD.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      await recordSettlement({
        groupId,
        payload: {
          fromMemberId,
          toMemberId,
          amountPaise,
          settlementDate: trimmedDate,
          notes: notes.trim(),
        },
        currentUid: user?.uid,
        isOnline,
        dispatch,
        groupRemovedMemberIds: Array.from(removedSet),
      });
      navigation.goBack();
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Recording a settlement requires an online connection.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    isOnline,
    isArchived,
    fromMemberId,
    toMemberId,
    amountText,
    settlementDate,
    notes,
    groupId,
    user?.uid,
    dispatch,
    removedSet,
    navigation,
    reportNetworkFailure,
  ]);

  return (
    <ScreenShell
      title="Record Settlement"
      subtitle={group?.name || 'Online-only repayment'}
      error={errorMsg}
    >
      {!isOnline ? (
        <View
          style={[
            styles.warningBox,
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
            Settlements are online-only. Connect to the internet to record this payment.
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
          Paid By (Payer)
        </Text>
        <View style={[styles.chipWrap, { gap: spacing.xs, marginBottom: spacing.md }]}>
          {activeMembers.map((member) => {
            const selected = fromMemberId === member.id;
            return (
              <Pressable
                key={`from-${member.id}`}
                disabled={isDisabled}
                onPress={() => setFromMemberId(member.id)}
                style={[
                  styles.memberChip,
                  {
                    backgroundColor: selected ? colors.primary : colors.bg,
                    borderColor: selected ? colors.primary : colors.border,
                    opacity: isDisabled ? 0.6 : 1,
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
                  {member.displayName}
                  {member.type === 'GUEST' ? ' (Guest)' : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Paid To (Recipient)
        </Text>
        <View style={[styles.chipWrap, { gap: spacing.xs, marginBottom: spacing.md }]}>
          {activeMembers.map((member) => {
            const selected = toMemberId === member.id;
            return (
              <Pressable
                key={`to-${member.id}`}
                disabled={isDisabled}
                onPress={() => setToMemberId(member.id)}
                style={[
                  styles.memberChip,
                  {
                    backgroundColor: selected ? colors.success : colors.bg,
                    borderColor: selected ? colors.success : colors.border,
                    opacity: isDisabled ? 0.6 : 1,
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
                  {member.displayName}
                  {member.type === 'GUEST' ? ' (Guest)' : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Amount (INR ₹)
        </Text>
        <View
          style={[
            styles.amountWrap,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              marginBottom: spacing.md,
            },
          ]}
        >
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.h3.fontSize,
            }}
          >
            ₹
          </Text>
          <TextInput
            value={amountText}
            onChangeText={setAmountText}
            placeholder="0.00"
            placeholderTextColor={colors.textMuted}
            keyboardType="decimal-pad"
            editable={!isDisabled}
            style={[
              styles.amountInput,
              {
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.h3.fontSize,
              },
            ]}
          />
        </View>

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Date (YYYY-MM-DD)
        </Text>
        <TextInput
          value={settlementDate}
          onChangeText={setSettlementDate}
          placeholder="2026-12-02"
          placeholderTextColor={colors.textMuted}
          editable={!isDisabled}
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
          Notes (Optional)
        </Text>
        <TextInput
          value={notes}
          onChangeText={setNotes}
          placeholder="UPI / cash reference"
          placeholderTextColor={colors.textMuted}
          editable={!isDisabled}
          style={[
            styles.input,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
              marginBottom: spacing.lg,
            },
          ]}
        />

        <Pressable
          disabled={isDisabled}
          onPress={handleSave}
          style={({ pressed }) => [
            styles.submitBtn,
            {
              backgroundColor: colors.primary,
              opacity: isDisabled ? 0.5 : pressed ? 0.85 : 1,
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
              Record Settlement
            </Text>
          )}
        </Pressable>
      </View>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  warningBox: {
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
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  memberChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  amountWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 50,
    gap: 8,
  },
  amountInput: {
    flex: 1,
    fontVariant: ['tabular-nums'],
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 46,
  },
  submitBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

module.exports = RecordSettlementScreen;
module.exports.RecordSettlementScreen = RecordSettlementScreen;
