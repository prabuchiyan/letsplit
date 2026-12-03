const React = require('react');
const { DARK_THEME, SPACING, TYPOGRAPHY } = require('../theme/tokens');

const DEFAULT_THEME_VALUE = {
  colors: DARK_THEME,
  theme: DARK_THEME,
  spacing: SPACING,
  typography: TYPOGRAPHY,
  isDark: true,
};

const ThemeContext = React.createContext(DEFAULT_THEME_VALUE);

function ThemeProvider({ children, value }) {
  const contextValue = React.useMemo(
    () => (value ? { ...DEFAULT_THEME_VALUE, ...value } : DEFAULT_THEME_VALUE),
    [value]
  );

  return React.createElement(
    ThemeContext.Provider,
    { value: contextValue },
    children
  );
}

function useTheme() {
  return React.useContext(ThemeContext);
}

module.exports = {
  ThemeContext,
  ThemeProvider,
  useTheme,
};
