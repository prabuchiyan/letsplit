const { createSlice } = require('@reduxjs/toolkit');

const initialState = {
  user: null,
  isAuthenticated: false,
  loading: false,
  error: null,
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setAuthUser(state, action) {
      const user = action.payload || null;
      state.user = user;
      state.isAuthenticated = Boolean(user);
      state.loading = false;
      state.error = null;
    },
    setAuthLoading(state, action) {
      state.loading = Boolean(action.payload);
    },
    setAuthError(state, action) {
      state.error = action.payload ?? null;
      state.loading = false;
    },
    updateDisplayNameLocal(state, action) {
      if (!state.user) {
        return;
      }
      const nextName =
        typeof action.payload === 'string'
          ? action.payload
          : action.payload?.displayName;
      if (typeof nextName === 'string') {
        state.user.displayName = nextName;
      }
    },
    clearAuthState() {
      return { ...initialState };
    },
  },
});

module.exports = {
  authSlice,
  authReducer: authSlice.reducer,
  ...authSlice.actions,
};
