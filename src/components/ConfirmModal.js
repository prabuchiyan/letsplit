const React = require('react');
const {
  Modal,
  View,
  Text,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useTheme } = require('../context/ThemeContext');

/**
 * Reusable dark-navy confirmation dialog supporting destructive actions,
 * hardware back dismissal, and async loading indicators.
 */
function ConfirmModal({
  visible,
  title = 'Confirm action',
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  destructive = false,
  loading = false,
  confirmDisabled = false,
  icon,
  children,
}) {
  const { colors, spacing, typography } = useTheme();
  const confirmBg = destructive ? colors.danger : colors.primary;
  const resolvedIcon = icon || (destructive ? 'alert-outline' : 'help-circle-outline');
  const iconTint = destructive ? colors.danger : colors.primary;

  return (
    <Modal
      visible={Boolean(visible)}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (!loading && typeof onCancel === 'function') {
          onCancel();
        }
      }}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            if (!loading && typeof onCancel === 'function') {
              onCancel();
            }
          }}
        />
        <View
          style={[
            styles.dialog,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
              padding: spacing.xl,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <View
              style={[
                styles.iconWrap,
                {
                  backgroundColor: colors.cardBgSecondary,
                  borderColor: colors.border,
                },
              ]}
            >
              <MaterialCommunityIcons name={resolvedIcon} size={22} color={iconTint} />
            </View>
            <Text
              style={[
                styles.title,
                {
                  color: colors.textPrimary,
                  fontFamily: typography.fontFamily.heading,
                  fontSize: typography.h3.fontSize,
                  lineHeight: typography.h3.lineHeight,
                },
              ]}
            >
              {title}
            </Text>
          </View>

          {message ? (
            <Text
              style={[
                styles.message,
                {
                  color: colors.textSecondary,
                  fontFamily: typography.fontFamily.regular,
                  fontSize: typography.body.fontSize,
                  lineHeight: typography.body.lineHeight,
                  marginTop: spacing.md,
                },
              ]}
            >
              {message}
            </Text>
          ) : null}

          {children ? <View style={{ marginTop: spacing.md }}>{children}</View> : null}

          <View style={[styles.actions, { marginTop: spacing.xl, gap: spacing.sm }]}>
            <Pressable
              disabled={loading}
              onPress={onCancel}
              style={({ pressed }) => [
                styles.btn,
                styles.cancelBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.cardBgSecondary,
                  opacity: loading ? 0.5 : pressed ? 0.8 : 1,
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
                {cancelLabel}
              </Text>
            </Pressable>

            <Pressable
              disabled={loading || confirmDisabled}
              onPress={onConfirm}
              style={({ pressed }) => [
                styles.btn,
                {
                  backgroundColor: confirmBg,
                  opacity: loading || confirmDisabled ? 0.6 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {loading ? (
                <ActivityIndicator size="small" color={colors.textPrimary} />
              ) : (
                <Text
                  style={{
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.caption.fontSize,
                  }}
                >
                  {confirmLabel}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 8, 15, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  dialog: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 16,
    borderWidth: 1,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
  },
  message: {},
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  btn: {
    minWidth: 92,
    minHeight: 42,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtn: {
    borderWidth: 1,
  },
});

module.exports = ConfirmModal;
module.exports.ConfirmModal = ConfirmModal;
