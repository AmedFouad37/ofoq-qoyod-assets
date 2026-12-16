import { DEMO_ACCOUNTS, loadEnvFile } from './store.js';

const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const PRODUCT_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes (fixed asset names/VINs rarely change)

const cache = {
  accounts: { data: null, fetchedAt: 0 },
  journalEntries: { data: null, fetchedAt: 0 },
  bills: { data: null, fetchedAt: 0 },
  standardProducts: { data: null, fetchedAt: 0 },
  fixedAssetProducts: new Map(), // productId -> { data, fetchedAt }
};

export function getApiConfig() {
  loadEnvFile(false);
  const apiKey = (process.env.QOYOD_API_KEY || '').trim();
  const apiBase = (process.env.QOYOD_API_BASE || 'https://api.qoyod.com/2.0').trim().replace(/\/+$/, '');
  return {
    apiKey,
    apiBase,
    isLive: Boolean(apiKey),
  };
}

export function clearQoyodCache() {
  cache.accounts = { data: null, fetchedAt: 0 };
  cache.journalEntries = { data: null, fetchedAt: 0 };
  cache.bills = { data: null, fetchedAt: 0 };
}

function extractQoyodError(parsed, status) {
  if (status === 401) {
    return 'رفض قيود مفتاح الـ API (401 Unauthorized) — تأكد من نسخ المفتاح كاملاً بدون مسافات وأنه مفعل في إعدادات قيود.';
  }
  if (!parsed) return `خطأ من خادم قيود (رمز الحالة ${status})`;
  if (typeof parsed === 'string') return parsed;
  if (parsed.errors) {
    if (Array.isArray(parsed.errors)) {
      return parsed.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join(' — ');
    }
    if (typeof parsed.errors === 'object') {
      return Object.entries(parsed.errors)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
        .join(' | ');
    }
    return String(parsed.errors);
  }
  if (parsed.error) return typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
  if (parsed.message) return String(parsed.message);
  return `رفض خادم قيود الطلب (رمز الحالة ${status})`;
}

async function qoyodRequest(method, endpoint, body = null, overrideKey = null, timeoutMs = 15000) {
  const { apiKey, apiBase } = getApiConfig();
  const activeKey = (overrideKey ?? apiKey).trim();
  if (!activeKey) {
    const err = new Error('مفتاح Qoyod API غير مُعد بعد.');
    err.status = 400;
    throw err;
  }

  const url = `${apiBase}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method,
      headers: {
        'API-KEY': activeKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = { raw: rawText };
    }

    if (!res.ok) {
      const detail = extractQoyodError(parsed, res.status);
      const err = new Error(detail);
      err.status = res.status;
      err.qoyodResponse = parsed;
      throw err;
    }

    return parsed;
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('انتهت مهلة الاتصال بخادم قيود. تحقق من الاتصال بالإنترنت.');
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function unwrapList(payload, possibleKeys) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    for (const key of possibleKeys) {
      if (Array.isArray(payload[key])) return payload[key];
    }
    for (const val of Object.values(payload)) {
      if (Array.isArray(val)) return val;
    }
  }
  return [];
}

async function fetchAllPages(endpoint, possibleKeys, maxPages = 15) {
  const collected = [];
  const seenIds = new Set();

  for (let page = 1; page <= maxPages; page += 1) {
    const sep = endpoint.includes('?') ? '&' : '?';
    let payload;
    try {
      payload = await qoyodRequest('GET', `${endpoint}${sep}page=${page}`);
    } catch (err) {
      if (err.status === 404 && page > 1) break;
      if (err.status === 404 && page === 1) return [];
      throw err;
    }

    const batch = unwrapList(payload, possibleKeys);
    if (!batch.length) break;

    let added = 0;
    for (const item of batch) {
      const idKey = item?.id !== undefined ? String(item.id) : null;
      if (idKey && seenIds.has(idKey)) continue;
      if (idKey) seenIds.add(idKey);
      collected.push(item);
      added += 1;
    }
    if (added === 0) break;

    const pag = payload?.pagination;
    if (pag && pag.totalPages && page >= Number(pag.totalPages)) break;
    const perPage = Number(pag?.perPage || 100);
    if (batch.length < perPage) break;
  }
  return collected;
}

export function round2(n) {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

function normalizeAccount(a) {
  const balance = Number(a.balance ?? 0);
  return {
    id: Number(a.id),
    code: String(a.code || '').trim(),
    name_ar: String(a.name_ar || a.arabic_name || a.name_en || a.name || `حساب #${a.id}`).trim(),
    name_en: String(a.name_en || a.english_name || '').trim(),
    type: String(a.type || '').trim(),
    group_type: String(a.group_type || '').trim(),
    parent_type: String(a.parent_type || '').trim(),
    type_of_account: String(a.type_of_account || '').trim(),
    balance: Number.isFinite(balance) ? round2(balance) : 0,
    status: String(a.status || 'Active').trim(),
  };
}

export function classifyAccounts(accounts) {
  const fixedAssets = [];
  const accumulatedDepreciation = [];
  const depreciationExpenses = [];

  for (const a of accounts) {
    const gt = a.group_type.toLowerCase();
    const text = `${a.name_ar} ${a.name_en}`.toLowerCase();
    const code = a.code;

    const isAccum =
      gt.includes('accumulated depreciation') ||
      code.startsWith('2109') ||
      /مجمع\s*(إهلاك|اهلاك|استهلاك)|accumulated\s*dep|acc\.\s*dep/i.test(text);

    const isDepExpense =
      gt === 'depreciation' ||
      gt.includes('depreciation expense') ||
      code.startsWith('5215') ||
      /مصروف\s*(إهلاك|اهلاك|استهلاك)|depreciation\s*expense/i.test(text);

    const isFixedAsset =
      !isAccum &&
      !isDepExpense &&
      (gt.includes('property, plant') ||
        gt.includes('fixed asset') ||
        gt.includes('intangible asset') ||
        (code.startsWith('12') && (a.type.toLowerCase() === 'asset' || a.parent_type.toLowerCase() === 'asset')));

    if (isAccum) {
      accumulatedDepreciation.push(a);
    } else if (isDepExpense) {
      depreciationExpenses.push(a);
    } else if (isFixedAsset) {
      fixedAssets.push(a);
    }
  }

  fixedAssets.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  accumulatedDepreciation.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  depreciationExpenses.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

  return { fixedAssets, accumulatedDepreciation, depreciationExpenses };
}

export function suggestDefaultProfile(asset, accumList, expList) {
  const text = `${asset.name_ar} ${asset.name_en} ${asset.code}`.toLowerCase();
  const findByPattern = (list, rx) => list.find((a) => rx.test(`${a.name_ar} ${a.name_en} ${a.code}`)) || null;

  let accum = null;
  let exp = null;
  let annualRate = 20;

  if (/أسطول|شاحنات|مقطورات|transport fleet/i.test(text)) {
    accum = findByPattern(accumList, /أسطول|210904|fleet/i) || findByPattern(accumList, /سيار|cars/i);
    exp = findByPattern(expList, /سيار|أسطول|cars|521501/i);
    annualRate = 25;
  } else if (/داش\s*كام|كاميرات|dash\s*cam|سيارات|سيارة|شانجان|هيونداي|changan|hyundai|fleet|cars/i.test(text)) {
    accum = findByPattern(accumList, /سيارات|cars|210901/i);
    exp = findByPattern(expList, /سيارات|cars|521501/i);
    annualRate = 25;
  } else if (/مناولة|رافعات|forklift|مستودع|warehouse eq/i.test(text)) {
    accum = findByPattern(accumList, /مستودعات|210905|warehouse/i) || findByPattern(accumList, /معدات|equipment|210902/i);
    exp = findByPattern(expList, /معدات|equipment|521502/i);
    annualRate = 15;
  } else if (/معدات|equipment|تبريد|تخزين|cold storage/i.test(text)) {
    accum = findByPattern(accumList, /معدات|equipment|210902/i);
    exp = findByPattern(expList, /معدات|equipment|521502/i);
    annualRate = 15;
  } else if (/أجهزة|مكتبية|طابعات|computer|printer/i.test(text)) {
    accum = findByPattern(accumList, /أجهزة|طابعات|computer|210903/i);
    exp = findByPattern(expList, /أجهزة|طابعات|computer|521503/i);
    annualRate = 25;
  } else if (/مباني|هناجر|building|عقارات|investment property/i.test(text)) {
    accum = findByPattern(accumList, /مباني|building/i) || accumList[0] || null;
    exp = findByPattern(expList, /مباني|building/i) || expList[0] || null;
    annualRate = 5;
  } else if (/غير\s*ملموسة|intangible/i.test(text)) {
    accum = accumList[0] || null;
    exp = expList[0] || null;
    annualRate = 10;
  } else {
    accum = accumList[0] || null;
    exp = expList[0] || null;
    annualRate = 20;
  }

  return {
    accountId: asset.id,
    enabled: asset.balance > 0,
    annualRate,
    salvageValue: 0,
    accumulatedAccountId: accum ? accum.id : null,
    expenseAccountId: exp ? exp.id : null,
    notes: '',
    configured: false,
  };
}

export async function getAccountsBundle(forceRefresh = false) {
  const { isLive } = getApiConfig();
  if (!isLive) {
    const accounts = DEMO_ACCOUNTS.map(normalizeAccount);
    return {
      mode: 'demo',
      accounts,
      ...classifyAccounts(accounts),
      syncedAt: new Date().toISOString(),
    };
  }

  const now = Date.now();
  if (!forceRefresh && cache.accounts.data && now - cache.accounts.fetchedAt < CACHE_TTL_MS) {
    return {
      mode: 'live',
      accounts: cache.accounts.data,
      ...classifyAccounts(cache.accounts.data),
      syncedAt: new Date(cache.accounts.fetchedAt).toISOString(),
    };
  }

  const raw = await fetchAllPages('/accounts', ['accounts']);
  const accounts = raw.map(normalizeAccount);
  cache.accounts = { data: accounts, fetchedAt: now };

  return {
    mode: 'live',
    accounts,
    ...classifyAccounts(accounts),
    syncedAt: new Date(now).toISOString(),
  };
}

export async function getAllJournalEntries(forceRefresh = false) {
  const { isLive } = getApiConfig();
  if (!isLive) return [];

  const now = Date.now();
  if (!forceRefresh && cache.journalEntries.data && now - cache.journalEntries.fetchedAt < CACHE_TTL_MS) {
    return cache.journalEntries.data;
  }

  try {
    const entries = await fetchAllPages('/journal_entries', ['journal_entries'], 10);
    cache.journalEntries = { data: entries, fetchedAt: now };
    return entries;
  } catch {
    return cache.journalEntries.data || [];
  }
}

async function getStandardProductIds(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cache.standardProducts.data && now - cache.standardProducts.fetchedAt < PRODUCT_CACHE_TTL_MS) {
    return cache.standardProducts.data;
  }
  try {
    const prods = await fetchAllPages('/products', ['products'], 10);
    const idSet = new Set(prods.map((p) => Number(p.id)));
    cache.standardProducts = { data: idSet, fetchedAt: now };
    return idSet;
  } catch {
    return cache.standardProducts.data || new Set();
  }
}

async function fetchProductByIdCached(productId) {
  const pid = Number(productId);
  const now = Date.now();
  const hit = cache.fixedAssetProducts.get(pid);
  if (hit && now - hit.fetchedAt < PRODUCT_CACHE_TTL_MS) {
    return hit.data;
  }
  try {
    const payload = await qoyodRequest('GET', `/products/${pid}`, null, null, 10000);
    const prod = Array.isArray(payload?.product) ? payload.product[0] : payload?.product || payload;
    cache.fixedAssetProducts.set(pid, { data: prod || null, fetchedAt: now });
    return prod || null;
  } catch {
    cache.fixedAssetProducts.set(pid, { data: null, fetchedAt: now });
    return null;
  }
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function matchFixedAssetAccountForProduct(prod, fixedAssetAccounts) {
  const text = `${prod.name_ar || ''} ${prod.name_en || ''} ${prod.unit || ''}`.toLowerCase();
  const find = (rx) => fixedAssetAccounts.find((a) => rx.test(`${a.name_ar} ${a.name_en} ${a.code}`)) || null;

  if (/سيار|شانجان|هيونداي|تويوتا|كيا|نيسان|changan|hyundai|toyota|kia|nissan|car|fleet/i.test(text)) {
    return find(/120101|سيارات|fleet/i) || fixedAssetAccounts[0] || null;
  }
  if (/داش\s*كام|كاميرات|dash\s*cam/i.test(text)) {
    return find(/12010901|داش|كاميرات/i) || fixedAssetAccounts[0] || null;
  }
  if (/معدات|رافعات|equipment|forklift/i.test(text)) {
    return find(/120103|معدات|equipment/i) || fixedAssetAccounts[0] || null;
  }
  if (/أجهزة|كمبيوتر|طابع|computer|printer/i.test(text)) {
    return find(/120104|أجهزة|computer/i) || fixedAssetAccounts[0] || null;
  }
  if (/مبان|هناجر|building/i.test(text)) {
    return find(/120102|مباني|building/i) || fixedAssetAccounts[0] || null;
  }
  return fixedAssetAccounts.find((a) => a.balance > 0) || fixedAssetAccounts[0] || null;
}

/**
 * Discovers individual depreciable Fixed Assets from Qoyod:
 * 1) FixedAsset products purchased in Bills (e.g., all 28 individual vehicles with Arabic name, plate, VIN, purchase date & net cost)
 * 2) Direct Fixed Asset accounts funded via Journal Entries (e.g., Dash Cams JE #58) when not already covered by bill FixedAsset items
 */
export async function getBillsAndStdProducts(forceRefresh = false) {
  const { isLive } = getApiConfig();
  if (!isLive) return { bills: [], stdProdIds: new Set() };
  const now = Date.now();
  const [bills, stdProdIds] = await Promise.all([
    !forceRefresh && cache.bills.data && now - cache.bills.fetchedAt < CACHE_TTL_MS
      ? Promise.resolve(cache.bills.data)
      : fetchAllPages('/bills', ['bills'], 10)
          .then((b) => {
            cache.bills = { data: b, fetchedAt: now };
            return b;
          })
          .catch(() => cache.bills.data || []),
    getStandardProductIds(false),
  ]);
  return { bills, stdProdIds };
}

export async function discoverDepreciableItems(bundle, allJournalEntries, forceRefresh = false, preloadedBillsData = null) {
  const { isLive } = getApiConfig();
  const items = [];

  if (isLive) {
    const { bills, stdProdIds } = preloadedBillsData || (await getBillsAndStdProducts(forceRefresh));

    // Collect candidate non-standard product_ids that appear in bills (FixedAsset items are excluded from GET /products list!)
    const candidateLines = [];
    const candidatePidSet = new Set();
    for (const bill of bills || []) {
      const status = String(bill.status || '').toLowerCase();
      if (status === 'draft' || status === 'void' || status === 'cancelled') continue;
      for (const line of bill.line_items || []) {
        const pid = Number(line.product_id);
        if (!pid || stdProdIds.has(pid)) continue;
        candidatePidSet.add(pid);
        candidateLines.push({ bill, line, pid });
      }
    }

    const candidatePids = Array.from(candidatePidSet);
    await mapWithConcurrency(candidatePids, 15, (pid) => fetchProductByIdCached(pid));

    for (const { bill, line, pid } of candidateLines) {
      const prod = cache.fixedAssetProducts.get(pid)?.data;
      if (!prod || String(prod.type || '').toLowerCase() !== 'fixedasset') continue;

      const qty = Math.max(1, Number(line.quantity) || 1);
      const netCost = round2((Number(line.unit_price) || 0) * qty);
      if (netCost <= 0) continue;

      const parentAcc = matchFixedAssetAccountForProduct(prod, bundle.fixedAssets);
      items.push({
        assetKey: `p-${pid}`,
        shortId: String(pid),
        source: 'qoyod_bill_fixed_asset',
        productId: pid,
        billId: Number(bill.id),
        billRef: String(bill.reference || bill.id),
        name_ar: String(prod.name_ar || line.product_name || `أصل #${pid}`).trim(),
        name_en: String(prod.name_en || line.product_name || '').trim(),
        sku: String(prod.sku || '').trim(),
        unit: String(prod.unit || line.unit || 'أصل').trim(),
        purchaseDate: String(bill.issue_date || '').slice(0, 10) || '2026-01-01',
        cost: netCost,
        assetAccountId: parentAcc ? parentAcc.id : null,
        assetAccountCode: parentAcc ? parentAcc.code : '',
        assetAccountName: parentAcc ? parentAcc.name_ar : '',
      });
    }
  }

  // Group discovered item costs by assetAccountId so we also add standalone Fixed Asset accounts (e.g., Dash Cams JE #58)
  const coveredCostByAccId = new Map();
  for (const it of items) {
    if (it.assetAccountId) {
      coveredCostByAccId.set(it.assetAccountId, round2((coveredCostByAccId.get(it.assetAccountId) || 0) + it.cost));
    }
  }

  for (const fa of bundle.fixedAssets) {
    if (fa.balance <= 0) continue;
    const covered = coveredCostByAccId.get(fa.id) || 0;
    const uncovered = round2(fa.balance - covered);
    // If more than 5 SAR of this fixed asset account is NOT already represented by individual FixedAsset bill products, include it as a depreciable asset!
    if (uncovered > 5) {
      // Find earliest JE debiting this account to infer exact purchase date
      const matchingJes = (allJournalEntries || [])
        .filter((je) => (je.debit_amounts || []).some((d) => Number(d.account_id) === fa.id))
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

      const earliestJe = matchingJes[0] || null;
      items.push({
        assetKey: `a-${fa.id}`,
        shortId: `A${fa.id}`,
        source: 'qoyod_account',
        productId: null,
        billId: null,
        billRef: earliestJe ? `JE #${earliestJe.id}` : fa.code,
        name_ar: fa.name_ar,
        name_en: fa.name_en,
        sku: fa.code,
        unit: 'أصل ثابت',
        purchaseDate: earliestJe?.date ? String(earliestJe.date).slice(0, 10) : '2026-01-01',
        cost: uncovered,
        assetAccountId: fa.id,
        assetAccountCode: fa.code,
        assetAccountName: fa.name_ar,
        jeDescription: earliestJe?.description || '',
      });
    }
  }

  // Sort: cars/fixed assets by purchaseDate asc, then productId / account code
  items.sort((a, b) => {
    const d = (a.purchaseDate || '').localeCompare(b.purchaseDate || '');
    if (d !== 0) return d;
    return (a.productId || 999999) - (b.productId || 999999);
  });

  return items;
}

export async function getDepreciationJournalEntries(accumIds = [], expIds = [], forceRefresh = false, preloadedJes = null) {
  const { isLive } = getApiConfig();
  if (!isLive) return [];

  const allEntries = preloadedJes || (await getAllJournalEntries(forceRefresh));
  const accSet = new Set([...accumIds, ...expIds].map(Number));

  const filtered = (allEntries || []).filter((je) => {
    const desc = String(je.description || '');
    if (/إهلاك|اهلاك|استهلاك|deprec|\[OFOQ:/i.test(desc)) return true;
    const debHit = (je.debit_amounts || []).some((d) => accSet.has(Number(d.account_id)));
    const credHit = (je.credit_amounts || []).some((c) => accSet.has(Number(c.account_id)));
    return debHit || credHit;
  });

  return filtered
    .map((je) => ({
      id: Number(je.id),
      date: je.date || '',
      description: String(je.description || '').trim(),
      totalDebit: round2(je.total_debit),
      totalCredit: round2(je.total_credit),
      debitAmounts: (je.debit_amounts || []).map((d) => ({
        accountId: Number(d.account_id),
        amount: round2(d.amount),
      })),
      creditAmounts: (je.credit_amounts || []).map((c) => ({
        accountId: Number(c.account_id),
        amount: round2(c.amount),
      })),
    }))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id);
}

export async function postDepreciationJournalEntry({ date, description, debitAmounts, creditAmounts }) {
  const { isLive } = getApiConfig();

  const cleanDebit = debitAmounts
    .map((d) => ({ account_id: Number(d.account_id), amount: round2(d.amount) }))
    .filter((d) => d.account_id > 0 && d.amount > 0);

  const cleanCredit = creditAmounts
    .map((c) => ({ account_id: Number(c.account_id), amount: round2(c.amount) }))
    .filter((c) => c.account_id > 0 && c.amount > 0);

  const sumDebit = round2(cleanDebit.reduce((s, d) => s + d.amount, 0));
  const sumCredit = round2(cleanCredit.reduce((s, c) => s + c.amount, 0));

  if (sumDebit <= 0 || sumCredit <= 0) {
    const err = new Error('إجمالي قيد الإهلاك يجب أن يكون أكبر من صفر.');
    err.status = 400;
    throw err;
  }
  if (Math.abs(sumDebit - sumCredit) > 0.009) {
    const err = new Error(`القيد المحاسبي غير متوازن: المدين (${sumDebit}) لا يساوي الدائن (${sumCredit}).`);
    err.status = 400;
    throw err;
  }

  const payload = {
    journal_entry: {
      description: String(description || 'قيد إهلاك الأصول الثابتة').trim(),
      date: String(date).trim(),
      debit_amounts: cleanDebit,
      credit_amounts: cleanCredit,
    },
  };

  if (!isLive) {
    const fakeId = Math.floor(80000 + Math.random() * 19000);
    return {
      mode: 'demo',
      qoyodJournalEntryId: fakeId,
      payload,
      response: {
        journal_entry: {
          id: fakeId,
          ...payload.journal_entry,
          total_debit: String(sumDebit),
          total_credit: String(sumCredit),
          simulated: true,
        },
      },
    };
  }

  const response = await qoyodRequest('POST', '/journal_entries', payload);
  const created = response?.journal_entry || response;
  clearQoyodCache();

  return {
    mode: 'live',
    qoyodJournalEntryId: created?.id ?? null,
    payload,
    response,
  };
}

export async function testQoyodConnection(overrideKey = null) {
  const { apiKey } = getApiConfig();
  const keyToTest = (overrideKey ?? apiKey).trim();
  if (!keyToTest) {
    return { ok: false, mode: 'demo', message: 'لم يتم إدخال مفتاح API بعد.' };
  }

  const accountsPayload = await qoyodRequest('GET', '/accounts?page=1', null, keyToTest);
  const page1 = unwrapList(accountsPayload, ['accounts']).map(normalizeAccount);
  const classified = classifyAccounts(page1);

  return {
    ok: true,
    mode: 'live',
    message: 'تم الاتصال بحساب قيود بنجاح وقراءة شجرة حسابات الأصول والإهلاك!',
    counts: {
      accountsPage1: page1.length,
      fixedAssetsPage1: classified.fixedAssets.length,
      accumulatedPage1: classified.accumulatedDepreciation.length,
      expensePage1: classified.depreciationExpenses.length,
    },
  };
}
