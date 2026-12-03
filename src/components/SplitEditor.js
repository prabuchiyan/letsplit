const React = require('react');
const { View, Text, TextInput, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useTheme } = require('../context/ThemeContext');
const {
  formatPaiseToDecimal,
  formatPaiseToInr,
  parseRupeesToPaise,
} = require('../calculations/money');
const {
  calculateEqualSplits,
  validateCustomSplits,
} = require('../calculations/splitCalculator');

const ZERO_AMOUNT_RE = /^(0+(\.0{1,2})?)?$/;

/**
 * Parse a custom share input string into non-negative integer paise.
 * Allows blank / "0" / "0.00" as 0 paise for excluded or zero-share participants.
 */
function parseOptionalShareToPaise(rawInput) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : String(rawInput ?? '').trim();
  if (ZERO_AMOUNT_RE.test(trimmed)) {
    return 0;
  }
  return parseRupeesToPaise(trimmed);
}

/**
 * Pure validation and calculation helper for SplitEditor.
 * Exported so Node unit tests and form submit handlers can validate identically.
 */
function evaluateSplitEditorState({
  amountPaise,
  splitType = 'EQUAL',
  selectedMemberIds = [],
  customAmounts = {},
}) {
  const normalizedIds = Array.isArray(selectedMemberIds)
    ? selectedMemberIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
    : [];
  const hasValidTotal = Number.isSafeInteger(amountPaise) && amountPaise > 0;

  if (normalizedIds.length === 0) {
    return {
      isValid: false,
      splits: {},
      participantMemberIds: [],
      allocatedPaise: 0,
      remainingPaise: hasValidTotal ? amountPaise : 0,
      invalidMemberIds: [],
      error: 'Select at least one participant.',
    };
  }

  if (splitType === 'EQUAL') {
    if (!hasValidTotal) {
      const zeroSplits = {};
      for (const id of normalizedIds) {
        zeroSplits[id] = 0;
      }
      return {
        isValid: false,
        splits: zeroSplits,
        participantMemberIds: normalizedIds,
        allocatedPaise: 0,
        remainingPaise: 0,
        invalidMemberIds: [],
        error: 'Enter an expense amount greater than ₹0.00.',
      };
    }

    const splits = calculateEqualSplits(amountPaise, normalizedIds);
    return {
      isValid: true,
      splits,
      participantMemberIds: normalizedIds,
      allocatedPaise: amountPaise,
      remainingPaise: 0,
      invalidMemberIds: [],
      error: null,
    };
  }

  const splits = {};
  const invalidMemberIds = [];
  let allocatedPaise = 0;

  for (const id of normalizedIds) {
    try {
      const share = parseOptionalShareToPaise(customAmounts[id]);
      splits[id] = share;
      allocatedPaise += share;
    } catch (_err) {
      invalidMemberIds.push(id);
    }
  }

  if (invalidMemberIds.length > 0) {
    return {
      isValid: false,
      splits,
      participantMemberIds: normalizedIds,
      allocatedPaise,
      remainingPaise: hasValidTotal ? amountPaise - allocatedPaise : 0,
      invalidMemberIds,
      error: 'Enter valid INR amounts (max 2 decimals).',
    };
  }

  if (!hasValidTotal) {
    return {
      isValid: false,
      splits,
      participantMemberIds: normalizedIds,
      allocatedPaise,
      remainingPaise: 0,
      invalidMemberIds: [],
      error: 'Enter an expense amount greater than ₹0.00.',
    };
  }

  const remainingPaise = amountPaise - allocatedPaise;
  try {
    const validated = validateCustomSplits(amountPaise, splits);
    return {
      isValid: true,
      splits: validated,
      participantMemberIds: normalizedIds,
      allocatedPaise,
      remainingPaise: 0,
      invalidMemberIds: [],
      error: null,
    };
  } catch (_err) {
    const absRem = Math.abs(remainingPaise);
    const error =
      remainingPaise > 0
        ? `${formatPaiseToInr(absRem)} remaining to allocate.`
        : `Over-allocated by ${formatPaiseToInr(absRem)}.`;
    return {
      isValid: false,
      splits,
      participantMemberIds: normalizedIds,
      allocatedPaise,
      remainingPaise,
      invalidMemberIds: [],
      error,
    };
  }
}

/**
 * Reusable equal/custom split editor supporting participant selection,
 * deterministic equal rounding, and custom INR input validation.
 */
function SplitEditor({
  members = [],
  amountPaise = 0,
  splitType = 'EQUAL',
  onSplitTypeChange,
  selectedMemberIds,
  participantMemberIds,
  onSelectedMemberIdsChange,
  onParticipantsChange,
  customAmounts = {},
  onCustomAmountsChange,
  onSplitsChange,
  disabled = false,
  style,
}) {
  const { colors, spacing, typography } = useTheme();

  const activeSelectedIds = React.useMemo(() => {
    const raw = selectedMemberIds ?? participantMemberIds ?? [];
    return Array.isArray(raw) ? raw : [];
  }, [selectedMemberIds, participantMemberIds]);

  const emitSelectedIds = React.useCallback(
    (nextIds) => {
      if (typeof onSelectedMemberIdsChange === 'function') {
        onSelectedMemberIdsChange(nextIds);
      }
      if (typeof onParticipantsChange === 'function') {
        onParticipantsChange(nextIds);
      }
    },
    [onSelectedMemberIdsChange, onParticipantsChange]
  );

  const selectedSet = React.useMemo(() => new Set(activeSelectedIds), [activeSelectedIds]);

  const evaluation = React.useMemo(
    () =>
      evaluateSplitEditorState({
        amountPaise,
        splitType,
        selectedMemberIds: activeSelectedIds,
        customAmounts,
      }),
    [amountPaise, splitType, activeSelectedIds, customAmounts]
  );

  const onSplitsChangeRef = React.useRef(onSplitsChange);
  onSplitsChangeRef.current = onSplitsChange;

  React.useEffect(() => {
    if (typeof onSplitsChangeRef.current === 'function') {
      onSplitsChangeRef.current(evaluation);
    }
  }, [evaluation]);

  const handleToggleMember = React.useCallback(
    (memberId) => {
      if (disabled) return;
      if (selectedSet.has(memberId)) {
        emitSelectedIds(activeSelectedIds.filter((id) => id !== memberId));
      } else {
        emitSelectedIds([...activeSelectedIds, memberId]);
      }
    },
    [disabled, selectedSet, activeSelectedIds, emitSelectedIds]
  );

  const handleSelectAll = React.useCallback(() => {
    if (disabled) return;
    emitSelectedIds(members.map((m) => m.id));
  }, [disabled, members, emitSelectedIds]);

  const handleAutoFillEqual = React.useCallback(() => {
    if (disabled || typeof onCustomAmountsChange !== 'function') return;
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || activeSelectedIds.length === 0) {
      return;
    }
    const equal = calculateEqualSplits(amountPaise, activeSelectedIds);
    const nextCustom = { ...customAmounts };
    for (const id of activeSelectedIds) {
      nextCustom[id] = formatPaiseToDecimal(equal[id]);
    }
    onCustomAmountsChange(nextCustom);
  }, [disabled, onCustomAmountsChange, amountPaise, activeSelectedIds, customAmounts]);

  const handleCustomInputChange = React.useCallback(
    (memberId, text) => {
      if (disabled || typeof onCustomAmountsChange !== 'function') return;
      if (!selectedSet.has(memberId)) {
        emitSelectedIds([...activeSelectedIds, memberId]);
      }
      onCustomAmountsChange({
        ...customAmounts,
        [memberId]: text,
      });
    },
    [disabled, onCustomAmountsChange, selectedSet, emitSelectedIds, activeSelectedIds, customAmounts]
  );

  const invalidSet = React.useMemo(
    () => new Set(evaluation.invalidMemberIds),
    [evaluation.invalidMemberIds]
  );
  const allSelected = members.length > 0 && activeSelectedIds.length === members.length;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.cardBg,
          borderColor: colors.border,
          padding: spacing.md,
        },
        style,
      ]}
    >
      <View style={[styles.topRow, { marginBottom: spacing.md }]}>
        <View
          style={[
            styles.segmentWrap,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
            },
          ]}
        >
          {['EQUAL', 'CUSTOM'].map((mode) => {
            const active = splitType === mode;
            return (
              <Pressable
                key={mode}
                disabled={disabled}
                onPress={() => {
                  if (typeof onSplitTypeChange === 'function') {
                    onSplitTypeChange(mode);
                  }
                }}
                style={[
                  styles.segmentBtn,
                  active && { backgroundColor: colors.primary },
                  disabled && { opacity: 0.6 },
                ]}
              >
                <Text
                  style={{
                    color: active ? colors.textPrimary : colors.textSecondary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.caption.fontSize,
                  }}
                >
                  {mode === 'EQUAL' ? 'Equal Split' : 'Custom Split'}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.quickActions}>
          {!allSelected && members.length > 0 ? (
            <Pressable disabled={disabled} onPress={handleSelectAll} hitSlop={6}>
              <Text
                style={{
                  color: colors.primary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.sizes.xs,
                }}
              >
                Select all
              </Text>
            </Pressable>
          ) : null}

          {splitType === 'CUSTOM' &&
          Number.isSafeInteger(amountPaise) &&
          amountPaise > 0 &&
          activeSelectedIds.length > 0 ? (
            <Pressable disabled={disabled} onPress={handleAutoFillEqual} hitSlop={6}>
              <Text
                style={{
                  color: colors.primary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.sizes.xs,
                }}
              >
                Auto-fill equal
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {members.length === 0 ? (
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.caption.fontSize,
            textAlign: 'center',
            paddingVertical: spacing.md,
          }}
        >
          No members available to split with.
        </Text>
      ) : (
        <View style={{ gap: spacing.sm }}>
          {members.map((member) => {
            const isSelected = selectedSet.has(member.id);
            const isInvalid = invalidSet.has(member.id);
            const sharePaise = isSelected ? evaluation.splits[member.id] ?? 0 : 0;

            return (
              <View
                key={member.id}
                style={[
                  styles.memberRow,
                  {
                    backgroundColor: colors.cardBgSecondary,
                    borderColor: isInvalid
                      ? colors.danger
                      : isSelected
                        ? colors.border
                        : 'transparent',
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                  },
                ]}
              >
                <Pressable
                  disabled={disabled}
                  onPress={() => handleToggleMember(member.id)}
                  style={styles.memberToggle}
                >
                  <MaterialCommunityIcons
                    name={isSelected ? 'checkbox-marked' : 'checkbox-blank-outline'}
                    size={22}
                    color={isSelected ? colors.primary : colors.textMuted}
                  />
                  <View style={styles.memberInfo}>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: isSelected ? colors.textPrimary : colors.textSecondary,
                        fontFamily: typography.fontFamily.medium,
                        fontSize: typography.body.fontSize,
                      }}
                    >
                      {member.displayName || member.id}
                    </Text>
                    {member.type === 'GUEST' || member.status === 'REMOVED' ? (
                      <Text
                        style={{
                          color:
                            member.status === 'REMOVED'
                              ? colors.danger
                              : colors.warning,
                          fontFamily: typography.fontFamily.medium,
                          fontSize: typography.sizes.xs,
                        }}
                      >
                        {member.status === 'REMOVED' ? 'Removed' : 'Guest'}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>

                {splitType === 'EQUAL' ? (
                  <Text
                    style={{
                      color: isSelected ? colors.textPrimary : colors.textMuted,
                      fontFamily: typography.fontFamily.semiBold,
                      fontSize: typography.caption.fontSize,
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {isSelected ? formatPaiseToInr(sharePaise) : 'Excluded'}
                  </Text>
                ) : (
                  <View
                    style={[
                      styles.inputBox,
                      {
                        backgroundColor: colors.bg,
                        borderColor: isInvalid ? colors.danger : colors.border,
                        opacity: isSelected && !disabled ? 1 : 0.5,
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
                      ₹
                    </Text>
                    <TextInput
                      editable={isSelected && !disabled}
                      value={
                        customAmounts[member.id] !== undefined
                          ? String(customAmounts[member.id])
                          : ''
                      }
                      onChangeText={(text) => handleCustomInputChange(member.id, text)}
                      placeholder="0.00"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="decimal-pad"
                      style={[
                        styles.amountInput,
                        {
                          color: colors.textPrimary,
                          fontFamily: typography.fontFamily.semiBold,
                          fontSize: typography.caption.fontSize,
                        },
                      ]}
                    />
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      <View
        style={[
          styles.summaryBar,
          {
            borderTopColor: colors.border,
            marginTop: spacing.md,
            paddingTop: spacing.sm,
          },
        ]}
      >
        <View style={styles.summaryRow}>
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.sizes.xs,
            }}
          >
            {`${activeSelectedIds.length} selected`}
            {splitType === 'CUSTOM' && Number.isSafeInteger(amountPaise) && amountPaise > 0
              ? ` · Allocated ${formatPaiseToInr(evaluation.allocatedPaise)} / ${formatPaiseToInr(amountPaise)}`
              : ''}
          </Text>
          {evaluation.error ? (
            <Text
              style={{
                color: colors.danger,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              {evaluation.error}
            </Text>
          ) : (
            <Text
              style={{
                color: colors.success,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.sizes.xs,
              }}
            >
              Balanced
            </Text>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderRadius: 14,
  },
  topRow: {
    gap: 10,
  },
  segmentWrap: {
    flexDirection: 'row',
    borderWidth: 1,
    borderRadius: 10,
    padding: 3,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  quickActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 14,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 10,
    gap: 10,
  },
  memberToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 36,
  },
  memberInfo: {
    flex: 1,
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    width: 108,
    height: 38,
    gap: 4,
  },
  amountInput: {
    flex: 1,
    textAlign: 'right',
    paddingVertical: 0,
    fontVariant: ['tabular-nums'],
  },
  summaryBar: {
    borderTopWidth: 1,
  },
  summaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
  },
});

module.exports = SplitEditor;
module.exports.SplitEditor = SplitEditor;
module.exports.evaluateSplitEditorState = evaluateSplitEditorState;
module.exports.parseOptionalShareToPaise = parseOptionalShareToPaise;
