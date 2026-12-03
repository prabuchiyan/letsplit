const React = require('react');
const { Text, StyleSheet } = require('react-native');
const { useTheme } = require('../context/ThemeContext');
const { formatPaiseToInr } = require('../calculations/money');

/**
 * Render an integer paise amount in Indian Rupees with semantic color coding.
 * Positive (> 0) renders in green, negative (< 0) in red, zero in muted secondary text.
 */
function BalanceText({
  paise = 0,
  showSymbol = true,
  showSign = false,
  variant = 'body',
  positiveColor,
  negativeColor,
  zeroColor,
  style,
  numberOfLines,
  testID,
}) {
  const { colors, typography } = useTheme();

  const safePaise = Number.isSafeInteger(paise) ? paise : 0;
  const formatted = formatPaiseToInr(safePaise, { showSymbol, showSign });

  const resolvedColor =
    safePaise > 0
      ? positiveColor || colors.success
      : safePaise < 0
        ? negativeColor || colors.danger
        : zeroColor || colors.textSecondary;

  const variantStyle = resolveVariantStyle(variant, typography);

  return React.createElement(
    Text,
    {
      testID,
      numberOfLines,
      style: [styles.base, variantStyle, { color: resolvedColor }, style],
    },
    formatted
  );
}

function resolveVariantStyle(variant, typography) {
  switch (variant) {
    case 'h1':
      return {
        fontSize: typography.h1.fontSize,
        lineHeight: typography.h1.lineHeight,
        fontFamily: typography.fontFamily.heading,
      };
    case 'h2':
      return {
        fontSize: typography.h2.fontSize,
        lineHeight: typography.h2.lineHeight,
        fontFamily: typography.fontFamily.heading,
      };
    case 'h3':
      return {
        fontSize: typography.h3.fontSize,
        lineHeight: typography.h3.lineHeight,
        fontFamily: typography.fontFamily.semiBold,
      };
    case 'caption':
      return {
        fontSize: typography.caption.fontSize,
        lineHeight: typography.caption.lineHeight,
        fontFamily: typography.fontFamily.medium,
      };
    case 'label':
      return {
        fontSize: typography.label.fontSize,
        lineHeight: typography.label.lineHeight,
        fontFamily: typography.fontFamily.semiBold,
      };
    case 'body':
    default:
      return {
        fontSize: typography.body.fontSize,
        lineHeight: typography.body.lineHeight,
        fontFamily: typography.fontFamily.semiBold,
      };
  }
}

const styles = StyleSheet.create({
  base: {
    fontVariant: ['tabular-nums'],
  },
});

module.exports = BalanceText;
module.exports.BalanceText = BalanceText;
