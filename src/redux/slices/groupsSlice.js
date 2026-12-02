const { createSlice } = require('@reduxjs/toolkit');

const initialState = {
  items: [],
  activeGroupId: null,
  membersByGroupId: {},
};

const groupsSlice = createSlice({
  name: 'groups',
  initialState,
  reducers: {
    setGroups(state, action) {
      state.items = Array.isArray(action.payload) ? [...action.payload] : [];
    },
    upsertGroup(state, action) {
      const group = action.payload;
      if (!group || !group.id) {
        return;
      }
      const existingIndex = state.items.findIndex((item) => item.id === group.id);
      if (existingIndex >= 0) {
        state.items[existingIndex] = { ...state.items[existingIndex], ...group };
      } else {
        state.items.unshift(group);
      }
    },
    removeGroup(state, action) {
      const groupId = action.payload;
      state.items = state.items.filter((item) => item.id !== groupId);
      delete state.membersByGroupId[groupId];
      if (state.activeGroupId === groupId) {
        state.activeGroupId = null;
      }
    },
    setActiveGroupId(state, action) {
      state.activeGroupId = action.payload ?? null;
    },
    setGroupMembers(state, action) {
      const { groupId, members } = action.payload || {};
      if (!groupId) {
        return;
      }
      state.membersByGroupId[groupId] = Array.isArray(members) ? [...members] : [];
    },
    clearGroupsState() {
      return {
        items: [],
        activeGroupId: null,
        membersByGroupId: {},
      };
    },
  },
});

module.exports = {
  groupsSlice,
  groupsReducer: groupsSlice.reducer,
  ...groupsSlice.actions,
};
