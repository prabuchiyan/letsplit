const React = require('react');
const { createNativeStackNavigator } = require('@react-navigation/native-stack');
const { DARK_THEME } = require('../theme/tokens');
const LoginScreen = require('../screens/auth/LoginScreen');
const RegisterScreen = require('../screens/auth/RegisterScreen');
const ForgotPasswordScreen = require('../screens/auth/ForgotPasswordScreen');

const AuthStack = createNativeStackNavigator();

/**
 * Unauthenticated navigation stack for Login, Register, and Password Reset.
 */
function AuthNavigator() {
  return (
    <AuthStack.Navigator
      initialRouteName="Login"
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: DARK_THEME.bg },
        animation: 'slide_from_right',
      }}
    >
      <AuthStack.Screen name="Login" component={LoginScreen} />
      <AuthStack.Screen name="Register" component={RegisterScreen} />
      <AuthStack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
    </AuthStack.Navigator>
  );
}

module.exports = AuthNavigator;
module.exports.AuthNavigator = AuthNavigator;
