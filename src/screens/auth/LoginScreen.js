const React = require('react');
const { View, Text, Pressable, ActivityIndicator, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch } = require('react-redux');
const ScreenShell = require('../../components/ScreenShell');
const { useTheme } = require('../../context/ThemeContext');
const { isFirebaseConfigured } = require('../../services/firebase');
const { loginUser } = require('../../services/authService');
const { setAuthUser } = require('../../redux/slices/authSlice');
const {
  mapAuthErrorMessage,
  FirebaseConfigWarningBanner,
  AuthField,
} = require('./authUi');

function LoginScreen({ navigation }) {
  const { colors, spacing, typography } = useTheme();
  const dispatch = useDispatch();
  const firebaseReady = isFirebaseConfigured();

  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);

  const handleLogin = React.useCallback(async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    if (!password) {
      setErrorMsg('Enter your password.');
      return;
    }
    if (!firebaseReady) {
      setErrorMsg('Firebase is not configured. Add .env keys first.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const user = await loginUser({ email: trimmedEmail, password });
      dispatch(setAuthUser(user));
    } catch (err) {
      setErrorMsg(mapAuthErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }, [email, password, firebaseReady, dispatch]);

  return (
    <ScreenShell
      showBack={false}
      showSyncBanner={false}
      contentContainerStyle={styles.container}
    >
      <View style={styles.brandBlock}>
        <View
          style={[
            styles.logoBadge,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.border,
            },
          ]}
        >
          <MaterialCommunityIcons name="cash-multiple" size={30} color={colors.primary} />
        </View>
        <Text
          style={{
            color: colors.textPrimary,
            fontFamily: typography.fontFamily.heading,
            fontSize: typography.h1.fontSize,
            lineHeight: typography.h1.lineHeight,
            marginTop: spacing.md,
          }}
        >
          LetSplit
        </Text>
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.caption.fontSize,
            lineHeight: typography.caption.lineHeight,
            marginTop: spacing.xs,
            textAlign: 'center',
          }}
        >
          Split group expenses cleanly in INR (₹)
        </Text>
      </View>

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
        <Text
          style={{
            color: colors.textPrimary,
            fontFamily: typography.fontFamily.headingSemiBold,
            fontSize: typography.h3.fontSize,
            marginBottom: spacing.lg,
          }}
        >
          Sign In
        </Text>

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
          placeholder="Enter your password"
          icon="lock-outline"
          secureTextEntry
          autoComplete="password"
          editable={!submitting}
          returnKeyType="done"
          onSubmitEditing={handleLogin}
        />

        <Pressable
          onPress={() => navigation.navigate('ForgotPassword', { email: email.trim() })}
          style={styles.forgotLink}
          hitSlop={6}
        >
          <Text
            style={{
              color: colors.primary,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            Forgot Password?
          </Text>
        </Pressable>

        <Pressable
          disabled={submitting || !firebaseReady}
          onPress={handleLogin}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: colors.primary,
              opacity: submitting || !firebaseReady ? 0.55 : pressed ? 0.85 : 1,
              marginTop: spacing.md,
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
              Sign In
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
          New to LetSplit?
        </Text>
        <Pressable onPress={() => navigation.navigate('Register')} hitSlop={8}>
          <Text
            style={{
              color: colors.primary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.caption.fontSize,
            }}
          >
            Create an account
          </Text>
        </Pressable>
      </View>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  container: {
    justifyContent: 'center',
    paddingVertical: 24,
  },
  brandBlock: {
    alignItems: 'center',
    marginBottom: 24,
  },
  logoBadge: {
    width: 60,
    height: 60,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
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
  forgotLink: {
    alignSelf: 'flex-end',
    marginBottom: 4,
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

module.exports = LoginScreen;
module.exports.LoginScreen = LoginScreen;
