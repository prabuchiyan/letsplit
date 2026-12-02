const React = require('react');
const { View, Text, TextInput, Pressable, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useTheme } = require('../../context/ThemeContext');

/**
 * Translate Firebase Auth error codes and validation errors into clear user-facing copy.
 */
function mapAuthErrorMessage(err) {
  const code = err && typeof err === 'object' ? err.code : '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');

  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Check your internet connection and retry.';
    default:
      return rawMessage || 'Authentication failed. Please try again.';
  }
}

function FirebaseConfigWarningBanner() {
  const { colors, spacing, typography } = useTheme();

  return (
    <View
      style={[
        styles.banner,
        {
          backgroundColor: colors.cardBg,
          borderColor: colors.warning,
          padding: spacing.md,
          marginBottom: spacing.lg,
        },
      ]}
    >
      <MaterialCommunityIcons
        name="alert-outline"
        size={20}
        color={colors.warning}
        style={{ marginTop: 2 }}
      />
      <View style={styles.bannerBody}>
        <Text
          style={{
            color: colors.warning,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.caption.fontSize,
          }}
        >
          Firebase not configured
        </Text>
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.sizes.xs,
            lineHeight: 17,
            marginTop: 2,
          }}
        >
          Add EXPO_PUBLIC_FIREBASE_* keys to your .env file and restart Expo to enable sign-in and cloud sync.
        </Text>
      </View>
    </View>
  );
}

function AuthField({
  label,
  value,
  onChangeText,
  placeholder,
  icon,
  secureTextEntry = false,
  keyboardType = 'default',
  autoCapitalize = 'none',
  autoComplete,
  editable = true,
  returnKeyType = 'next',
  onSubmitEditing,
}) {
  const { colors, spacing, typography } = useTheme();
  const [hidden, setHidden] = React.useState(Boolean(secureTextEntry));

  return (
    <View style={{ marginBottom: spacing.md }}>
      <Text
        style={{
          color: colors.textSecondary,
          fontFamily: typography.fontFamily.semiBold,
          fontSize: typography.label.fontSize,
          marginBottom: spacing.xs,
        }}
      >
        {label}
      </Text>
      <View
        style={[
          styles.inputWrap,
          {
            backgroundColor: colors.bg,
            borderColor: colors.border,
            opacity: editable ? 1 : 0.65,
          },
        ]}
      >
        {icon ? (
          <MaterialCommunityIcons name={icon} size={18} color={colors.textMuted} />
        ) : null}
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.textMuted}
          secureTextEntry={Boolean(secureTextEntry && hidden)}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          autoComplete={autoComplete}
          autoCorrect={false}
          editable={editable}
          returnKeyType={returnKeyType}
          onSubmitEditing={onSubmitEditing}
          style={[
            styles.input,
            {
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
            },
          ]}
        />
        {secureTextEntry ? (
          <Pressable onPress={() => setHidden((prev) => !prev)} hitSlop={8}>
            <MaterialCommunityIcons
              name={hidden ? 'eye-outline' : 'eye-off-outline'}
              size={20}
              color={colors.textSecondary}
            />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  bannerBody: {
    flex: 1,
  },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 48,
    gap: 10,
  },
  input: {
    flex: 1,
    paddingVertical: 10,
  },
});

module.exports = {
  mapAuthErrorMessage,
  FirebaseConfigWarningBanner,
  AuthField,
};
