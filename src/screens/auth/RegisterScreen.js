const React = require('react');
const { View, Text, Pressable, ActivityIndicator, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch } = require('react-redux');
const ScreenShell = require('../../components/ScreenShell');
const { useTheme } = require('../../context/ThemeContext');
const { isFirebaseConfigured } = require('../../services/firebase');
const { registerUser } = require('../../services/authService');
const { setAuthUser } = require('../../redux/slices/authSlice');
const {
  mapAuthErrorMessage,
  FirebaseConfigWarningBanner,
  AuthField,
} = require('./authUi');

function RegisterScreen({ navigation }) {
  const { colors, spacing, typography } = useTheme();
  const dispatch = useDispatch();
  const firebaseReady = isFirebaseConfigured();

  const [displayName, setDisplayName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);

  const handleRegister = React.useCallback(async () => {
    const trimmedName = displayName.trim();
    const trimmedEmail = email.trim();

    if (!trimmedName) {
      setErrorMsg('Enter your display name.');
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    if (!firebaseReady) {
      setErrorMsg('Firebase is not configured. Add .env keys first.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const user = await registerUser({
        email: trimmedEmail,
        password,
        displayName: trimmedName,
      });
      dispatch(setAuthUser(user));
    } catch (err) {
      setErrorMsg(mapAuthErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }, [displayName, email, password, confirmPassword, firebaseReady, dispatch]);

  return (
    <ScreenShell
      title="Create Account"
      subtitle="Join or create shared INR groups"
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
        {errorMsg ? (
          <View
            style={[
              styles.errorBox,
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
          label="Display Name"
          value={displayName}
          onChangeText={setDisplayName}
          placeholder="e.g. Aarav Sharma"
          icon="account-outline"
          autoCapitalize="words"
          autoComplete="name"
          editable={!submitting}
        />

        <AuthField
          label="Email"
          value={email}
          onChangeText={setEmail}
          placeholder="you@example.com"
          icon="email-outline"
          keyboardType="email-address"
          autoComplete="email"
          editable={!submitting}
        />

        <AuthField
          label="Password"
          value={password}
          onChangeText={setPassword}
          placeholder="At least 6 characters"
          icon="lock-outline"
          secureTextEntry
          autoComplete="password-new"
          editable={!submitting}
        />

        <AuthField
          label="Confirm Password"
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          placeholder="Re-enter password"
          icon="lock-check-outline"
          secureTextEntry
          editable={!submitting}
          returnKeyType="done"
          onSubmitEditing={handleRegister}
        />

        <Pressable
          disabled={submitting || !firebaseReady}
          onPress={handleRegister}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: colors.primary,
              opacity: submitting || !firebaseReady ? 0.55 : pressed ? 0.85 : 1,
              marginTop: spacing.sm,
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
              Create Account
            </Text>
          )}
        </Pressable>
      </View>

      <View style={[styles.footerRow, { marginTop: spacing.xl }]}>
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.caption.fontSize,
          }}
        >
          Already have an account?
        </Text>
        <Pressable onPress={() => navigation.navigate('Login')} hitSlop={8}>
          <Text
            style={{
              color: colors.primary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.caption.fontSize,
            }}
          >
            Sign In
          </Text>
        </Pressable>
      </View>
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
  errorBox: {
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
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
});

module.exports = RegisterScreen;
module.exports.RegisterScreen = RegisterScreen;
