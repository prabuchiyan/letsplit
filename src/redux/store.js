const { configureStore } = require('@reduxjs/toolkit');
const { authReducer, clearAuthState } = require('./slices/authSlice');
const { groupsReducer, clearGroupsState } = require('./slices/groupsSlice');
const { ledgerReducer, clearLedgerState } = require('./slices/ledgerSlice');
const { syncReducer, clearSyncState } = require('./slices/syncSlice');

function createAppStore(preloadedState) {
  return configureStore({
    reducer: {
      auth: authReducer,
      groups: groupsReducer,
      ledger: ledgerReducer,
      sync: syncReducer,
    },
    preloadedState,
  });
}

const store = createAppStore();

/**
 * Reset all Redux slices back to their initial logged-out state.
 * @param {Function} [dispatch=store.dispatch]
 */
function resetAllState(dispatch = store.dispatch) {
  dispatch(clearAuthState());
  dispatch(clearGroupsState());
  dispatch(clearLedgerState());
  dispatch(clearSyncState());
}

module.exports = {
  store,
  createAppStore,
  resetAllState,
};
