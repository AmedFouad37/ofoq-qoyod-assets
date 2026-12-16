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
  suggestDefaultProfile,
  getDepreciationJournalEntries,
  postDepreciationJournalEntry,
  testQoyodConnection,
  round2,
} from './qoyodClient.js';

loadEnvFile();

export const APP_VERSION = '1.0.0';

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

function lastDayOfMonth(year, month1Based) {
  const d = new Date(Date.UTC(year, month1Based, 0));
  return d.toISOString().slice(0, 10);
}

function resolvePeriodMeta(body) {
  const periodType = ['monthly', 'quarterly', 'semiannual', 'annual', 'days'].includes(body.periodType)
    ? body.periodType
    : 'monthly';

  const now = new Date();
  const year = Math.max(2000, Math.min(2100, Number(body.year) || now.getFullYear()));
  const month = Math.max(1, Math.min(12, Number(body.month) || now.getMonth() + 1));
  const quarter = Math.max(1, Math.min(4, Number(body.quarter) || Math.ceil(month / 3)));
  const half = Math.max(1, Math.min(2, Number(body.half) || (month <= 6 ? 1 : 2)));
  const customDays = Math.max(1, Math.min(366, Number(body.customDays) || 30));

  let factor = 1 / 12;
  let periodKey = '';
  let periodLabel = '';
  let defaultDate = '';

  if (periodType === 'monthly') {
    factor = 1 / 12;
    periodKey = `${year}-${String(month).padStart(2, '0')}`;
    periodLabel = `شهر ${ARABIC_MONTHS[month - 1]} ${year}`;
    defaultDate = lastDayOfMonth(year, month);
  } else if (periodType === 'quarterly') {
    factor = 3 / 12;
    periodKey = `${year}-Q${quarter}`;
    const qLabels = ['الربع الأول (Q1)', 'الربع الثاني (Q2)', 'الربع الثالث (Q3)', 'الربع الرابع (Q4)'];
    periodLabel = `${qLabels[quarter - 1]} ${year}`;
    defaultDate = lastDayOfMonth(year, quarter * 3);
  } else if (periodType === 'semiannual') {
    factor = 6 / 12;
    periodKey = `${year}-H${half}`;
    periodLabel = `${half === 1 ? 'النصف الأول' : 'النصف الثاني'} ${year}`;
    defaultDate = lastDayOfMonth(year, half === 1 ? 6 : 12);
  } else if (periodType === 'annual') {
    factor = 1;
    periodKey = `${year}-Y`;
    periodLabel = `السنة المالية ${year}`;
    defaultDate = `${year}-12-31`;
  } else {
    factor = customDays / 365;
    const entryD = String(body.entryDate || now.toISOString().slice(0, 10)).trim();
    periodKey = `DAYS-${entryD}-${customDays}d`;
    periodLabel = `فترة ${customDays} يوم حتى ${entryD}`;
    defaultDate = entryD;
  }

  const entryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.entryDate || '').trim())
    ? String(body.entryDate).trim()
    : defaultDate;

  return {
    periodType,
    year,
    month,
    quarter,
    half,
    customDays,
    factor,
    periodKey,
    periodLabel,
    entryDate,
  };
}

async function buildFixedAssetsSnapshot(forceRefresh = false) {
  const [bundle, savedProfiles, runs] = await Promise.all([
    getAccountsBundle(forceRefresh),
    getAssetProfilesAsync(),
    getDepreciationRunsAsync(),
  ]);

  const byId = new Map(bundle.accounts.map((a) => [a.id, a]));

  // Merge live fixed asset accounts with saved profiles (or smart defaults)
  const rawEnriched = bundle.fixedAssets.map((asset) => {
    const def = suggestDefaultProfile(asset, bundle.accumulatedDepreciation, bundle.depreciationExpenses);
    const saved = savedProfiles[String(asset.id)] || null;
    const profile = saved
      ? {
          accountId: asset.id,
          enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : def.enabled,
          annualRate: Number.isFinite(Number(saved.annualRate)) ? Math.max(0, Math.min(100, Number(saved.annualRate))) : def.annualRate,
          salvageValue: Number.isFinite(Number(saved.salvageValue)) ? Math.max(0, Number(saved.salvageValue)) : 0,
          accumulatedAccountId: saved.accumulatedAccountId ? Number(saved.accumulatedAccountId) : def.accumulatedAccountId,
          expenseAccountId: saved.expenseAccountId ? Number(saved.expenseAccountId) : def.expenseAccountId,
          notes: String(saved.notes || '').trim(),
          configured: Boolean(saved.configured),
          updatedAt: saved.updatedAt || null,
          updatedBy: saved.updatedBy || null,
        }
      : def;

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

  // Track which accumulated accounts are shared across multiple active (cost > 0) asset accounts
  const activeCostByAccumId = new Map();
  const activeCountByAccumId = new Map();
  for (const item of rawEnriched) {
    const accId = item.accumulatedAccount?.id;
    if (accId && item.cost > 0) {
      activeCostByAccumId.set(accId, round2((activeCostByAccumId.get(accId) || 0) + item.cost));
      activeCountByAccumId.set(accId, (activeCountByAccumId.get(accId) || 0) + 1);
    }
  }

  const assets = rawEnriched.map((item) => {
    const accId = item.accumulatedAccount?.id;
    const rawAccumBal = Math.max(0, round2(item.accumulatedAccount?.balance || 0));
    const sharedCount = accId ? activeCountByAccumId.get(accId) || 0 : 0;
    const isSharedAccumulated = sharedCount > 1;

    // Allocate accumulated depreciation proportionally if multiple active assets share one accumulated account
    let allocatedAccumulated = 0;
    if (item.cost > 0 && accId) {
      if (isSharedAccumulated) {
        const groupCost = activeCostByAccumId.get(accId) || item.cost;
        allocatedAccumulated = round2(rawAccumBal * (item.cost / groupCost));
      } else {
        allocatedAccumulated = rawAccumBal;
      }
    }

    const netBookValue = Math.max(0, round2(item.cost - allocatedAccumulated));
    const remainingDepreciable = Math.max(0, round2(item.depreciableBase - allocatedAccumulated));
    const depreciatedPercent = item.cost > 0 ? Math.min(100, round2((allocatedAccumulated / item.cost) * 100)) : 0;
    const isFullyDepreciated = item.cost > 0 && remainingDepreciable <= 0.009;

    return {
      ...item,
      isSharedAccumulated,
      sharedAccumulatedCount: sharedCount,
      accumulatedAccountBalance: rawAccumBal,
      allocatedAccumulated,
      netBookValue,
      remainingDepreciable,
      depreciatedPercent,
      isFullyDepreciated,
    };
  });

  // Overall totals using actual Qoyod account balances (no double counting of shared accumulated accounts!)
  const totalCost = round2(bundle.fixedAssets.reduce((s, a) => s + Math.max(0, a.balance), 0));
  const totalAccumulated = round2(bundle.accumulatedDepreciation.reduce((s, a) => s + Math.max(0, a.balance), 0));
  const totalExpenseBalance = round2(bundle.depreciationExpenses.reduce((s, a) => s + Math.max(0, a.balance), 0));
  const totalNetBookValue = Math.max(0, round2(totalCost - totalAccumulated));
  const averageDepreciationPercent = totalCost > 0 ? Math.min(100, round2((totalAccumulated / totalCost) * 100)) : 0;
  const activeAssetsCount = assets.filter((a) => a.cost > 0).length;

  const qoyodEntries = await getDepreciationJournalEntries(
    bundle.accumulatedDepreciation.map((a) => a.id),
    bundle.depreciationExpenses.map((a) => a.id),
    forceRefresh
  );

  return {
    mode: bundle.mode,
    syncedAt: bundle.syncedAt,
    persistentCloud: isCloudKvConfigured(),
    summary: {
      totalCost,
      totalAccumulated,
      totalNetBookValue,
      totalExpenseBalance,
      averageDepreciationPercent,
      activeAssetsCount,
      totalAssetAccountsCount: assets.length,
    },
    assets,
    accumulatedAccounts: bundle.accumulatedDepreciation,
    expenseAccounts: bundle.depreciationExpenses,
    allAccounts: bundle.accounts,
    recentRuns: runs,
    qoyodDepreciationEntries: qoyodEntries,
  };
}

function computeStrictDepreciationPlan(snapshot, body, companyName) {
  const period = resolvePeriodMeta(body);
  const selectedIds = Array.isArray(body.selectedAccountIds)
    ? new Set(body.selectedAccountIds.map((id) => Number(id)))
    : null;

  const candidates = snapshot.assets.filter((a) => {
    if (selectedIds) return selectedIds.has(a.id);
    return a.cost > 0 && a.profile.enabled;
  });

  // Track remaining pool per accumulated depreciation account so shared accounts never over-depreciate
  const accumRemainingPool = new Map();
  for (const a of snapshot.assets) {
    const accId = a.accumulatedAccount?.id;
    if (!accId || a.cost <= 0) continue;
    const prev = accumRemainingPool.get(accId) || { totalDepreciable: 0, currentAccum: a.accumulatedAccountBalance };
    prev.totalDepreciable = round2(prev.totalDepreciable + a.depreciableBase);
    accumRemainingPool.set(accId, prev);
  }
  const accumUsedThisRun = new Map();

  const lines = [];
  const skipped = [];

  for (const asset of candidates) {
    if (asset.cost <= 0) {
      skipped.push({ accountId: asset.id, code: asset.code, name: asset.name_ar, reason: 'رصيد الأصل صفر في قيود.' });
      continue;
    }
    const rate = Number(asset.profile.annualRate || 0);
    if (!(rate > 0)) {
      skipped.push({ accountId: asset.id, code: asset.code, name: asset.name_ar, reason: 'نسبة الإهلاك السنوية غير محددة (0%).' });
      continue;
    }
    if (!asset.accumulatedAccount?.id || !asset.expenseAccount?.id) {
      skipped.push({
        accountId: asset.id,
        code: asset.code,
        name: asset.name_ar,
        reason: 'يرجى ربط حساب مصروف الإهلاك وحساب مجمع الإهلاك من شاشة الأصول أولاً.',
      });
      continue;
    }

    const rawPeriodAmount = round2(asset.depreciableBase * (rate / 100) * period.factor);

    // Cap against individual depreciable remaining AND shared accumulated account remaining
    const accId = asset.accumulatedAccount.id;
    const pool = accumRemainingPool.get(accId);
    const poolLeft = pool
      ? Math.max(0, round2(pool.totalDepreciable - pool.currentAccum - (accumUsedThisRun.get(accId) || 0)))
      : asset.remainingDepreciable;
    const effectiveCap = Math.min(asset.remainingDepreciable, poolLeft);

    if (effectiveCap <= 0.009) {
      skipped.push({
        accountId: asset.id,
        code: asset.code,
        name: asset.name_ar,
        reason: 'الأصل مُهلَك بالكامل (صافي القيمة الدفترية وصل للحد الأدنى).',
      });
      continue;
    }

    const amount = round2(Math.min(rawPeriodAmount, effectiveCap));
    if (amount <= 0) {
      skipped.push({ accountId: asset.id, code: asset.code, name: asset.name_ar, reason: 'قيمة القسط المحسوب تساوي صفر.' });
      continue;
    }

    accumUsedThisRun.set(accId, round2((accumUsedThisRun.get(accId) || 0) + amount));

    lines.push({
      assetAccountId: asset.id,
      assetCode: asset.code,
      assetName: asset.name_ar,
      assetCost: asset.cost,
      salvageValue: asset.profile.salvageValue || 0,
      annualRate: rate,
      currentAccumulated: asset.allocatedAccumulated,
      currentNbv: asset.netBookValue,
      calculatedAmount: amount,
      capped: amount < rawPeriodAmount,
      newAccumulated: round2(asset.allocatedAccumulated + amount),
      newNbv: Math.max(0, round2(asset.netBookValue - amount)),
      expenseAccountId: asset.expenseAccount.id,
      expenseAccountCode: asset.expenseAccount.code,
      expenseAccountName: asset.expenseAccount.name_ar,
      accumulatedAccountId: asset.accumulatedAccount.id,
      accumulatedAccountCode: asset.accumulatedAccount.code,
      accumulatedAccountName: asset.accumulatedAccount.name_ar,
    });
  }

  // Aggregate balanced double-entry journal lines by account_id
  const debitMap = new Map();
  const creditMap = new Map();

  for (const line of lines) {
    const dPrev = debitMap.get(line.expenseAccountId) || {
      account_id: line.expenseAccountId,
      code: line.expenseAccountCode,
      name: line.expenseAccountName,
      amount: 0,
    };
    dPrev.amount = round2(dPrev.amount + line.calculatedAmount);
    debitMap.set(line.expenseAccountId, dPrev);

    const cPrev = creditMap.get(line.accumulatedAccountId) || {
      account_id: line.accumulatedAccountId,
      code: line.accumulatedAccountCode,
      name: line.accumulatedAccountName,
      amount: 0,
    };
    cPrev.amount = round2(cPrev.amount + line.calculatedAmount);
    creditMap.set(line.accumulatedAccountId, cPrev);
  }

  const debitAmounts = Array.from(debitMap.values());
  const creditAmounts = Array.from(creditMap.values());
  const totalAmount = round2(lines.reduce((s, l) => s + l.calculatedAmount, 0));

  // Duplicate check against prior successful runs for this periodKey
  const matchingPriorRuns = (snapshot.recentRuns || []).filter(
    (r) => r.status === 'posted' && r.periodKey === period.periodKey
  );

  const assetBreakdownSummary = lines
    .map((l) => `${l.assetName} (${l.annualRate}%): ${l.calculatedAmount.toFixed(2)}`)
    .join(' | ');

  const defaultDescription = `قيد إهلاك الأصول الثابتة — ${period.periodLabel} — ${companyName}${
    assetBreakdownSummary ? ` [${assetBreakdownSummary}]` : ''
  }`;
  const description = String(body.description || '').trim() || defaultDescription;

  return {
    period,
    description,
    lines,
    skipped,
    debitAmounts,
    creditAmounts,
    totalAmount,
    alreadyRunForPeriod: matchingPriorRuns.length > 0,
    priorRunsForPeriod: matchingPriorRuns.map((r) => ({
      id: r.id,
      entryDate: r.entryDate,
      totalAmount: r.totalAmount,
      qoyodJournalEntryId: r.qoyodJournalEntryId,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
    })),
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

  // --- Fixed Assets & Depreciation Endpoints ---
  if (req.method === 'GET' && pathname === '/api/fixed-assets') {
    const forceRefresh = searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true';
    try {
      const snapshot = await buildFixedAssetsSnapshot(forceRefresh);
      return sendJson(res, 200, snapshot);
    } catch (err) {
      return sendJson(res, err.status || 502, {
        error: err.message || 'تعذر سحب حسابات الأصول الثابتة من قيود.',
        qoyodResponse: err.qoyodResponse || null,
      });
    }
  }

  if (req.method === 'PUT' && pathname === '/api/fixed-assets/profiles') {
    const body = await readJsonBody(req);
    const current = await getAssetProfilesAsync();
    const updatedBy = String(body.updatedBy || '').trim();
    const now = new Date().toISOString();

    const incoming = body.profile
      ? [body.profile]
      : Array.isArray(body.profiles)
      ? body.profiles
      : [];

    if (!incoming.length) {
      return sendJson(res, 400, { error: 'يرجى إرسال بيانات الأصل للتحديث.' });
    }

    for (const p of incoming) {
      const accId = Number(p.accountId);
      if (!accId) continue;
      const annualRate = Number(p.annualRate);
      if (Number.isNaN(annualRate) || annualRate < 0 || annualRate > 100) {
        return sendJson(res, 400, { error: 'نسبة الإهلاك السنوية يجب أن تكون بين 0% و 100%.' });
      }
      const salvageValue = Math.max(0, Number(p.salvageValue) || 0);
      current[String(accId)] = {
        accountId: accId,
        enabled: p.enabled !== false,
        annualRate: round2(annualRate),
        salvageValue: round2(salvageValue),
        accumulatedAccountId: p.accumulatedAccountId ? Number(p.accumulatedAccountId) : null,
        expenseAccountId: p.expenseAccountId ? Number(p.expenseAccountId) : null,
        notes: String(p.notes || '').trim(),
        configured: true,
        updatedAt: now,
        updatedBy: updatedBy || current[String(accId)]?.updatedBy || null,
      };
    }

    await saveAssetProfilesAsync(current);
    const snapshot = await buildFixedAssetsSnapshot(false);
    return sendJson(res, 200, { ok: true, snapshot });
  }

  if (req.method === 'POST' && pathname === '/api/depreciation/preview') {
    const body = await readJsonBody(req);
    try {
      const [snapshot, settings] = await Promise.all([
        buildFixedAssetsSnapshot(Boolean(body.refresh)),
        getSettingsAsync(),
      ]);
      const plan = computeStrictDepreciationPlan(snapshot, body, settings.companyName);
      return sendJson(res, 200, { ok: true, mode: snapshot.mode, plan });
    } catch (err) {
      return sendJson(res, err.status || 502, {
        error: err.message || 'تعذر احتساب معاينة الإهلاك.',
      });
    }
  }

  if (req.method === 'POST' && pathname === '/api/depreciation/run') {
    const body = await readJsonBody(req);
    try {
      // Always force-refresh live Qoyod balances right before posting!
      const [snapshot, settings] = await Promise.all([
        buildFixedAssetsSnapshot(true),
        getSettingsAsync(),
      ]);
      const plan = computeStrictDepreciationPlan(snapshot, body, settings.companyName);

      if (!plan.lines.length || plan.totalAmount <= 0) {
        return sendJson(res, 400, {
          error: 'لا توجد أصول قابلة للإهلاك بالقيم الحالية. تأكد من تفعيل الأصل وتحديد نسبة الإهلاك السنوية وربط الحسابات.',
          plan,
        });
      }

      if (plan.alreadyRunForPeriod && body.allowDuplicate !== true) {
        return sendJson(res, 409, {
          error: `تم تشغيل وترحيل الإهلاك مسبقاً لفترة (${plan.period.periodLabel}). لمنع التكرار تم إيقاف الترحيل، ويمكنك تفعيل خيار "السماح بقيد إضافي لنفس الفترة" إذا لزم الأمر.`,
          alreadyRunForPeriod: true,
          plan,
        });
      }

      const postResult = await postDepreciationJournalEntry({
        date: plan.period.entryDate,
        description: plan.description,
        debitAmounts: plan.debitAmounts,
        creditAmounts: plan.creditAmounts,
      });

      const savedRun = await addDepreciationRunAsync({
        mode: postResult.mode,
        status: 'posted',
        periodType: plan.period.periodType,
        periodKey: plan.period.periodKey,
        periodLabel: plan.period.periodLabel,
        entryDate: plan.period.entryDate,
        description: plan.description,
        totalAmount: plan.totalAmount,
        lines: plan.lines,
        debitAmounts: plan.debitAmounts,
        creditAmounts: plan.creditAmounts,
        qoyodJournalEntryId: postResult.qoyodJournalEntryId,
        qoyodPayload: postResult.payload,
        createdBy: String(body.createdBy || 'مستخدم').trim(),
        createdByPhone: String(body.createdByPhone || '').trim(),
      });

      const refreshedSnapshot = await buildFixedAssetsSnapshot(true);

      return sendJson(res, 201, {
        ok: true,
        mode: postResult.mode,
        run: savedRun,
        snapshot: refreshedSnapshot,
      });
    } catch (err) {
      return sendJson(res, err.status || 502, {
        ok: false,
        error: err.message || 'تعذر ترحيل قيد الإهلاك إلى قيود.',
        qoyodResponse: err.qoyodResponse || null,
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
