const React = require('react');
const { View, Text, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useTheme } = require('../context/ThemeContext');

/**
 * Compact dark-navy empty state card with optional primary and secondary actions.
 */
function EmptyState({
  icon = 'wallet-outline',
  title = 'Nothing here yet',
  description,
  message,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  style,
}) {
  const { colors, spacing, typography } = useTheme();
  const bodyText = description ?? message ?? null;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.cardBg,
          borderColor: colors.border,
          padding: spacing.xl,
        },
        style,
      ]}
    >
      <View
        style={[
          styles.iconCircle,
          {
            backgroundColor: colors.cardBgSecondary,
            borderColor: colors.border,
            marginBottom: spacing.md,
          },
        ]}
      >
        <MaterialCommunityIcons name={icon} size={28} color={colors.primary} />
      </View>

      <Text
        style={[
          styles.title,
          {
            color: colors.textPrimary,
            fontFamily: typography.fontFamily.headingSemiBold,
            fontSize: typography.h3.fontSize,
            lineHeight: typography.h3.lineHeight,
          },
        ]}
      >
        {title}
      </Text>

      {bodyText ? (
        <Text
          style={[
            styles.description,
            {
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.caption.fontSize,
              lineHeight: typography.caption.lineHeight,
              marginTop: spacing.xs,
            },
          ]}
        >
          {bodyText}
        </Text>
      ) : null}

      {(actionLabel && typeof onAction === 'function') ||
      (secondaryActionLabel && typeof onSecondaryAction === 'function') ? (
        <View style={[styles.actionsRow, { marginTop: spacing.lg, gap: spacing.sm }]}>
          {secondaryActionLabel && typeof onSecondaryAction === 'function' ? (
            <Pressable
              onPress={onSecondaryAction}
              style={({ pressed }) => [
                styles.secondaryBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.cardBgSecondary,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: colors.textPrimary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                {secondaryActionLabel}
              </Text>
            </Pressable>
          ) : null}

          {actionLabel && typeof onAction === 'function' ? (
            <Pressable
              onPress={onAction}
              style={({ pressed }) => [
                styles.primaryBtn,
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
                  fontSize: typography.caption.fontSize,
                }}
              >
                {actionLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 16,
    alignItems: 'center',
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    textAlign: 'center',
  },
  description: {
    textAlign: 'center',
    maxWidth: 300,
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  primaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    minHeight: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
  secondaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    minHeight: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

module.exports = EmptyState;
module.exports.EmptyState = EmptyState;
