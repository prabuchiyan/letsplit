const React = require('react');
const {
  View,
  Text,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} = require('react-native');
const { SafeAreaView } = require('react-native-safe-area-context');
const { NavigationContext } = require('@react-navigation/native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useTheme } = require('../context/ThemeContext');
const { getShellWebContainerStyle } = require('../utils/platformHelpers');
const OfflineSyncBanner = require('./OfflineSyncBanner');

/**
 * Standard dark-navy screen container with SafeAreaView, compact header,
 * OfflineSyncBanner, KeyboardAvoidingView, ScrollView, and loading/error states.
 */
function ScreenShell({
  title,
  subtitle,
  showBack,
  onBack,
  headerLeft,
  rightAction,
  scrollable = true,
  keyboardAvoiding = true,
  showSyncBanner = true,
  loading = false,
  loadingText = 'Loading...',
  error = null,
  onRetry,
  refreshControl,
  footer,
  edges = ['top', 'bottom', 'left', 'right'],
  style,
  contentContainerStyle,
  children,
}) {
  const { colors, spacing, typography } = useTheme();
  const navigation = React.useContext(NavigationContext);

  const canGoBack = Boolean(
    navigation && typeof navigation.canGoBack === 'function' && navigation.canGoBack()
  );
  const shouldShowBack = showBack !== undefined ? Boolean(showBack) : canGoBack;

  const handleBackPress = React.useCallback(() => {
    if (typeof onBack === 'function') {
      onBack();
    } else if (navigation && typeof navigation.goBack === 'function') {
      navigation.goBack();
    }
  }, [onBack, navigation]);

  const errorMessage =
    error instanceof Error ? error.message : typeof error === 'string' ? error : null;
  const isWeb = Platform.OS === 'web';
  const webContainerStyle = getShellWebContainerStyle(Platform.OS);

  const hasHeader = Boolean(title || subtitle || shouldShowBack || headerLeft || rightAction);

  const bodyContent = loading ? (
    <View style={[styles.centerState, { padding: spacing.xl }]}>
      <ActivityIndicator size="large" color={colors.primary} />
      <Text
        style={{
          color: colors.textSecondary,
          fontFamily: typography.fontFamily.medium,
          fontSize: typography.caption.fontSize,
          marginTop: spacing.md,
        }}
      >
        {loadingText}
      </Text>
    </View>
  ) : (
    <>
      {errorMessage ? (
        <View
          style={[
            styles.errorBox,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.danger,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <View style={styles.errorRow}>
            <MaterialCommunityIcons
              name="alert-circle-outline"
              size={18}
              color={colors.danger}
            />
            <Text
              style={{
                flex: 1,
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.caption.fontSize,
                lineHeight: typography.caption.lineHeight,
              }}
            >
              {errorMessage}
            </Text>
            {typeof onRetry === 'function' ? (
              <Pressable
                onPress={onRetry}
                style={({ pressed }) => [
                  styles.retryBtn,
                  {
                    borderColor: colors.danger,
                    opacity: pressed ? 0.8 : 1,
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
                  Retry
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      {children}
    </>
  );

  const mainContainer = scrollable ? (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[
        styles.scrollContent,
        {
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.sm,
          paddingBottom: spacing.xl,
        },
        webContainerStyle,
        contentContainerStyle,
      ]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      refreshControl={refreshControl}
    >
      {bodyContent}
    </ScrollView>
  ) : (
    <View
      style={[
        styles.flex,
        {
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.sm,
          paddingBottom: spacing.lg,
        },
        webContainerStyle,
        contentContainerStyle,
      ]}
    >
      {bodyContent}
    </View>
  );

  const wrappedBody =
    keyboardAvoiding && !isWeb ? (
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 12}
      >
        {mainContainer}
      </KeyboardAvoidingView>
    ) : (
      mainContainer
    );

  return (
    <SafeAreaView
      edges={edges}
      style={[styles.safeArea, { backgroundColor: colors.bg }, style]}
    >
      {hasHeader ? (
        <View
          style={[
            styles.header,
            {
              borderBottomColor: colors.border,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            },
            webContainerStyle,
          ]}
        >
          <View style={styles.headerLeft}>
            {shouldShowBack ? (
              <Pressable
                onPress={handleBackPress}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Go back"
                style={({ pressed }) => [
                  styles.backBtn,
                  {
                    backgroundColor: colors.cardBg,
                    borderColor: colors.border,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name="arrow-left"
                  size={20}
                  color={colors.textPrimary}
                />
              </Pressable>
            ) : null}
            {headerLeft}
            {(title || subtitle) ? (
              <View style={styles.titleBlock}>
                {title ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textPrimary,
                      fontFamily: typography.fontFamily.heading,
                      fontSize: typography.sizes?.lg || 20,
                      lineHeight: 26,
                    }}
                  >
                    {title}
                  </Text>
                ) : null}
                {subtitle ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textSecondary,
                      fontFamily: typography.fontFamily.regular,
                      fontSize: typography.sizes.xs,
                      lineHeight: 16,
                    }}
                  >
                    {subtitle}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {rightAction ? <View style={styles.headerRight}>{rightAction}</View> : null}
        </View>
      ) : null}

      {showSyncBanner ? (
        <View
          style={[
            { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
            webContainerStyle,
          ]}
        >
          <OfflineSyncBanner />
        </View>
      ) : null}

      {wrappedBody}

      {footer ? (
        <View
          style={[
            styles.footer,
            {
              backgroundColor: colors.bg,
              borderTopColor: colors.border,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            },
            webContainerStyle,
          ]}
        >
          {footer}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    gap: 12,
  },
  headerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 200,
  },
  errorBox: {
    borderWidth: 1,
    borderRadius: 12,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  retryBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  footer: {
    borderTopWidth: 1,
  },
});

module.exports = ScreenShell;
module.exports.ScreenShell = ScreenShell;
