const React = require('react');
const { View, Text, Pressable, ActivityIndicator, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const ScreenShell = require('../../components/ScreenShell');
const { useTheme } = require('../../context/ThemeContext');
const { isFirebaseConfigured } = require('../../services/firebase');
const { sendPasswordReset } = require('../../services/authService');
const {
  mapAuthErrorMessage,
  FirebaseConfigWarningBanner,
  AuthField,
} = require('./authUi');

function ForgotPasswordScreen({ navigation, route }) {
  const { colors, spacing, typography } = useTheme();
  const firebaseReady = isFirebaseConfigured();

  const [email, setEmail] = React.useState(route?.params?.email || '');
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);
  const [sent, setSent] = React.useState(false);

  const handleSendReset = React.useCallback(async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    if (!firebaseReady) {
      setErrorMsg('Firebase is not configured. Add .env keys first.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      await sendPasswordReset(trimmedEmail);
      setSent(true);
    } catch (err) {
      setErrorMsg(mapAuthErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }, [email, firebaseReady]);

  return (
    <ScreenShell
      title="Reset Password"
      subtitle="We will email you a password reset link"
      showSyncBanner={false}
      contentContainerStyle={styles.container}
    >
      {!firebaseReady ? <FirebaseConfigWarningBanner /> : null}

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
        {sent ? (
          <View
            style={[
              styles.feedbackBox,
              {
                borderColor: colors.success,
                backgroundColor: colors.bg,
                padding: spacing.md,
                marginBottom: spacing.md,
              },
            ]}
          >
            <MaterialCommunityIcons
              name="check-circle-outline"
              size={20}
              color={colors.success}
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
              Reset instructions sent to {email.trim()}. Check your inbox and spam folder.
            </Text>
          </View>
        ) : null}

        {errorMsg ? (
          <View
            style={[
              styles.feedbackBox,
              {
                borderColor: colors.danger,
                backgroundColor: colors.bg,
                padding: spacing.sm,
                marginBottom: spacing.md,
              },
            ]}
          >
            <MaterialCommunityIcons name="alert-circle-outline" size={16} color={colors.danger} />
            <Text
              style={{
                flex: 1,
                color: colors.danger,
                fontFamily: typography.fontFamily.medium,
                fontSize: typography.sizes.xs,
              }}
            >
              {errorMsg}
            </Text>
          </View>
        ) : null}

        <AuthField
          label="Account Email"
          value={email}
          onChangeText={(text) => {
            setEmail(text);
            if (sent) setSent(false);
          }}
          placeholder="you@example.com"
          icon="email-outline"
          keyboardType="email-address"
          autoComplete="email"
          editable={!submitting}
          returnKeyType="done"
          onSubmitEditing={handleSendReset}
        />

        <Pressable
          disabled={submitting || !firebaseReady}
          onPress={handleSendReset}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: colors.primary,
              opacity: submitting || !firebaseReady ? 0.55 : pressed ? 0.85 : 1,
              marginTop: spacing.xs,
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
              Send Reset Link
            </Text>
          )}
        </Pressable>
      </View>

      <Pressable
        onPress={() => navigation.goBack()}
        style={[styles.backLink, { marginTop: spacing.xl }]}
        hitSlop={8}
      >
        <Text
          style={{
            color: colors.primary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.caption.fontSize,
          }}
        >
          Back to Sign In
        </Text>
      </Pressable>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingTop: 16,
    paddingBottom: 24,
  },
  card: {
    borderWidth: 1,
    borderRadius: 16,
  },
  feedbackBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    gap: 8,
  },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backLink: {
    alignSelf: 'center',
  },
});

module.exports = ForgotPasswordScreen;
module.exports.ForgotPasswordScreen = ForgotPasswordScreen;
