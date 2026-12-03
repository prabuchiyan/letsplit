const { createSlice } = require('@reduxjs/toolkit');
const { removeGroup } = require('./groupsSlice');

const initialState = {
  expensesByGroupId: {},
  settlementsByGroupId: {},
};

function upsertById(list, item, prependOnInsert = true) {
  const next = Array.isArray(list) ? [...list] : [];
  const index = next.findIndex((entry) => entry.id === item.id);
  if (index >= 0) {
    next[index] = { ...next[index], ...item };
  } else if (prependOnInsert) {
    next.unshift(item);
  } else {
    next.push(item);
  }
  return next;
}

const ledgerSlice = createSlice({
  name: 'ledger',
  initialState,
  reducers: {
    setGroupExpenses(state, action) {
      const { groupId, expenses } = action.payload || {};
      if (!groupId) {
        return;
      }
      state.expensesByGroupId[groupId] = Array.isArray(expenses) ? [...expenses] : [];
    },
    upsertExpenseLocal(state, action) {
      const payload = action.payload || {};
      const expense = payload.expense || payload;
      const groupId = payload.groupId || expense.groupId;
      if (!groupId || !expense || !expense.id) {
        return;
      }
      state.expensesByGroupId[groupId] = upsertById(
        state.expensesByGroupId[groupId],
        expense,
        true
      );
    },
    appendExpensePage(state, action) {
      const { groupId, expenses } = action.payload || {};
      if (!groupId || !Array.isArray(expenses)) {
        return;
      }
      let nextList = Array.isArray(state.expensesByGroupId[groupId])
        ? [...state.expensesByGroupId[groupId]]
        : [];
      for (const expense of expenses) {
        if (expense && expense.id) {
          nextList = upsertById(nextList, expense, false);
        }
      }
      state.expensesByGroupId[groupId] = nextList;
    },
    setGroupSettlements(state, action) {
      const { groupId, settlements } = action.payload || {};
      if (!groupId) {
        return;
      }
      state.settlementsByGroupId[groupId] = Array.isArray(settlements)
        ? [...settlements]
        : [];
    },
    upsertSettlementLocal(state, action) {
      const payload = action.payload || {};
      const settlement = payload.settlement || payload;
      const groupId = payload.groupId || settlement.groupId;
      if (!groupId || !settlement || !settlement.id) {
        return;
      }
      state.settlementsByGroupId[groupId] = upsertById(
        state.settlementsByGroupId[groupId],
        settlement,
        true
      );
    },
    clearGroupLedger(state, action) {
      const groupId = action.payload;
      if (!groupId) {
        return;
      }
      delete state.expensesByGroupId[groupId];
      delete state.settlementsByGroupId[groupId];
    },
    clearLedgerState() {
      return {
        expensesByGroupId: {},
        settlementsByGroupId: {},
      };
    },
  },
  extraReducers: (builder) => {
    builder.addCase(removeGroup, (state, action) => {
      const groupId = action.payload;
      if (!groupId) {
        return;
      }
      delete state.expensesByGroupId[groupId];
      delete state.settlementsByGroupId[groupId];
    });
  },
});

module.exports = {
  ledgerSlice,
  ledgerReducer: ledgerSlice.reducer,
  ...ledgerSlice.actions,
};
