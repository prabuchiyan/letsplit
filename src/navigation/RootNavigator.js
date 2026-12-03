const React = require('react');
const { NavigationContainer, DarkTheme } = require('@react-navigation/native');
const { createNativeStackNavigator } = require('@react-navigation/native-stack');
const { useSelector } = require('react-redux');
const { useTheme } = require('../context/ThemeContext');
const AuthNavigator = require('./AuthNavigator');
const MainTabs = require('./MainTabs');
const CreateGroupScreen = require('../screens/groups/CreateGroupScreen');
const JoinGroupScreen = require('../screens/groups/JoinGroupScreen');
const GroupDetailScreen = require('../screens/groups/GroupDetailScreen');
const GroupMembersScreen = require('../screens/groups/GroupMembersScreen');
const GroupSettingsScreen = require('../screens/groups/GroupSettingsScreen');
const GroupBalancesScreen = require('../screens/balances/GroupBalancesScreen');
const AddEditExpenseScreen = require('../screens/expenses/AddEditExpenseScreen');
const ExpenseDetailScreen = require('../screens/expenses/ExpenseDetailScreen');
const RecordSettlementScreen = require('../screens/settlements/RecordSettlementScreen');
const CsvExportScreen = require('../screens/profile/CsvExportScreen');

const AppStack = createNativeStackNavigator();

const APP_SCREEN_ROUTES = [
  'MainTabs',
  'CreateGroup',
  'JoinGroup',
  'GroupDetail',
  'GroupMembers',
  'GroupSettings',
  'GroupBalances',
  'AddEditExpense',
  'ExpenseDetail',
  'RecordSettlement',
  'CsvExport',
];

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
          key="app"
          initialRouteName="MainTabs"
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
            animation: 'slide_from_right',
          }}
        >
          <AppStack.Screen name="MainTabs" component={MainTabs} />
          <AppStack.Screen name="CreateGroup" component={CreateGroupScreen} />
          <AppStack.Screen name="JoinGroup" component={JoinGroupScreen} />
          <AppStack.Screen name="GroupDetail" component={GroupDetailScreen} />
          <AppStack.Screen name="GroupMembers" component={GroupMembersScreen} />
          <AppStack.Screen name="GroupSettings" component={GroupSettingsScreen} />
          <AppStack.Screen name="GroupBalances" component={GroupBalancesScreen} />
          <AppStack.Screen name="AddEditExpense" component={AddEditExpenseScreen} />
          <AppStack.Screen name="ExpenseDetail" component={ExpenseDetailScreen} />
          <AppStack.Screen name="RecordSettlement" component={RecordSettlementScreen} />
          <AppStack.Screen name="CsvExport" component={CsvExportScreen} />
        </AppStack.Navigator>
      ) : (
        <AuthNavigator key="auth" />
      )}
    </NavigationContainer>
  );
}

module.exports = RootNavigator;
module.exports.RootNavigator = RootNavigator;
module.exports.APP_SCREEN_ROUTES = APP_SCREEN_ROUTES;
