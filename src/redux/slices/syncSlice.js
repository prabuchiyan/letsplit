const { createSlice } = require('@reduxjs/toolkit');

const initialState = {
  status: 'IDLE',
  pendingCount: 0,
  failedCount: 0,
  lastSyncedAt: null,
  lastError: null,
};

const syncSlice = createSlice({
  name: 'sync',
  initialState,
  reducers: {
    setSyncStatus(state, action) {
      const payload = action.payload || {};
      if (payload.status !== undefined) state.status = payload.status;
      if (payload.pendingCount !== undefined) state.pendingCount = Number(payload.pendingCount);
      if (payload.failedCount !== undefined) state.failedCount = Number(payload.failedCount);
      if (payload.lastSyncedAt !== undefined) state.lastSyncedAt = payload.lastSyncedAt;
      if (payload.lastError !== undefined) state.lastError = payload.lastError;
    },
    clearSyncState() {
      return { ...initialState };
    },
  },
});

module.exports = {
  syncSlice,
  syncReducer: syncSlice.reducer,
  ...syncSlice.actions,
};
