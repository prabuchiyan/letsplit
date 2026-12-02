const React = require('react');
const { NavigationContainer, DarkTheme } = require('@react-navigation/native');
const { createNativeStackNavigator } = require('@react-navigation/native-stack');
const { useSelector } = require('react-redux');
const { useTheme } = require('../context/ThemeContext');
const AuthNavigator = require('./AuthNavigator');
const MainTabs = require('./MainTabs');

const AppStack = createNativeStackNavigator();

/**
 * Root navigation tree switching between AuthNavigator and the authenticated AppStack.
 */
function RootNavigator() {
  const { colors } = useTheme();
  const isAuthenticated = useSelector((state) => Boolean(state.auth?.isAuthenticated));

  const navigationTheme = React.useMemo(
    () => ({
      ...DarkTheme,
      dark: true,
      colors: {
        ...DarkTheme.colors,
        primary: colors.primary,
        background: colors.bg,
        card: colors.cardBg,
        text: colors.textPrimary,
        border: colors.border,
        notification: colors.primary,
      },
    }),
    [colors]
  );

  return (
    <NavigationContainer theme={navigationTheme}>
      {isAuthenticated ? (
        <AppStack.Navigator
          initialRouteName="MainTabs"
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
            animation: 'slide_from_right',
          }}
        >
          <AppStack.Screen name="MainTabs" component={MainTabs} />
        </AppStack.Navigator>
      ) : (
        <AuthNavigator />
      )}
    </NavigationContainer>
  );
}

module.exports = RootNavigator;
module.exports.RootNavigator = RootNavigator;
