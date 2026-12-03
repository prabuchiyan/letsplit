const CONNECTIVITY_ERROR_CODES = new Set([
  'unavailable',
  'network-request-failed',
  'auth/network-request-failed',
]);

/**
 * Determine whether an error indicates transient network or Firestore offline unavailability.
 * @param {unknown} err
 * @returns {boolean}
 */
function isConnectivityError(err) {
  if (!err) {
    return false;
  }
  const code =
    typeof err === 'object' && err.code !== undefined && err.code !== null
      ? String(err.code).toLowerCase()
      : '';
  if (CONNECTIVITY_ERROR_CODES.has(code)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /unavailable|network-request-failed|client is offline|failed to fetch|network error|network|offline|timeout/i.test(
    msg
  );
}

/**
 * Format an error for UI display, returning a clear offline hint for connectivity failures.
 * @param {unknown} err
 * @param {string} [offlineFallback]
 * @returns {string}
 */
function formatMutationError(err, offlineFallback) {
  if (offlineFallback && isConnectivityError(err)) {
    return offlineFallback;
  }
  return err instanceof Error ? err.message : String(err);
}

module.exports = {
  isConnectivityError,
  formatMutationError,
};
