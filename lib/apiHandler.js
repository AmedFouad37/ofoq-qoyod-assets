import os from 'node:os';
import {
  loadEnvFile,
  saveEnvKey,
  getSettingsAsync,
  saveSettingsAsync,
  maskApiKey,
  isCloudKvConfigured,
  getUsersAsync,
  saveUsersAsync,
  getRevokedPhonesAsync,
  saveRevokedPhonesAsync,
  getAssetProfilesAsync,
  saveAssetProfilesAsync,
  getDepreciationRunsAsync,
  addDepreciationRunAsync,
} from './store.js';
import {
  getApiConfig,
  clearQoyodCache,
  getAccountsBundle,
  getAllJournalEntries,
  getBillsAndStdProducts,
  discoverDepreciableItems,
  suggestDefaultProfile,
  getDepreciationJournalEntries,
  postDepreciationJournalEntry,
  testQoyodConnection,
  round2,
} from './qoyodClient.js';

loadEnvFile();

export const APP_VERSION = '1.6.9';

const ARABIC_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

function normalizeUserNameServer(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function getNetworkUrls(port) {
  if (process.env.VERCEL) return [];
  const urls = [];
  try {
    const interfaces = os.networkInterfaces();
    for (const iface of Object.values(interfaces)) {
      if (!iface) continue;
      for (const addr of iface) {
        if (addr.family === 'IPv4' && !addr.internal) {
          urls.push(`http://${addr.address}:${port}`);
        }
      }
    }
  } catch {}
  return urls;
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return Promise.resolve(req.body);
    }
    try {
      const str = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
      return Promise.resolve(str.trim() ? JSON.parse(str) : {});
    } catch {
      return Promise.reject(Object.assign(new Error('صيغة JSON غير صالحة.'), { status: 400 }));
    }
  }
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(Object.assign(new Error('حجم الطلب كبير جداً.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('صيغة JSON غير صالحة.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function checkAdminPin(req, body) {
  const configuredPin = (process.env.ADMIN_PIN || '').trim();
  if (!configuredPin) return true;
  const supplied = String(req.headers['x-admin-pin'] || body?.adminPin || '').trim();
  return supplied === configuredPin;
}

// ---------- Calendar Month & Depreciation Math ----------
function daysInMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function lastDayOfMonth(year, month1Based) {
  const d = new Date(Date.UTC(year, month1Based, 0));
  return d.toISOString().slice(0, 10);
}

function formatMonthKey(year, month1Based) {
  return `${year}-${String(month1Based).padStart(2, '0')}`;
}

function parseMonthKey(mk) {
  const m = String(mk || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { year, month };
}

function formatMonthLabel(mk) {
  const p = parseMonthKey(mk);
  if (!p) return String(mk || '—');
  return `${ARABIC_MONTHS[p.month - 1]} ${p.year}`;
}

function nextMonthKey(mk) {
  const p = parseMonthKey(mk);
  if (!p) return null;
  if (p.month === 12) return formatMonthKey(p.year + 1, 1);
  return formatMonthKey(p.year, p.month + 1);
}

function compareMonthKey(a, b) {
  return String(a || '').localeCompare(String(b || ''));
}

function monthKeyFromDate(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : '2026-01';
}

function daysActiveInMonth(purchaseDateIso, year, month1Based) {
  const targetMk = formatMonthKey(year, month1Based);
  const purchMk = monthKeyFromDate(purchaseDateIso);
  const totalDays = daysInMonth(year, month1Based);
  if (targetMk < purchMk) return 0;
  if (targetMk > purchMk) return totalDays;
  const dayMatch = String(purchaseDateIso || '').match(/^\d{4}-\d{2}-(\d{2})/);
  const startDay = dayMatch ? Math.max(1, Math.min(totalDays, Number(dayMatch[1]))) : 1;
  return totalDays - startDay + 1;
}

function calcItemMonthAmount(cost, salvageValue, annualRate, purchaseDateIso, year, month1Based, method = 'actual_days') {
  const base = Math.max(0, round2(cost - (salvageValue || 0)));
  if (base <= 0 || !(annualRate > 0)) return 0;
  const totalDays = daysInMonth(year, month1Based);
  const activeDays = daysActiveInMonth(purchaseDateIso, year, month1Based);
  if (activeDays <= 0) return 0;

  if (method === 'equal_12') {
    const fullMonthly = (base * (annualRate / 100)) / 12;
    return activeDays === totalDays ? round2(fullMonthly) : round2(fullMonthly * (activeDays / totalDays));
  }
  // Default: actual days / 365 (matches Qoyod's exact daily straight-line engine!)
  return round2(base * (annualRate / 100) * (activeDays / 365));
}

/**
 * Parses [OFOQ:YYYY-MM:id1,id2,...] tags from Qoyod Journal Entry descriptions.
 * This provides 100% persistent, serverless-safe per-asset tracking directly from Qoyod!
 */
function parseOfoqTagFromDescription(desc) {
  const m = String(desc || '').match(/\[OFOQ:(\d{4}-\d{2}):([^\]]+)\]/);
  if (!m) return null;
  const periodKey = m[1];
  const rawIds = m[2]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const assetKeys = rawIds.map((tok) => {
    if (tok.startsWith('p-') || tok.startsWith('a-')) return tok;
    if (/^A\d+$/i.test(tok)) return `a-${tok.slice(1)}`;
    if (/^\d+$/.test(tok)) return `p-${tok}`;
    return tok;
  });
  return { periodKey, assetKeys };
}

function buildCompactOfoqTag(periodKey, assetKeys) {
  const shortTokens = assetKeys.map((k) => {
    if (k.startsWith('p-')) return k.slice(2);
    if (k.startsWith('a-')) return `A${k.slice(2)}`;
    return k;
  });
  return `[OFOQ:${periodKey}:${shortTokens.join(',')}]`;
}

// ---------- Snapshot Builder (Accounts + Individual Depreciable Assets + Next Due Months) ----------
async function buildFixedAssetsSnapshot(forceRefresh = false, calcMethod = 'actual_days') {
  const [bundle, savedProfiles, runs, allJournalEntries, billsData] = await Promise.all([
    getAccountsBundle(forceRefresh),
    getAssetProfilesAsync(),
    getDepreciationRunsAsync(),
    getAllJournalEntries(forceRefresh),
    getBillsAndStdProducts(forceRefresh),
  ]);

  const byId = new Map(bundle.accounts.map((a) => [a.id, a]));
  const discoveredItems = await discoverDepreciableItems(bundle, allJournalEntries, forceRefresh, billsData);

  // 1) Account-level summary objects (kept for Accounts tab & default inheritance)
  const accountProfiles = new Map();
  const accountRows = bundle.fixedAssets.map((asset) => {
    const def = suggestDefaultProfile(asset, bundle.accumulatedDepreciation, bundle.depreciationExpenses);
    const saved = savedProfiles[String(asset.id)] || null;
    const profile = saved
      ? {
          accountId: asset.id,
          enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : def.enabled,
          annualRate: Number.isFinite(Number(saved.annualRate))
            ? Math.max(0, Math.min(100, Number(saved.annualRate)))
            : def.annualRate,
          salvageValue: Number.isFinite(Number(saved.salvageValue)) ? Math.max(0, Number(saved.salvageValue)) : 0,
          accumulatedAccountId: saved.accumulatedAccountId ? Number(saved.accumulatedAccountId) : def.accumulatedAccountId,
          expenseAccountId: saved.expenseAccountId ? Number(saved.expenseAccountId) : def.expenseAccountId,
          notes: String(saved.notes || '').trim(),
          configured: Boolean(saved.configured),
          updatedAt: saved.updatedAt || null,
          updatedBy: saved.updatedBy || null,
        }
      : def;

    accountProfiles.set(asset.id, profile);
    const accumAcc = profile.accumulatedAccountId ? byId.get(Number(profile.accumulatedAccountId)) || null : null;
    const expAcc = profile.expenseAccountId ? byId.get(Number(profile.expenseAccountId)) || null : null;
    const cost = Math.max(0, round2(asset.balance));
    const depreciableBase = Math.max(0, round2(cost - (profile.salvageValue || 0)));
    const annualEstimate = round2(depreciableBase * ((profile.annualRate || 0) / 100));
    const monthlyEstimate = round2(annualEstimate / 12);

    return {
      ...asset,
      cost,
      profile,
      accumulatedAccount: accumAcc,
      expenseAccount: expAcc,
      depreciableBase,
      annualEstimate,
      monthlyEstimate,
    };
  });

  // 2) Enrich individual depreciable items (28 cars + Dash Cams + any future FixedAsset)
  const enrichedItems = discoveredItems.map((raw) => {
    const parentProf = raw.assetAccountId ? accountProfiles.get(raw.assetAccountId) : null;
    const def = suggestDefaultProfile(
      { id: raw.assetAccountId || 0, code: raw.assetAccountCode || '', name_ar: raw.name_ar, name_en: raw.name_en, balance: raw.cost },
      bundle.accumulatedDepreciation,
      bundle.depreciationExpenses
    );
    const itemSaved = savedProfiles[raw.assetKey] || null;

    const annualRate =
      itemSaved && Number.isFinite(Number(itemSaved.annualRate))
        ? Math.max(0, Math.min(100, Number(itemSaved.annualRate)))
        : parentProf && Number.isFinite(Number(parentProf.annualRate))
        ? parentProf.annualRate
        : def.annualRate;

    const salvageValue =
      itemSaved && Number.isFinite(Number(itemSaved.salvageValue)) ? Math.max(0, Number(itemSaved.salvageValue)) : 0;

    const accumulatedAccountId = itemSaved?.accumulatedAccountId
      ? Number(itemSaved.accumulatedAccountId)
      : parentProf?.accumulatedAccountId || def.accumulatedAccountId;

    const expenseAccountId = itemSaved?.expenseAccountId
      ? Number(itemSaved.expenseAccountId)
      : parentProf?.expenseAccountId || def.expenseAccountId;

    const enabled = itemSaved?.enabled !== undefined ? Boolean(itemSaved.enabled) : true;
    const purchaseDate =
      itemSaved?.purchaseDate && /^\d{4}-\d{2}-\d{2}$/.test(itemSaved.purchaseDate)
        ? itemSaved.purchaseDate
        : raw.purchaseDate;

    const accumAcc = accumulatedAccountId ? byId.get(Number(accumulatedAccountId)) || null : null;
    const expAcc = expenseAccountId ? byId.get(Number(expenseAccountId)) || null : null;

    const depreciableBase = Math.max(0, round2(raw.cost - salvageValue));

    return {
      ...raw,
      purchaseDate,
      depreciableBase,
      profile: {
        assetKey: raw.assetKey,
        accountId: raw.assetAccountId,
        enabled,
        annualRate,
        salvageValue,
        accumulatedAccountId: accumAcc ? accumAcc.id : null,
        expenseAccountId: expAcc ? expAcc.id : null,
        notes: String(itemSaved?.notes || raw.jeDescription || '').trim(),
      },
      accumulatedAccount: accumAcc,
      expenseAccount: expAcc,
    };
  });

  // 3) Reconstruct per-item app-posted depreciation from BOTH live Qoyod [OFOQ:...] JEs AND local/KV runs
  const appPostedMonthsByItem = new Map(); // assetKey -> Map<periodKey, { amount, entryDate, qoyodJournalEntryId }>
  const appPostedCreditByAccumAcc = new Map(); // accumAccId -> total SAR posted via app

  const recordItemPost = (assetKey, periodKey, info) => {
    if (!appPostedMonthsByItem.has(assetKey)) appPostedMonthsByItem.set(assetKey, new Map());
    const m = appPostedMonthsByItem.get(assetKey);
    if (!m.has(periodKey)) {
      m.set(periodKey, info);
    }
  };

  // First read saved runs (both verified Qoyod native DE runs and any prior live runs)
  const seenQoyodJeIds = new Set();
  for (const run of runs || []) {
    const isTrackedLive = (run.status === 'posted' && run.mode === 'live') || run.status === 'verified_qoyod_de';
    if (!isTrackedLive) continue;
    if (run.qoyodJournalEntryId) seenQoyodJeIds.add(Number(run.qoyodJournalEntryId));
    if (Array.isArray(run.balanceChanges) && run.balanceChanges.length) {
      for (const bc of run.balanceChanges) {
        const aid = Number(bc.account_id);
        const delta = Math.max(0, Number(bc.delta || 0));
        if (aid && delta > 0) {
          appPostedCreditByAccumAcc.set(aid, round2((appPostedCreditByAccumAcc.get(aid) || 0) + delta));
        }
      }
    } else {
      for (const c of run.creditAmounts || []) {
        const aid = Number(c.account_id);
        if (aid) appPostedCreditByAccumAcc.set(aid, round2((appPostedCreditByAccumAcc.get(aid) || 0) + Number(c.amount || 0)));
      }
    }
    for (const line of run.lines || []) {
      const key = line.assetKey || (line.assetAccountId ? `a-${line.assetAccountId}` : null);
      if (key && run.periodKey) {
        recordItemPost(key, run.periodKey, {
          amount: round2(line.calculatedAmount),
          entryDate: run.entryDate,
          qoyodJournalEntryId: run.qoyodReference || run.qoyodJournalEntryId || null,
        });
      }
    }
  }

  // Also scan LIVE Qoyod JEs with [OFOQ:YYYY-MM:...] tag (survives Vercel serverless cold starts with zero KV!)
  const itemsByKey = new Map(enrichedItems.map((it) => [it.assetKey, it]));
  for (const je of allJournalEntries || []) {
    const jeId = Number(je.id);
    const parsed = parseOfoqTagFromDescription(je.description);
    if (!parsed) continue;
    if (!seenQoyodJeIds.has(jeId)) {
      for (const c of je.credit_amounts || []) {
        const aid = Number(c.account_id);
        if (aid) appPostedCreditByAccumAcc.set(aid, round2((appPostedCreditByAccumAcc.get(aid) || 0) + Number(c.amount || 0)));
      }
    }
    const pm = parseMonthKey(parsed.periodKey);
    for (const key of parsed.assetKeys) {
      const it = itemsByKey.get(key);
      const amt =
        it && pm
          ? calcItemMonthAmount(it.cost, it.profile.salvageValue, it.profile.annualRate, it.purchaseDate, pm.year, pm.month, calcMethod)
          : round2(Number(je.total_debit || 0) / Math.max(1, parsed.assetKeys.length));
      recordItemPost(key, parsed.periodKey, {
        amount: amt,
        entryDate: je.date,
        qoyodJournalEntryId: jeId,
      });
    }
  }

  // 4) Walk historical pre-app Qoyod accumulated depreciation balance month-by-month per accumulatedAccountId
  const historicalMonthsByItem = new Map(); // assetKey -> Map<periodKey, number>
  const itemsByAccumAcc = new Map();
  for (const it of enrichedItems) {
    const aid = it.accumulatedAccount?.id;
    if (!aid) continue;
    if (!itemsByAccumAcc.has(aid)) itemsByAccumAcc.set(aid, []);
    itemsByAccumAcc.get(aid).push(it);
  }

  const nowDate = new Date();
  const currentMonthKey = formatMonthKey(nowDate.getFullYear(), nowDate.getMonth() + 1);

  for (const [aid, groupItems] of itemsByAccumAcc.entries()) {
    const accumAcc = byId.get(aid);
    const liveBalance = Math.max(0, round2(accumAcc?.balance || 0));
    const appPosted = appPostedCreditByAccumAcc.get(aid) || 0;
    let remainingHistorical = Math.max(0, round2(liveBalance - appPosted));

    if (remainingHistorical <= 0.05) continue;

    // Find earliest purchase month in this accumulated account group
    let cursor = groupItems
      .map((it) => monthKeyFromDate(it.purchaseDate))
      .sort(compareMonthKey)[0];

    let guard = 0;
    while (cursor && remainingHistorical > 0.05 && guard < 120) {
      guard += 1;
      const pm = parseMonthKey(cursor);
      if (!pm) break;

      // Compute expected total for this month across items active in this month
      let monthSum = 0;
      const shares = [];
      for (const it of groupItems) {
        const amt = calcItemMonthAmount(
          it.cost,
          it.profile.salvageValue,
          it.profile.annualRate,
          it.purchaseDate,
          pm.year,
          pm.month,
          calcMethod
        );
        if (amt > 0) {
          monthSum = round2(monthSum + amt);
          shares.push({ assetKey: it.assetKey, amt });
        }
      }

      if (monthSum <= 0) {
        cursor = nextMonthKey(cursor);
        continue;
      }

      // Allow 1% or 2 SAR rounding tolerance so Qoyod's 37,862.86 cleanly matches 37,862.92 (3 full months!)
      const tolerance = Math.max(2.0, round2(monthSum * 0.01));
      if (remainingHistorical + tolerance >= monthSum) {
        for (const sh of shares) {
          if (!historicalMonthsByItem.has(sh.assetKey)) historicalMonthsByItem.set(sh.assetKey, new Map());
          historicalMonthsByItem.get(sh.assetKey).set(cursor, sh.amt);
        }
        remainingHistorical = Math.max(0, round2(remainingHistorical - monthSum));
        cursor = nextMonthKey(cursor);
      } else {
        // Partial-month reconciliation: detect individual cars already depreciated in Qoyod for `cursor` (e.g. +285.88 or +527.10)!
        // Exclude items already tracked in `appPostedMonthsByItem` for this month so we never double-count.
        const unpostedShares = shares.filter((sh) => !appPostedMonthsByItem.get(sh.assetKey)?.has(cursor));
        if (remainingHistorical >= 10 && unpostedShares.length > 0) {
          // Group unposted items by rounded amount (e.g. 285.88 for Changan, 527.10 for Hyundai) to find exact counts (c, h)
          const amountBuckets = [];
          for (const sh of unpostedShares) {
            let bucket = amountBuckets.find((b) => Math.abs(b.amt - sh.amt) <= 0.15);
            if (!bucket) {
              bucket = { amt: sh.amt, items: [] };
              amountBuckets.push(bucket);
            }
            bucket.items.push(sh);
          }

          let matchedList = [];
          if (amountBuckets.length === 1) {
            const b = amountBuckets[0];
            const cnt = Math.min(b.items.length, Math.round(remainingHistorical / b.amt));
            if (cnt > 0 && Math.abs(remainingHistorical - cnt * b.amt) <= Math.max(1.5, cnt * 0.25)) {
              matchedList = b.items.slice(0, cnt);
            }
          } else if (amountBuckets.length === 2) {
            // Exact 2-tier solve (Changan 285.88 + Hyundai 527.10) minimizing residual error!
            const [b0, b1] = amountBuckets;
            let bestErr = Infinity;
            let bestPair = null;
            for (let c0 = 0; c0 <= b0.items.length; c0 += 1) {
              for (let c1 = 0; c1 <= b1.items.length; c1 += 1) {
                if (c0 === 0 && c1 === 0) continue;
                const sum = c0 * b0.amt + c1 * b1.amt;
                const err = Math.abs(remainingHistorical - sum);
                if (err < bestErr) {
                  bestErr = err;
                  bestPair = [c0, c1];
                }
              }
            }
            const maxTol = bestPair ? Math.max(1.5, (bestPair[0] + bestPair[1]) * 0.35) : 1.5;
            if (bestPair && bestErr <= maxTol) {
              matchedList = [...b0.items.slice(0, bestPair[0]), ...b1.items.slice(0, bestPair[1])];
            }
          } else {
            // General greedy fallback for 3+ distinct unit amounts
            let rem = remainingHistorical;
            for (const sh of unpostedShares) {
              if (rem + 0.5 >= sh.amt) {
                matchedList.push(sh);
                rem = round2(rem - sh.amt);
              }
            }
          }

          for (const sh of matchedList) {
            if (!historicalMonthsByItem.has(sh.assetKey)) historicalMonthsByItem.set(sh.assetKey, new Map());
            historicalMonthsByItem.get(sh.assetKey).set(cursor, sh.amt);
          }
        }
        break;
      }
    }
  }

  // 5) Finalize each depreciable item with exact next-due-month & next-due-amount!
  const depreciableItems = enrichedItems.map((it) => {
    const histMap = historicalMonthsByItem.get(it.assetKey) || new Map();
    const appMap = appPostedMonthsByItem.get(it.assetKey) || new Map();

    const allMonthsMap = new Map();
    for (const [mk, amt] of histMap.entries()) {
      allMonthsMap.set(mk, { monthKey: mk, amount: amt, source: 'qoyod_prior' });
    }
    for (const [mk, info] of appMap.entries()) {
      allMonthsMap.set(mk, {
        monthKey: mk,
        amount: info.amount,
        source: 'app_posted',
        entryDate: info.entryDate,
        qoyodJournalEntryId: info.qoyodJournalEntryId,
      });
    }

    const depreciatedMonths = Array.from(allMonthsMap.keys()).sort(compareMonthKey);
    const accumulatedDepreciation = Math.min(
      it.depreciableBase,
      round2(Array.from(allMonthsMap.values()).reduce((s, v) => s + Number(v.amount || 0), 0))
    );
    const netBookValue = Math.max(0, round2(it.cost - accumulatedDepreciation));
    const remainingDepreciable = Math.max(0, round2(it.depreciableBase - accumulatedDepreciation));
    const depreciatedPercent = it.cost > 0 ? Math.min(100, round2((accumulatedDepreciation / it.cost) * 100)) : 0;
    const isFullyDepreciated = remainingDepreciable <= 0.009;

    const lastDepreciatedMonthKey = depreciatedMonths.length ? depreciatedMonths[depreciatedMonths.length - 1] : null;
    const lastDepreciatedMonthLabel = lastDepreciatedMonthKey ? formatMonthLabel(lastDepreciatedMonthKey) : 'لم يُهلَك بعد';

    // Find the exact NEXT due month after depreciated months starting from purchase month
    let nextDueMonthKey = null;
    let nextDueAmount = 0;
    let nextDueEntryDate = null;
    let nextDueDays = 0;
    let overdueMonths = [];

    if (!isFullyDepreciated && it.profile.annualRate > 0) {
      let cur = monthKeyFromDate(it.purchaseDate);
      let g = 0;
      while (cur && allMonthsMap.has(cur) && g < 240) {
        cur = nextMonthKey(cur);
        g += 1;
      }
      nextDueMonthKey = cur;
      const pm = parseMonthKey(cur);
      if (pm) {
        const rawAmt = calcItemMonthAmount(
          it.cost,
          it.profile.salvageValue,
          it.profile.annualRate,
          it.purchaseDate,
          pm.year,
          pm.month,
          calcMethod
        );
        nextDueAmount = round2(Math.min(remainingDepreciable, rawAmt));
        nextDueEntryDate = lastDayOfMonth(pm.year, pm.month);
        nextDueDays = daysActiveInMonth(it.purchaseDate, pm.year, pm.month);

        // List pending months from nextDueMonthKey up to currentMonthKey
        let mCur = cur;
        let og = 0;
        while (mCur && compareMonthKey(mCur, currentMonthKey) <= 0 && og < 36) {
          if (!allMonthsMap.has(mCur)) {
            overdueMonths.push({ monthKey: mCur, label: formatMonthLabel(mCur) });
          }
          mCur = nextMonthKey(mCur);
          og += 1;
        }
      }
    }

    const monthlyEstimate30 = calcItemMonthAmount(
      it.cost,
      it.profile.salvageValue,
      it.profile.annualRate,
      '2000-01-01',
      2026,
      9,
      calcMethod
    );

    return {
      ...it,
      depreciatedMonths,
      depreciatedMonthsCount: depreciatedMonths.length,
      lastDepreciatedMonthKey,
      lastDepreciatedMonthLabel,
      accumulatedDepreciation,
      netBookValue,
      remainingDepreciable,
      depreciatedPercent,
      isFullyDepreciated,
      nextDueMonthKey,
      nextDueMonthLabel: nextDueMonthKey ? formatMonthLabel(nextDueMonthKey) : 'مُهلَك بالكامل',
      nextDueEntryDate,
      nextDueDays,
      nextDueAmount,
      monthlyEstimate: monthlyEstimate30,
      overdueMonths,
    };
  });

  // Compute global next-due-month summary (earliest due month across active depreciable items!)
  const dueItemsWithMonth = depreciableItems.filter((it) => !it.isFullyDepreciated && it.nextDueMonthKey && it.profile.enabled);
  const earliestNextDueMonthKey = dueItemsWithMonth.length
    ? dueItemsWithMonth.map((it) => it.nextDueMonthKey).sort(compareMonthKey)[0]
    : currentMonthKey;

  const itemsDueInNextMonth = dueItemsWithMonth.filter((it) => it.nextDueMonthKey === earliestNextDueMonthKey);
  const totalNextDueMonthAmount = round2(itemsDueInNextMonth.reduce((s, it) => s + it.nextDueAmount, 0));

  // Build available target months list (from earliest due month up to current month + 1)
  const pendingMonthSet = new Set();
  for (const it of dueItemsWithMonth) {
    if (it.nextDueMonthKey) pendingMonthSet.add(it.nextDueMonthKey);
    for (const om of it.overdueMonths || []) pendingMonthSet.add(om.monthKey);
  }
  pendingMonthSet.add(currentMonthKey);
  const availableMonths = Array.from(pendingMonthSet)
    .sort(compareMonthKey)
    .map((mk) => {
      const pm = parseMonthKey(mk);
      const dueCount = depreciableItems.filter(
        (it) =>
          !it.isFullyDepreciated &&
          it.profile.enabled &&
          !it.depreciatedMonths.includes(mk) &&
          pm &&
          daysActiveInMonth(it.purchaseDate, pm.year, pm.month) > 0
      ).length;
      const dueTotal = round2(
        depreciableItems
          .filter(
            (it) =>
              !it.isFullyDepreciated &&
              it.profile.enabled &&
              !it.depreciatedMonths.includes(mk) &&
              pm &&
              daysActiveInMonth(it.purchaseDate, pm.year, pm.month) > 0
          )
          .reduce(
            (s, it) =>
              s +
              Math.min(
                it.remainingDepreciable,
                calcItemMonthAmount(it.cost, it.profile.salvageValue, it.profile.annualRate, it.purchaseDate, pm.year, pm.month, calcMethod)
              ),
            0
          )
      );
      return {
        monthKey: mk,
        label: formatMonthLabel(mk),
        entryDate: pm ? lastDayOfMonth(pm.year, pm.month) : '',
        dueCount,
        dueTotal,
      };
    });

  // Also finalize account-level rows with allocated accumulated & NBV
  const totalCost = round2(bundle.fixedAssets.reduce((s, a) => s + Math.max(0, a.balance), 0));
  const totalAccumulated = round2(bundle.accumulatedDepreciation.reduce((s, a) => s + Math.max(0, a.balance), 0));
  const totalExpenseBalance = round2(bundle.depreciationExpenses.reduce((s, a) => s + Math.max(0, a.balance), 0));
  const totalNetBookValue = Math.max(0, round2(totalCost - totalAccumulated));
  const averageDepreciationPercent = totalCost > 0 ? Math.min(100, round2((totalAccumulated / totalCost) * 100)) : 0;

  const qoyodEntries = await getDepreciationJournalEntries(
    bundle.accumulatedDepreciation.map((a) => a.id),
    bundle.depreciationExpenses.map((a) => a.id),
    forceRefresh,
    allJournalEntries
  );

  return {
    mode: bundle.mode,
    syncedAt: bundle.syncedAt,
    calcMethod,
    persistentCloud: isCloudKvConfigured(),
    summary: {
      totalCost,
      totalAccumulated,
      totalNetBookValue,
      totalExpenseBalance,
      averageDepreciationPercent,
      activeAssetsCount: depreciableItems.length,
      totalAssetAccountsCount: accountRows.length,
      nextDueMonthKey: earliestNextDueMonthKey,
      nextDueMonthLabel: formatMonthLabel(earliestNextDueMonthKey),
      nextDueEntryDate: parseMonthKey(earliestNextDueMonthKey)
        ? lastDayOfMonth(parseMonthKey(earliestNextDueMonthKey).year, parseMonthKey(earliestNextDueMonthKey).month)
        : '',
      nextDueItemsCount: itemsDueInNextMonth.length,
      nextDueTotalAmount: totalNextDueMonthAmount,
    },
    availableMonths,
    depreciableItems,
    assets: accountRows,
    accumulatedAccounts: bundle.accumulatedDepreciation,
    expenseAccounts: bundle.depreciationExpenses,
    allAccounts: bundle.accounts,
    recentRuns: runs,
    qoyodDepreciationEntries: qoyodEntries,
  };
}

// ---------- Strict Auto-Calculation Plan (Supports BOTH 'batch' & 'single' car-by-car!) ----------
function computeDepreciationPlan(snapshot, body, companyName) {
  const runMode = body.mode === 'single' ? 'single' : 'batch';
  const calcMethod = body.calcMethod === 'equal_12' ? 'equal_12' : 'actual_days';

  let targetItems = [];
  let targetMonthKey = String(body.targetMonth || '').trim();

  if (runMode === 'single') {
    const key = String(body.assetKey || '').trim();
    const item = snapshot.depreciableItems.find((it) => it.assetKey === key);
    if (!item) {
      return {
        runMode,
        calcMethod,
        error: 'الأصل / السيارة المطلوبة غير موجودة.',
        lines: [],
        skipped: [],
        debitAmounts: [],
        creditAmounts: [],
        totalAmount: 0,
      };
    }
    targetItems = [item];
    if (!parseMonthKey(targetMonthKey)) {
      targetMonthKey = item.nextDueMonthKey || snapshot.summary.nextDueMonthKey;
    }
  } else {
    if (!parseMonthKey(targetMonthKey)) {
      targetMonthKey = snapshot.summary.nextDueMonthKey;
    }
    const selectedSet = Array.isArray(body.selectedAssetKeys)
      ? new Set(body.selectedAssetKeys.map((k) => String(k)))
      : null;

    targetItems = snapshot.depreciableItems.filter((it) => {
      if (selectedSet) return selectedSet.has(it.assetKey);
      return it.profile.enabled && !it.isFullyDepreciated;
    });
  }

  const pm = parseMonthKey(targetMonthKey) || { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };
  const periodKey = formatMonthKey(pm.year, pm.month);
  const periodLabel = `شهر ${formatMonthLabel(periodKey)}`;
  const monthStartIso = `${pm.year}-${String(pm.month).padStart(2, '0')}-01`;
  const monthEndIso = lastDayOfMonth(pm.year, pm.month);
  const entryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.entryDate || '').trim())
    ? String(body.entryDate).trim()
    : monthEndIso;

  const lines = [];
  const skipped = [];
  const alreadyPostedItems = [];

  for (const it of targetItems) {
    const activeDays = daysActiveInMonth(it.purchaseDate, pm.year, pm.month);
    if (activeDays <= 0) {
      skipped.push({
        assetKey: it.assetKey,
        name: it.name_ar,
        reason: `تم شراء الأصل بتاريخ ${it.purchaseDate} (بعد ${periodLabel}).`,
      });
      continue;
    }
    if (it.depreciatedMonths.includes(periodKey) && body.allowDuplicate !== true) {
      alreadyPostedItems.push({ assetKey: it.assetKey, name: it.name_ar });
      skipped.push({
        assetKey: it.assetKey,
        name: it.name_ar,
        reason: `تم ترحيل إهلاك ${periodLabel} لهذا الأصل مسبقاً.`,
      });
      continue;
    }
    if (!(it.profile.annualRate > 0)) {
      skipped.push({ assetKey: it.assetKey, name: it.name_ar, reason: 'نسبة الإهلاك السنوية 0%.' });
      continue;
    }
    if (!it.expenseAccount?.id || !it.accumulatedAccount?.id) {
      skipped.push({ assetKey: it.assetKey, name: it.name_ar, reason: 'غير مربوط بحساب المصروف أو مجمع الإهلاك.' });
      continue;
    }
    if (it.isFullyDepreciated || it.remainingDepreciable <= 0.009) {
      skipped.push({ assetKey: it.assetKey, name: it.name_ar, reason: 'الأصل مُهلَك بالكامل.' });
      continue;
    }

    const rawAmt = calcItemMonthAmount(
      it.cost,
      it.profile.salvageValue,
      it.profile.annualRate,
      it.purchaseDate,
      pm.year,
      pm.month,
      calcMethod
    );
    const amount = round2(Math.min(it.remainingDepreciable, rawAmt));
    if (amount <= 0) continue;

    lines.push({
      assetKey: it.assetKey,
      shortId: it.shortId,
      productId: it.productId,
      assetAccountId: it.assetAccountId,
      assetCode: it.assetAccountCode || it.sku,
      assetName: it.name_ar,
      assetNameEn: it.name_en,
      sku: it.sku,
      purchaseDate: it.purchaseDate,
      assetCost: it.cost,
      annualRate: it.profile.annualRate,
      activeDays,
      currentAccumulated: it.accumulatedDepreciation,
      currentNbv: it.netBookValue,
      calculatedAmount: amount,
      capped: amount < rawAmt,
      newAccumulated: round2(it.accumulatedDepreciation + amount),
      newNbv: Math.max(0, round2(it.netBookValue - amount)),
      expenseAccountId: it.expenseAccount.id,
      expenseAccountCode: it.expenseAccount.code,
      expenseAccountName: it.expenseAccount.name_ar,
      accumulatedAccountId: it.accumulatedAccount.id,
      accumulatedAccountCode: it.accumulatedAccount.code,
      accumulatedAccountName: it.accumulatedAccount.name_ar,
    });
  }

  // Balanced double-entry aggregation by account_id
  const debitMap = new Map();
  const creditMap = new Map();
  for (const l of lines) {
    const dPrev = debitMap.get(l.expenseAccountId) || {
      account_id: l.expenseAccountId,
      code: l.expenseAccountCode,
      name: l.expenseAccountName,
      amount: 0,
    };
    dPrev.amount = round2(dPrev.amount + l.calculatedAmount);
    debitMap.set(l.expenseAccountId, dPrev);

    const cPrev = creditMap.get(l.accumulatedAccountId) || {
      account_id: l.accumulatedAccountId,
      code: l.accumulatedAccountCode,
      name: l.accumulatedAccountName,
      amount: 0,
    };
    cPrev.amount = round2(cPrev.amount + l.calculatedAmount);
    creditMap.set(l.accumulatedAccountId, cPrev);
  }

  const debitAmounts = Array.from(debitMap.values());
  const creditAmounts = Array.from(creditMap.values());
  const totalAmount = round2(lines.reduce((s, l) => s + l.calculatedAmount, 0));

  const tag = lines.length ? buildCompactOfoqTag(periodKey, lines.map((l) => l.assetKey)) : '';
  let baseDesc = String(body.description || '').trim();
  if (!baseDesc) {
    if (runMode === 'single' && lines.length === 1) {
      const l = lines[0];
      baseDesc = `قيد إهلاك أصل ثابت — ${l.assetName}${l.sku ? ` (${l.sku})` : ''} — ${periodLabel}`;
    } else {
      baseDesc = `قيد إهلاك الأصول الثابتة (دفعة واحدة — ${lines.length} أصل) — ${periodLabel} — ${companyName}`;
    }
  }
  const description = tag && !baseDesc.includes('[OFOQ:') ? `${baseDesc} ${tag}` : baseDesc;

  // Build exact Qoyod Native Depreciation screen ("الأصول الثابتة / الإهلاك / إهلاك جديد") form values!
  const firstLine = lines[0] || null;
  const uniqueCategories = Array.from(new Set(lines.map((l) => l.assetAccountName || 'سيارات').filter(Boolean)));
  const qoyodStartDate =
    runMode === 'single' && firstLine && firstLine.purchaseDate && firstLine.purchaseDate > monthStartIso
      ? firstLine.purchaseDate
      : monthStartIso;
  const qoyodEndDate = entryDate || monthEndIso;

  const qoyodFormGuide = {
    classification: uniqueCategories.length === 1 ? uniqueCategories[0] : uniqueCategories.join(' / ') || 'سيارات',
    assetName: runMode === 'single' && firstLine ? firstLine.assetName : 'جميع الأصول',
    periodTypeLabel: qoyodStartDate !== monthStartIso ? 'يومي' : 'شهري',
    year: String(pm.year),
    monthName: ARABIC_MONTHS[pm.month - 1] || '',
    monthNumber: pm.month,
    fromDate: qoyodStartDate,
    toDate: qoyodEndDate,
    expectedAmount: totalAmount,
    accumulatedAccountIds: creditAmounts.map((c) => c.account_id),
    currentAccumulatedBalances: creditAmounts.map((c) => {
      const acc = (snapshot.accumulatedAccounts || []).find((a) => a.id === c.account_id);
      return { account_id: c.account_id, code: c.code, name: c.name, balance: round2(acc?.balance || 0) };
    }),
  };

  return {
    runMode,
    calcMethod,
    period: {
      periodType: 'monthly',
      periodKey,
      periodLabel,
      year: pm.year,
      month: pm.month,
      daysInMonth: daysInMonth(pm.year, pm.month),
      fromDate: qoyodStartDate,
      toDate: qoyodEndDate,
      entryDate: qoyodEndDate,
    },
    qoyodFormGuide,
    description,
    lines,
    skipped,
    alreadyPostedItems,
    debitAmounts,
    creditAmounts,
    totalAmount,
  };
}

export async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const port = Number(process.env.PORT || 3001);

  if (req.method === 'GET' && pathname === '/api/health') {
    const { isLive } = getApiConfig();
    return sendJson(res, 200, {
      ok: true,
      app: 'ofoq-qoyod-assets',
      version: APP_VERSION,
      mode: isLive ? 'live' : 'demo',
    });
  }

  if (req.method === 'GET' && pathname === '/api/bootstrap') {
    const { apiKey, apiBase, isLive } = getApiConfig();
    const settings = await getSettingsAsync();
    return sendJson(res, 200, {
      version: APP_VERSION,
      mode: isLive ? 'live' : 'demo',
      apiBase,
      maskedApiKey: maskApiKey(apiKey),
      hasAdminPin: Boolean((process.env.ADMIN_PIN || '').trim()),
      persistentCloud: isCloudKvConfigured(),
      settings,
      networkUrls: getNetworkUrls(port),
      serverTime: new Date().toISOString(),
    });
  }

  if (req.method === 'GET' && pathname === '/api/fixed-assets') {
    const forceRefresh = searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true';
    const calcMethod = searchParams.get('calcMethod') === 'equal_12' ? 'equal_12' : 'actual_days';
    try {
      const snapshot = await buildFixedAssetsSnapshot(forceRefresh, calcMethod);
      return sendJson(res, 200, snapshot);
    } catch (err) {
      return sendJson(res, err.status || 502, {
        error: err.message || 'تعذر سحب الأصول الثابتة من قيود.',
        qoyodResponse: err.qoyodResponse || null,
      });
    }
  }

  if (req.method === 'PUT' && pathname === '/api/fixed-assets/profiles') {
    const body = await readJsonBody(req);
    const current = await getAssetProfilesAsync();
    const updatedBy = String(body.updatedBy || '').trim();
    const now = new Date().toISOString();

    const incoming = body.profile ? [body.profile] : Array.isArray(body.profiles) ? body.profiles : [];
    if (!incoming.length) {
      return sendJson(res, 400, { error: 'يرجى إرسال بيانات الأصل للتحديث.' });
    }

    for (const p of incoming) {
      const key = p.assetKey ? String(p.assetKey) : p.accountId ? String(Number(p.accountId)) : null;
      if (!key) continue;
      const annualRate = Number(p.annualRate);
      if (Number.isNaN(annualRate) || annualRate < 0 || annualRate > 100) {
        return sendJson(res, 400, { error: 'نسبة الإهلاك السنوية يجب أن تكون بين 0% و 100%.' });
      }
      const salvageValue = Math.max(0, Number(p.salvageValue) || 0);
      current[key] = {
        ...(current[key] || {}),
        assetKey: p.assetKey || undefined,
        accountId: p.accountId ? Number(p.accountId) : undefined,
        enabled: p.enabled !== false,
        annualRate: round2(annualRate),
        salvageValue: round2(salvageValue),
        accumulatedAccountId: p.accumulatedAccountId ? Number(p.accumulatedAccountId) : null,
        expenseAccountId: p.expenseAccountId ? Number(p.expenseAccountId) : null,
        purchaseDate:
          p.purchaseDate && /^\d{4}-\d{2}-\d{2}$/.test(String(p.purchaseDate).trim())
            ? String(p.purchaseDate).trim()
            : current[key]?.purchaseDate,
        notes: String(p.notes || '').trim(),
        configured: true,
        updatedAt: now,
        updatedBy: updatedBy || current[key]?.updatedBy || null,
      };
    }

    await saveAssetProfilesAsync(current);
    const snapshot = await buildFixedAssetsSnapshot(false, body.calcMethod === 'equal_12' ? 'equal_12' : 'actual_days');
    return sendJson(res, 200, { ok: true, snapshot });
  }

  if (req.method === 'POST' && pathname === '/api/depreciation/preview') {
    const body = await readJsonBody(req);
    const calcMethod = body.calcMethod === 'equal_12' ? 'equal_12' : 'actual_days';
    try {
      const [snapshot, settings] = await Promise.all([
        buildFixedAssetsSnapshot(Boolean(body.refresh), calcMethod),
        getSettingsAsync(),
      ]);
      const plan = computeDepreciationPlan(snapshot, body, settings.companyName);
      return sendJson(res, 200, { ok: true, mode: snapshot.mode, plan });
    } catch (err) {
      return sendJson(res, err.status || 502, {
        error: err.message || 'تعذر احتساب معاينة الإهلاك.',
      });
    }
  }

  // Manual Journal Entry posting is strictly disabled because the user requires Qoyod's native Fixed Assets Depreciation (DE) screen only
  if (req.method === 'POST' && pathname === '/api/depreciation/run') {
    return sendJson(res, 403, {
      ok: false,
      error:
        'الترحيل كقيد يومية يدوي موقوف لحماية تطابق سجل الأصول الثابتة في قيود (DE). واجهة Qoyod API v2.0 لا توفر Endpoint لشاشة إهلاك الأصول الثابتة.',
    });
  }

  // Verify & Record Official Qoyod Native Depreciation (DE) by comparing live Qoyod Accumulated Depreciation balances before vs after!
  if (req.method === 'POST' && pathname === '/api/depreciation/verify-qoyod') {
    const body = await readJsonBody(req);
    const calcMethod = body.calcMethod === 'equal_12' ? 'equal_12' : 'actual_days';
    try {
      clearQoyodCache();
      const [snapshot, settings] = await Promise.all([
        buildFixedAssetsSnapshot(true, calcMethod),
        getSettingsAsync(),
      ]);

      const beforeBalances = Array.isArray(body.beforeBalances) ? body.beforeBalances : [];
      let totalDelta = 0;
      const balanceChanges = [];
      for (const prev of beforeBalances) {
        const acc = (snapshot.accumulatedAccounts || []).find((a) => a.id === Number(prev.account_id));
        const afterBal = round2(acc?.balance || 0);
        const beforeBal = round2(prev.balance || 0);
        const delta = round2(afterBal - beforeBal);
        totalDelta = round2(totalDelta + delta);
        balanceChanges.push({
          account_id: Number(prev.account_id),
          code: acc?.code || prev.code || '',
          name: acc?.name_ar || prev.name || '',
          beforeBalance: beforeBal,
          afterBalance: afterBal,
          delta,
        });
      }

      const expectedAmount = round2(body.expectedAmount || 0);
      const qoyodRef = String(body.qoyodReference || '').trim();
      const forceRecord = Boolean(body.forceRecord);

      if (totalDelta <= 0.05 && !forceRecord) {
        return sendJson(res, 200, {
          ok: true,
          detected: false,
          totalDelta,
          expectedAmount,
          balanceChanges,
          message:
            'لم يُرصد تغيير جديد في رصيد مجمع الإهلاك في قيود بعد. تأكد من الضغط على زر «حفظ» داخل شاشة «إهلاك جديد» في قيود ثم أعد المحاولة.',
          snapshot,
        });
      }

      // Record the verified official Qoyod DE run in app audit history!
      const savedRun = await addDepreciationRunAsync({
        mode: 'qoyod_native',
        runMode: body.mode === 'single' ? 'single' : 'batch',
        calcMethod,
        status: 'verified_qoyod_de',
        periodType: 'monthly',
        periodKey: String(body.periodKey || snapshot.summary.nextDueMonthKey || ''),
        periodLabel: String(body.periodLabel || ''),
        fromDate: String(body.fromDate || ''),
        toDate: String(body.toDate || ''),
        entryDate: String(body.toDate || body.entryDate || ''),
        description: `إهلاك رسمي عبر شاشة قيود (${qoyodRef || 'DE'}) — ${body.periodLabel || ''}`,
        qoyodReference: qoyodRef || null,
        totalAmount: totalDelta > 0 ? totalDelta : expectedAmount,
        expectedAmount,
        lines: Array.isArray(body.lines) ? body.lines : [],
        debitAmounts: Array.isArray(body.debitAmounts) ? body.debitAmounts : [],
        creditAmounts: Array.isArray(body.creditAmounts) ? body.creditAmounts : [],
        balanceChanges,
        createdBy: String(body.createdBy || 'مستخدم').trim(),
        createdByPhone: String(body.createdByPhone || '').trim(),
      });

      const refreshedSnapshot = await buildFixedAssetsSnapshot(false, calcMethod);

      return sendJson(res, 201, {
        ok: true,
        detected: totalDelta > 0.05,
        totalDelta,
        expectedAmount,
        balanceChanges,
        run: savedRun,
        message:
          totalDelta > 0.05
            ? `تم التحقق من حفظ الإهلاك الرسمي في قيود بنجاح! ارتفع مجمع الإهلاك بمبلغ ${totalDelta.toFixed(2)} ${settings.currency || 'ر.س'} وتم تحديث الشهر المستحق التالي تلقائياً.`
            : 'تم تسجيل توثيق العملية وتحديث الأرصدة من قيود.',
        snapshot: refreshedSnapshot,
      });
    } catch (err) {
      return sendJson(res, err.status || 502, {
        ok: false,
        error: err.message || 'تعذر مزامنة الأرصدة من قيود.',
      });
    }
  }

  if (req.method === 'GET' && pathname === '/api/depreciation/runs') {
    const runs = await getDepreciationRunsAsync();
    return sendJson(res, 200, { runs, total: runs.length });
  }

  // --- Users & RBAC Endpoints ---
  if (req.method === 'GET' && pathname === '/api/users') {
    const users = await getUsersAsync();
    return sendJson(res, 200, { users });
  }

  if (req.method === 'PUT' && pathname === '/api/users') {
    const body = await readJsonBody(req);
    const list = Array.isArray(body.users) ? body.users : [];
    const prevUsers = await getUsersAsync();
    const prevPhones = new Set(prevUsers.map((u) => String(u.phone || '').replace(/\D/g, '')).filter(Boolean));
    const nextPhones = new Set(list.map((u) => String(u.phone || '').replace(/\D/g, '')).filter(Boolean));
    const revoked = new Set(await getRevokedPhonesAsync());

    for (const oldP of prevPhones) {
      if (!nextPhones.has(oldP)) revoked.add(oldP);
    }
    if (body.revokedPhone) {
      const rp = String(body.revokedPhone).replace(/\D/g, '');
      if (rp) revoked.add(rp);
    }
    for (const u of list) {
      const p = String(u.phone || '').replace(/\D/g, '');
      if (p && u.active !== false) revoked.delete(p);
    }

    await saveUsersAsync(list);
    await saveRevokedPhonesAsync(Array.from(revoked));
    return sendJson(res, 200, { ok: true, users: list, revokedCount: revoked.size });
  }

  if (req.method === 'GET' && pathname === '/api/users/check') {
    const phone = String(searchParams.get('phone') || '').replace(/\D/g, '');
    const inputName = String(searchParams.get('name') || '').trim();
    const SUPER_ADMIN_PHONE = '01128668075';

    if (phone === SUPER_ADMIN_PHONE) {
      return sendJson(res, 200, { found: true, active: true, deleted: false, nameMatches: true });
    }

    const envDisabled = String(process.env.DISABLED_PHONES || '')
      .split(/[,\s]+/)
      .map((p) => p.replace(/\D/g, ''))
      .filter(Boolean);
    if (phone && envDisabled.includes(phone)) {
      return sendJson(res, 200, {
        found: true,
        active: false,
        deleted: false,
        reason: 'تم إيقاف حسابك من قِبل الأدمن. لا يمكن استخدام التطبيق حالياً.',
      });
    }

    const [users, revokedPhones] = await Promise.all([getUsersAsync(), getRevokedPhonesAsync()]);
    const found = users.find((u) => String(u.phone || '').replace(/\D/g, '') === phone);

    if (phone && revokedPhones.includes(phone) && !found) {
      return sendJson(res, 200, {
        found: true,
        active: false,
        deleted: true,
        reason: 'تم حذف حسابك من قِبل الأدمن. لا يمكن استخدام التطبيق.',
      });
    }

    if (!found) {
      if (users.length > 0 && phone) {
        return sendJson(res, 200, {
          found: true,
          active: false,
          deleted: true,
          reason: 'تم حذف هذا الحساب أو لم يعد مصرحاً له باستخدام التطبيق. تواصل مع الأدمن.',
        });
      }
      return sendJson(res, 200, { found: false, active: true, deleted: false, nameMatches: true });
    }

    if (found.active === false) {
      return sendJson(res, 200, {
        found: true,
        active: false,
        deleted: false,
        reason: 'تم إيقاف حسابك من قِبل الأدمن. لا يمكن استخدام التطبيق حالياً.',
      });
    }

    const nameMatches = !inputName || normalizeUserNameServer(found.name) === normalizeUserNameServer(inputName);
    return sendJson(res, 200, {
      found: true,
      active: true,
      deleted: false,
      nameMatches,
      mask: found.mask,
      name: found.name,
      permissions: found.permissions,
    });
  }

  // --- Settings Endpoints ---
  if (req.method === 'POST' && pathname === '/api/settings/test') {
    const body = await readJsonBody(req);
    if (!checkAdminPin(req, body)) {
      return sendJson(res, 403, { error: 'رمز المسؤول غير صحيح.' });
    }
    try {
      const overrideKey = body.apiKey !== undefined && String(body.apiKey).trim() ? String(body.apiKey).trim() : null;
      const result = await testQoyodConnection(overrideKey);
      if (result.ok && overrideKey) {
        saveEnvKey('QOYOD_API_KEY', overrideKey);
        if (typeof body.apiBase === 'string' && body.apiBase.trim()) {
          saveEnvKey('QOYOD_API_BASE', body.apiBase.trim().replace(/\/+$/, ''));
        }
        clearQoyodCache();
        result.autoSaved = true;
      }
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.status || 400, {
        ok: false,
        error: err.message || 'فشل الاتصال بخادم قيود.',
        qoyodResponse: err.qoyodResponse || null,
      });
    }
  }

  if (req.method === 'POST' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    if (!checkAdminPin(req, body)) {
      return sendJson(res, 403, { error: 'رمز المسؤول غير صحيح.' });
    }

    if (typeof body.apiKey === 'string') {
      if (body.clearApiKey === true) {
        saveEnvKey('QOYOD_API_KEY', '');
        clearQoyodCache();
      } else if (body.apiKey.trim()) {
        saveEnvKey('QOYOD_API_KEY', body.apiKey.trim());
        clearQoyodCache();
      }
    }
    if (typeof body.apiBase === 'string' && body.apiBase.trim()) {
      saveEnvKey('QOYOD_API_BASE', body.apiBase.trim().replace(/\/+$/, ''));
      clearQoyodCache();
    }

    const updatedSettings = await saveSettingsAsync(body);
    const { apiKey, apiBase, isLive } = getApiConfig();
    return sendJson(res, 200, {
      ok: true,
      mode: isLive ? 'live' : 'demo',
      apiBase,
      maskedApiKey: maskApiKey(apiKey),
      settings: updatedSettings,
    });
  }

  return sendJson(res, 404, { error: 'المسار المطلوب غير موجود.' });
}
