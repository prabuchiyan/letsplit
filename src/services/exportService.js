const { calculateGroupBalances } = require('../calculations/balanceEngine');
const { formatPaiseToDecimal } = require('../calculations/money');
const { buildGroupCsvExports } = require('../utils/csvExport');
const { ValidationError } = require('./expenseService');

const CSV_REPORT_KEYS = {
  expenses: 'expensesCsv',
  shares: 'sharesCsv',
  settlements: 'settlementsCsv',
  balances: 'balancesCsv',
};

function sanitizeFileSlug(value) {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'group';
}

function normalizeMembersList(members, membersById) {
  if (Array.isArray(members) && members.length > 0) {
    return members;
  }
  if (membersById instanceof Map) {
    return Array.from(membersById.values());
  }
  if (membersById && typeof membersById === 'object') {
    return Object.values(membersById);
  }
  return [];
}

function normalizeMembersMap(membersById, members) {
  if (membersById instanceof Map || (membersById && typeof membersById === 'object')) {
    return membersById;
  }
  const map = {};
  if (Array.isArray(members)) {
    for (const member of members) {
      const id = member && (member.id ?? member.memberId);
      if (id) {
        map[id] = member;
      }
    }
  }
  return map;
}

function formatFileTimestamp(nowMs) {
  return new Date(nowMs).toISOString().replace(/[:.]/g, '-');
}

function resolveBrowserDom(explicitDom) {
  if (
    explicitDom &&
    explicitDom.documentObj &&
    explicitDom.BlobCtor &&
    explicitDom.urlApi
  ) {
    return explicitDom;
  }
  if (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    typeof Blob === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    return {
      documentObj: document,
      BlobCtor: Blob,
      urlApi: URL,
    };
  }
  return null;
}

const BLOB_REVOKE_DELAY_MS = 1000;

/**
 * Trigger a browser Blob file download with safe DOM cleanup and deferred object URL revocation
 * so Chromium browsers finish reading the Blob before its URL is invalidated.
 * @param {object} options
 * @returns {{ fileUri: string, fileName: string, shared: false, downloaded: true }}
 */
function triggerBrowserFileDownload({ fileName, content, mimeType, dom } = {}) {
  const resolvedDom = resolveBrowserDom(dom);
  if (!resolvedDom || !resolvedDom.documentObj || !resolvedDom.urlApi || !resolvedDom.BlobCtor) {
    throw new Error('Browser file download APIs are unavailable');
  }

  const { documentObj, BlobCtor, urlApi, scheduleRevoke } = resolvedDom;
  const blob = new BlobCtor([content], { type: mimeType || 'text/plain;charset=utf-8' });
  const objectUrl = urlApi.createObjectURL(blob);
  let anchor = null;
  let downloadTriggered = false;

  try {
    anchor = documentObj.createElement('a');
    anchor.href = objectUrl;
    anchor.download = fileName;
    if (anchor.style) {
      anchor.style.display = 'none';
    }
    if (documentObj.body && typeof documentObj.body.appendChild === 'function') {
      documentObj.body.appendChild(anchor);
    }
    if (typeof anchor.click === 'function') {
      anchor.click();
    }
    downloadTriggered = true;
    return {
      fileUri: objectUrl,
      fileName,
      shared: false,
      downloaded: true,
    };
  } finally {
    try {
      if (anchor) {
        if (typeof anchor.remove === 'function') {
          anchor.remove();
        } else if (documentObj.body && typeof documentObj.body.removeChild === 'function') {
          documentObj.body.removeChild(anchor);
        }
      }
    } catch (_err) {
      // Ignore DOM cleanup errors after download attempt.
    }
    if (typeof urlApi.revokeObjectURL === 'function') {
      if (downloadTriggered) {
        const revokeFn = () => {
          try {
            urlApi.revokeObjectURL(objectUrl);
          } catch (_err) {
            // Ignore late revocation failure.
          }
        };
        if (typeof scheduleRevoke === 'function') {
          scheduleRevoke(revokeFn, BLOB_REVOKE_DELAY_MS);
        } else if (typeof setTimeout === 'function') {
          const timerId = setTimeout(revokeFn, BLOB_REVOKE_DELAY_MS);
          if (timerId && typeof timerId.unref === 'function') {
            timerId.unref();
          }
        } else {
          revokeFn();
        }
      } else {
        urlApi.revokeObjectURL(objectUrl);
      }
    }
  }
}

/**
 * Create an Export service with injectable FileSystem, Sharing, Web DOM, and clock dependencies.
 * @param {object} [deps]
 */
function createExportService(deps = {}) {
  function getNowMs() {
    return typeof deps.now === 'function' ? deps.now() : Date.now();
  }

  function resolveFileSystem(overrideFileSystem) {
    if (overrideFileSystem) {
      return overrideFileSystem;
    }
    if (deps.fileSystem) {
      return deps.fileSystem;
    }
    // Lazy-require expo-file-system so Node unit tests can require this module without Expo runtime.
    // eslint-disable-next-line global-require
    return require('expo-file-system');
  }

  function resolveSharing(overrideSharing) {
    if (overrideSharing) {
      return overrideSharing;
    }
    if (deps.sharing) {
      return deps.sharing;
    }
    // Lazy-require expo-sharing so Node unit tests can require this module without Expo runtime.
    // eslint-disable-next-line global-require
    return require('expo-sharing');
  }

  async function writeAndOptionallyShare({
    fileName,
    content,
    mimeType,
    uti,
    dialogTitle,
    share,
    fileSystem: overrideFileSystem,
    sharing: overrideSharing,
  }) {
    const hasNativeOverrides = Boolean(
      overrideFileSystem || deps.fileSystem || overrideSharing || deps.sharing
    );
    if (!hasNativeOverrides) {
      const webDom = resolveBrowserDom(deps.webDom);
      if (webDom) {
        return triggerBrowserFileDownload({
          fileName,
          content,
          mimeType,
          dom: webDom,
        });
      }
    }

    const fileSystem = resolveFileSystem(overrideFileSystem);
    const baseDir = fileSystem.cacheDirectory || fileSystem.documentDirectory;
    if (typeof baseDir !== 'string' || baseDir.length === 0) {
      throw new Error('Expo FileSystem cacheDirectory/documentDirectory is unavailable');
    }

    const separator = baseDir.endsWith('/') ? '' : '/';
    const fileUri = `${baseDir}${separator}${fileName}`;
    const encoding =
      fileSystem.EncodingType && fileSystem.EncodingType.UTF8
        ? fileSystem.EncodingType.UTF8
        : 'utf8';

    await fileSystem.writeAsStringAsync(fileUri, content, { encoding });

    const shouldShare = share !== false;
    if (shouldShare) {
      const sharing = resolveSharing(overrideSharing);
      if (typeof sharing.isAvailableAsync === 'function') {
        const available = await sharing.isAvailableAsync();
        if (!available) {
          throw new Error('File sharing is not available on this device');
        }
      }
      await sharing.shareAsync(fileUri, {
        mimeType,
        dialogTitle,
        UTI: uti,
      });
    }

    return {
      fileUri,
      fileName,
      shared: shouldShare,
    };
  }

  async function exportGroupCsv({
    group = {},
    members = [],
    membersById,
    expenses = [],
    settlements = [],
    summaryByMember,
    reportType = 'expenses',
    share = true,
    dialogTitle,
    fileSystem,
    sharing,
  } = {}) {
    const exportField = CSV_REPORT_KEYS[reportType];
    if (!exportField) {
      throw new ValidationError(
        `Unsupported reportType: ${String(reportType)}. Expected one of: ${Object.keys(
          CSV_REPORT_KEYS
        ).join(', ')}`
      );
    }

    const resolvedMembersById = normalizeMembersMap(membersById, members);
    const resolvedMembersList = normalizeMembersList(members, resolvedMembersById);
    const resolvedSummary =
      Array.isArray(summaryByMember)
        ? summaryByMember
        : reportType === 'balances'
          ? calculateGroupBalances({
              members: resolvedMembersList,
              expenses,
              settlements,
            }).summaryByMember
          : [];

    const exportsMap = buildGroupCsvExports({
      group,
      membersById: resolvedMembersById,
      expenses,
      settlements,
      summaryByMember: resolvedSummary,
    });

    const csvContent = exportsMap[exportField];
    const slug = sanitizeFileSlug((group && (group.name || group.id)) || 'group');
    const fileName = `letsplit-${slug}-${reportType}-${formatFileTimestamp(getNowMs())}.csv`;
    const resolvedTitle =
      dialogTitle || `Export ${(group && group.name) || 'Group'} (${reportType})`;

    const writeResult = await writeAndOptionallyShare({
      fileName,
      content: csvContent,
      mimeType: 'text/csv',
      uti: 'public.comma-separated-values-text',
      dialogTitle: resolvedTitle,
      share,
      fileSystem,
      sharing,
    });

    return {
      ...writeResult,
      reportType,
      content: csvContent,
    };
  }

  async function exportGroupJsonBackup({
    group = {},
    members = [],
    membersById,
    expenses = [],
    settlements = [],
    summaryByMember,
    share = true,
    dialogTitle,
    fileSystem,
    sharing,
  } = {}) {
    const nowMs = getNowMs();
    const resolvedMembers = normalizeMembersList(members, membersById);
    const activeExpenses = (expenses || []).filter((e) => e && e.deletedAt == null);
    const activeSettlements = (settlements || []).filter((s) => s && s.deletedAt == null);

    const computedBalances = calculateGroupBalances({
      members: resolvedMembers,
      expenses: activeExpenses,
      settlements: activeSettlements,
    });

    const resolvedSummary =
      Array.isArray(summaryByMember) && summaryByMember.length > 0
        ? summaryByMember
        : computedBalances.summaryByMember;

    const totalExpensesPaise = activeExpenses.reduce(
      (sum, item) => sum + (Number.isSafeInteger(item.amountPaise) ? item.amountPaise : 0),
      0
    );

    const backup = {
      format: 'letsplit-group-backup-v1',
      exportedAt: new Date(nowMs).toISOString(),
      currency: (group && group.currency) || 'INR',
      group: group || {},
      members: resolvedMembers,
      expenses: expenses || [],
      settlements: settlements || [],
      summary: {
        totalExpensesPaise,
        totalExpensesInr: formatPaiseToDecimal(totalExpensesPaise),
        activeExpenseCount: activeExpenses.length,
        activeSettlementCount: activeSettlements.length,
        members: resolvedSummary.map((entry) => ({
          memberId: entry.memberId,
          displayName: entry.displayName,
          type: entry.type || '',
          status: entry.status || '',
          paidPaise: entry.paidPaise ?? 0,
          paidInr: formatPaiseToDecimal(entry.paidPaise ?? 0),
          sharePaise: entry.sharePaise ?? 0,
          shareInr: formatPaiseToDecimal(entry.sharePaise ?? 0),
          sentPaise: entry.sentPaise ?? 0,
          sentInr: formatPaiseToDecimal(entry.sentPaise ?? 0),
          receivedPaise: entry.receivedPaise ?? 0,
          receivedInr: formatPaiseToDecimal(entry.receivedPaise ?? 0),
          netBalancePaise: entry.netBalancePaise ?? 0,
          netBalanceInr: formatPaiseToDecimal(entry.netBalancePaise ?? 0),
        })),
      },
    };

    const jsonContent = JSON.stringify(backup, null, 2);
    const slug = sanitizeFileSlug((group && (group.name || group.id)) || 'group');
    const fileName = `letsplit-${slug}-backup-${formatFileTimestamp(nowMs)}.json`;
    const resolvedTitle =
      dialogTitle || `Backup ${(group && group.name) || 'Group'} (JSON)`;

    const writeResult = await writeAndOptionallyShare({
      fileName,
      content: jsonContent,
      mimeType: 'application/json',
      uti: 'public.json',
      dialogTitle: resolvedTitle,
      share,
      fileSystem,
      sharing,
    });

    return {
      ...writeResult,
      backup,
      content: jsonContent,
    };
  }

  return {
    exportGroupCsv,
    exportGroupJsonBackup,
  };
}

const defaultExportService = createExportService();

module.exports = {
  createExportService,
  triggerBrowserFileDownload,
  exportGroupCsv: defaultExportService.exportGroupCsv,
  exportGroupJsonBackup: defaultExportService.exportGroupJsonBackup,
};
