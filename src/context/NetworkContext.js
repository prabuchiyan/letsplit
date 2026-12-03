const React = require('react');

const DEFAULT_PROBE_URL = 'https://clients3.google.com/generate_204';
const DEFAULT_TIMEOUT_MS = 4000;

function interpretProbeOutcome(result) {
  if (typeof result === 'boolean') {
    return result;
  }
  if (result && typeof result === 'object') {
    if (typeof result.status === 'number') {
      return result.status >= 200 && result.status < 500;
    }
    if (typeof result.ok === 'boolean') {
      return result.ok;
    }
  }
  return Boolean(result);
}

async function defaultFetchProbe({ signal, url }) {
  if (typeof globalThis.fetch !== 'function') {
    return false;
  }
  const response = await globalThis.fetch(url, {
    method: 'HEAD',
    cache: 'no-store',
    signal,
  });
  return interpretProbeOutcome(response);
}

/**
 * Pure-JS network reachability state machine with AbortController timeout support.
 * Requires no native networking modules.
 * @param {object} [options]
 */
function createReachabilityChecker({
  probeFn = defaultFetchProbe,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  probeUrl = DEFAULT_PROBE_URL,
  initialOnline = true,
  nowFn = () => Date.now(),
  onStateChange,
} = {}) {
  let state = {
    isOnline: Boolean(initialOnline),
    isChecking: false,
    lastCheckedAt: null,
  };
  let inFlightPromise = null;

  function notify(nextState) {
    state = nextState;
    if (typeof onStateChange === 'function') {
      onStateChange({ ...state });
    }
  }

  function getState() {
    return { ...state };
  }

  function reportNetworkFailure() {
    notify({
      ...state,
      isOnline: false,
      lastCheckedAt: nowFn(),
    });
    return getState();
  }

  function reportNetworkSuccess() {
    notify({
      ...state,
      isOnline: true,
      lastCheckedAt: nowFn(),
    });
    return getState();
  }

  async function checkReachability() {
    if (inFlightPromise) {
      return inFlightPromise;
    }

    notify({
      ...state,
      isChecking: true,
    });

    inFlightPromise = (async () => {
      const controller =
        typeof AbortController === 'function' ? new AbortController() : null;
      const timerId = setTimeout(() => {
        if (controller) {
          controller.abort();
        }
      }, timeoutMs);

      let nextOnline = false;
      try {
        const outcome = await probeFn({
          signal: controller ? controller.signal : undefined,
          url: probeUrl,
        });
        nextOnline = interpretProbeOutcome(outcome);
      } catch (_err) {
        nextOnline = false;
      } finally {
        clearTimeout(timerId);
        inFlightPromise = null;
        notify({
          isOnline: nextOnline,
          isChecking: false,
          lastCheckedAt: nowFn(),
        });
      }

      return nextOnline;
    })();

    return inFlightPromise;
  }

  return {
    getState,
    checkReachability,
    reportNetworkFailure,
    reportNetworkSuccess,
  };
}

const DEFAULT_NETWORK_CONTEXT = {
  isOnline: true,
  isChecking: false,
  lastCheckedAt: null,
  checkReachability: async () => true,
  reportNetworkFailure: () => {},
  reportNetworkSuccess: () => {},
};

const NetworkContext = React.createContext(DEFAULT_NETWORK_CONTEXT);

function NetworkProvider({ children, probeFn, timeoutMs, probeUrl }) {
  const [networkState, setNetworkState] = React.useState({
    isOnline: true,
    isChecking: false,
    lastCheckedAt: null,
  });

  const isMountedRef = React.useRef(true);
  const checkerRef = React.useRef(null);
  if (!checkerRef.current) {
    checkerRef.current = createReachabilityChecker({
      probeFn,
      timeoutMs,
      probeUrl,
      onStateChange: (nextState) => {
        if (isMountedRef.current) {
          setNetworkState(nextState);
        }
      },
    });
  }

  React.useEffect(() => {
    isMountedRef.current = true;
    const checker = checkerRef.current;
    checker.checkReachability();

    let subscription = null;
    const isNodeRuntime =
      typeof process !== 'undefined' &&
      Boolean(process.versions && process.versions.node);
    if (!isNodeRuntime) {
      try {
        const { AppState } = require('react-native');
        if (AppState && typeof AppState.addEventListener === 'function') {
          subscription = AppState.addEventListener('change', (nextAppState) => {
            if (nextAppState === 'active') {
              checker.checkReachability();
            }
          });
        }
      } catch (_err) {
        // Allow running in non-RN environments such as pure Node test runners.
      }
    }

    return () => {
      isMountedRef.current = false;
      if (subscription && typeof subscription.remove === 'function') {
        subscription.remove();
      }
    };
  }, []);

  const checkReachability = React.useCallback(
    () => checkerRef.current.checkReachability(),
    []
  );
  const reportNetworkFailure = React.useCallback(
    () => checkerRef.current.reportNetworkFailure(),
    []
  );
  const reportNetworkSuccess = React.useCallback(
    () => checkerRef.current.reportNetworkSuccess(),
    []
  );

  const contextValue = React.useMemo(
    () => ({
      isOnline: networkState.isOnline,
      isChecking: networkState.isChecking,
      lastCheckedAt: networkState.lastCheckedAt,
      checkReachability,
      reportNetworkFailure,
      reportNetworkSuccess,
    }),
    [
      networkState.isOnline,
      networkState.isChecking,
      networkState.lastCheckedAt,
      checkReachability,
      reportNetworkFailure,
      reportNetworkSuccess,
    ]
  );

  return React.createElement(
    NetworkContext.Provider,
    { value: contextValue },
    children
  );
}

function useNetwork() {
  return React.useContext(NetworkContext);
}

module.exports = {
  DEFAULT_PROBE_URL,
  DEFAULT_TIMEOUT_MS,
  defaultFetchProbe,
  interpretProbeOutcome,
  createReachabilityChecker,
  NetworkContext,
  NetworkProvider,
  useNetwork,
};
