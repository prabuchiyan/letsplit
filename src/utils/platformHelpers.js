function resolveReactNativeModule() {
  try {
    // eslint-disable-next-line global-require
    return require('react-native');
  } catch (_err) {
    return {};
  }
}

/**
 * Subscribe to Android hardware back presses while safely returning a no-op cleanup on web.
 * @param {object} options
 * @returns {() => void}
 */
function subscribeHardwareBack({
  Platform: platformOverride,
  BackHandler: backHandlerOverride,
  onBack,
} = {}) {
  const platform =
    platformOverride !== undefined ? platformOverride : resolveReactNativeModule().Platform;

  if ((platform && platform.OS === 'web') || typeof onBack !== 'function') {
    return () => {};
  }

  const backHandler =
    backHandlerOverride !== undefined
      ? backHandlerOverride
      : resolveReactNativeModule().BackHandler;

  if (!backHandler || typeof backHandler.addEventListener !== 'function') {
    return () => {};
  }

  const subscription = backHandler.addEventListener('hardwareBackPress', onBack);
  return () => {
    if (subscription && typeof subscription.remove === 'function') {
      subscription.remove();
    }
  };
}

/**
 * Return centered mobile-width container styling when running on web browsers.
 * @param {string} [platformOs]
 * @returns {object | null}
 */
function getShellWebContainerStyle(platformOs) {
  const resolvedOs =
    platformOs !== undefined ? platformOs : resolveReactNativeModule().Platform?.OS;
  if (resolvedOs === 'web') {
    return {
      width: '100%',
      maxWidth: 680,
      alignSelf: 'center',
    };
  }
  return null;
}

/**
 * Share an invite message on native or via Web Share / clipboard fallback on browsers.
 * @param {object} options
 * @returns {Promise<'shared' | 'copied' | 'code_visible'>}
 */
async function shareInviteMessage({
  code,
  message,
  Platform: platformOverride,
  Share: shareOverride,
  navigatorObj,
} = {}) {
  const rn =
    platformOverride === undefined || shareOverride === undefined
      ? resolveReactNativeModule()
      : {};
  const platform = platformOverride !== undefined ? platformOverride : rn.Platform;
  const shareApi = shareOverride !== undefined ? shareOverride : rn.Share;

  if (platform && platform.OS === 'web') {
    const nav =
      navigatorObj !== undefined
        ? navigatorObj
        : typeof globalThis !== 'undefined'
          ? globalThis.navigator
          : undefined;

    if (nav && typeof nav.share === 'function') {
      try {
        await nav.share({
          title: 'LetSplit Invite Code',
          text: message,
        });
        return 'shared';
      } catch (_err) {
        // Fall back to clipboard or visible invite code card below.
      }
    }

    if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(code);
        return 'copied';
      } catch (_err) {
        // Fall through to visible code state.
      }
    }

    return 'code_visible';
  }

  if (shareApi && typeof shareApi.share === 'function') {
    await shareApi.share({ message });
    return 'shared';
  }

  return 'code_visible';
}

module.exports = {
  subscribeHardwareBack,
  getShellWebContainerStyle,
  shareInviteMessage,
};
