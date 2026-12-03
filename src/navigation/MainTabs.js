const React = require('react');
const { View, Text, Pressable, BackHandler, Platform, StyleSheet } = require('react-native');
const { useSafeAreaInsets } = require('react-native-safe-area-context');
const { useFocusEffect } = require('@react-navigation/native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useTheme } = require('../context/ThemeContext');
const { subscribeHardwareBack } = require('../utils/platformHelpers');
const DashboardScreen = require('../screens/main/DashboardScreen');
const GroupsScreen = require('../screens/main/GroupsScreen');
const ActivityScreen = require('../screens/main/ActivityScreen');
const ProfileScreen = require('../screens/main/ProfileScreen');

const TAB_CONFIG = [
  {
    key: 'Dashboard',
    label: 'Dashboard',
    icon: 'view-dashboard-outline',
    activeIcon: 'view-dashboard',
  },
  {
    key: 'Groups',
    label: 'Groups',
    icon: 'account-group-outline',
    activeIcon: 'account-group',
  },
  {
    key: 'Activity',
    label: 'Activity',
    icon: 'history',
    activeIcon: 'history',
  },
  {
    key: 'Profile',
    label: 'Profile',
    icon: 'account-circle-outline',
    activeIcon: 'account-circle',
  },
];

/**
 * Pure-JS bottom tab bar container inside NativeStack (zero external bottom-tabs dependency).
 * Handles Android hardware Back to return from secondary tabs to Dashboard before exit.
 */
function MainTabs({ navigation, route, tabScreens }) {
  const { colors, typography } = useTheme();
  const insets = useSafeAreaInsets();
  const requestedTab = route?.params?.tab || route?.params?.initialTab;
  const [activeTab, setActiveTab] = React.useState(
    TAB_CONFIG.some((t) => t.key === requestedTab) ? requestedTab : 'Dashboard'
  );

  React.useEffect(() => {
    if (requestedTab && TAB_CONFIG.some((t) => t.key === requestedTab)) {
      setActiveTab(requestedTab);
    }
  }, [requestedTab]);

  useFocusEffect(
    React.useCallback(() => {
      return subscribeHardwareBack({
        Platform,
        BackHandler,
        onBack: () => {
          if (activeTab !== 'Dashboard') {
            setActiveTab('Dashboard');
            return true;
          }
          return false;
        },
      });
    }, [activeTab])
  );

  const screensMap = React.useMemo(
    () => ({
      Dashboard: DashboardScreen,
      Groups: GroupsScreen,
      Activity: ActivityScreen,
      Profile: ProfileScreen,
      ...(tabScreens || {}),
    }),
    [tabScreens]
  );

  const ActiveComponent = screensMap[activeTab] || DashboardScreen;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <View style={styles.content}>
        <ActiveComponent
          navigation={navigation}
          route={route}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
        />
      </View>

      <View
        style={[
          styles.tabBar,
          {
            backgroundColor: colors.cardBg,
            borderTopColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 8),
          },
        ]}
      >
        {TAB_CONFIG.map((tab) => {
          const isActive = activeTab === tab.key;
          const tint = isActive ? colors.primary : colors.textSecondary;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setActiveTab(tab.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
              style={({ pressed }) => [
                styles.tabItem,
                { opacity: pressed ? 0.75 : 1 },
              ]}
            >
              <MaterialCommunityIcons
                name={isActive ? tab.activeIcon : tab.icon}
                size={22}
                color={tint}
              />
              <Text
                numberOfLines={1}
                style={{
                  color: tint,
                  fontFamily: isActive
                    ? typography.fontFamily.semiBold
                    : typography.fontFamily.medium,
                  fontSize: 11,
                  marginTop: 2,
                }}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    paddingTop: 8,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
  },
});

module.exports = MainTabs;
module.exports.MainTabs = MainTabs;
module.exports.TAB_CONFIG = TAB_CONFIG;
