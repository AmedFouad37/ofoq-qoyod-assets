import {
  SUPER_ADMIN,
  PERM_LABELS,
  normalizePhone,
  maskToPermissions,
  verifyActivationCode,
  setAdminCode,
  getSession,
  saveSession,
  clearSession,
  getManagedUsers,
  saveManagedUsers,
  upsertManagedUser,
  toggleManagedUserActive,
  deleteManagedUser,
  isUserDisabledLocally,
  buildUserCodeWhatsAppUrl,
  buildRequestCodeWhatsAppUrl,
} from './auth.js';

const state = {
  session: null,
  bootstrap: null,
  snapshot: null,
  currentTab: 'assets',
  assetsFilter: 'depreciable',
  assetsSearch: '',
  historyFilter: 'app',
  calcMethod: 'actual_days',
  runMode: 'batch', // 'batch' | 'single'
  targetMonth: '',
  selectedAssetKeys: new Set(),
  singleAssetKey: '',
  currentPlan: null,
  pendingConfirmRequest: null, // { mode, assetKey?, targetMonth, selectedAssetKeys?, entryDate?, description?, calcMethod }
  pendingConfirmPlan: null,
  activeRunDetail: null,
  pdfFilename: 'ofoq-report.pdf',
  deferredInstallPrompt: null,
  extensionReady: false,
  extensionDeUrl: '',
  sessionCheckTimer: null,
  previewTimer: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function currency() {
  return state.bootstrap?.settings?.currency || 'ر.س';
}

function companyName() {
  return state.bootstrap?.settings?.companyName || 'شركة أفق البناء والأعمار';
}

function companyNameEn() {
  return state.bootstrap?.settings?.companyNameEn || 'Ofoq Al-Binaa & Al-Emar Co.';
}

function fmtMoney(val) {
  const num = Number(val || 0);
  return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtMoneyWithCur(val) {
  return `${fmtMoney(val)} ${currency()}`;
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('ar-SA', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return String(iso).slice(0, 16);
  }
}

function showToast(msg, durationMs = 3600) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => {
    el.hidden = true;
  }, durationMs);
}

async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text || `HTTP ${res.status}` };
  }
  if (!res.ok) {
    const err = new Error(data?.error || `خطأ في الخادم (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// ---------- AUTH & RBAC ----------
function isSuperAdminSession(sess = state.session) {
  return Boolean(sess && normalizePhone(sess.phone) === SUPER_ADMIN.phone);
}

function hasPerm(key) {
  if (!state.session) return false;
  if (isSuperAdminSession()) return true;
  return Boolean(state.session.permissions?.[key]);
}

function canRunAnyDepreciation() {
  return hasPerm('runBatch') || hasPerm('runSingle');
}

function forceLogout(reason) {
  clearSession();
  state.session = null;
  if (state.sessionCheckTimer) {
    clearInterval(state.sessionCheckTimer);
    state.sessionCheckTimer = null;
  }
  $('app').hidden = true;
  $('auth-screen').hidden = false;
  if (reason) {
    const errBox = $('login-error');
    errBox.textContent = reason;
    errBox.hidden = false;
  }
}

async function checkSessionActiveWithServer() {
  if (!state.session || isSuperAdminSession()) return true;
  if (isUserDisabledLocally(state.session.phone)) {
    forceLogout('تم إيقاف أو حذف حسابك من قِبل الأدمن.');
    return false;
  }
  try {
    const q = new URLSearchParams({
      phone: state.session.phone,
      name: state.session.name || '',
    });
    const res = await apiFetch(`/api/users/check?${q.toString()}`);
    if (res.active === false) {
      forceLogout(res.reason || 'تم إيقاف أو حذف حسابك من قِبل الأدمن.');
      return false;
    }
    if (res.found && res.nameMatches === false) {
      forceLogout('بيانات الاسم غير مطابقة للحساب المسجل.');
      return false;
    }
    if (res.found && res.mask && res.mask !== state.session.mask) {
      state.session.mask = res.mask;
      state.session.permissions = maskToPermissions(res.mask);
      saveSession(state.session);
      applyPermissionsToUI();
    }
  } catch {}
  return true;
}

function applyPermissionsToUI() {
  if (!state.session) return;
  $('active-user-name').textContent = state.session.name || '—';
  $('active-user-phone').textContent = state.session.phone ? `(${state.session.phone})` : '';
  $('active-user-role').textContent = isSuperAdminSession()
    ? 'الأدمن الرئيسي'
    : hasPerm('admin')
    ? 'أدمن'
    : hasPerm('runBatch') && hasPerm('runSingle')
    ? 'إهلاك (دفعة + فردي)'
    : hasPerm('runBatch')
    ? 'إهلاك دفعة واحدة'
    : hasPerm('runSingle')
    ? 'إهلاك سيارة سيارة'
    : 'مشاهد';

  const tabPerms = {
    assets: hasPerm('assets') || canRunAnyDepreciation() || hasPerm('editRates'),
    depreciation: canRunAnyDepreciation(),
    settings: hasPerm('settings'),
    admin: hasPerm('admin'),
  };

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.hidden = !tabPerms[btn.dataset.tab];
  });

  $('btn-quick-batch-post').hidden = !hasPerm('runBatch');
  $('btn-mode-batch').hidden = !hasPerm('runBatch');
  $('btn-mode-single').hidden = !hasPerm('runSingle');

  if (state.runMode === 'batch' && !hasPerm('runBatch') && hasPerm('runSingle')) {
    setRunMode('single', false);
  } else if (state.runMode === 'single' && !hasPerm('runSingle') && hasPerm('runBatch')) {
    setRunMode('batch', false);
  }

  if (!tabPerms[state.currentTab]) {
    const firstAllowed = Object.keys(tabPerms).find((k) => tabPerms[k]) || 'assets';
    switchTab(firstAllowed);
  }
}

function switchTab(tabName) {
  state.currentTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });

  if (tabName === 'depreciation') {
    syncDepreciationControlsFromSnapshot();
    scheduleDepreciationPreview(true);
    renderRunsHistory();
  } else if (tabName === 'admin') {
    syncUsersFromServer();
  }
}

// ---------- BOOTSTRAP & LIVE QOYOD SNAPSHOT ----------
function updateBrandText() {
  $('auth-company-name').textContent = companyName();
  $('header-company-name').textContent = companyName();
  document.title = `${companyName()} — الأصول القابلة للإهلاك`;
}

async function loadBootstrap() {
  try {
    const data = await apiFetch('/api/bootstrap');
    state.bootstrap = data;
    updateBrandText();

    const badge = $('mode-badge');
    if (data.mode === 'live') {
      badge.textContent = 'متصل بقيود';
      badge.className = 'status-pill status-live';
      $('demo-banner').hidden = true;
    } else {
      badge.textContent = 'وضع تجريبي';
      badge.className = 'status-pill status-demo';
      $('demo-banner').hidden = false;
    }

    $('settings-mode-text').textContent = data.mode === 'live' ? 'متصل بحساب قيود (LIVE)' : 'الوضع التجريبي (DEMO)';
    $('settings-masked-key').textContent = data.maskedApiKey || 'غير مُدخل';
    $('settings-cloud-kv').textContent = data.persistentCloud
      ? 'سحابي دائم (Redis + قيود) ✓'
      : 'مباشر عبر قيود [OFOQ] ✓';
    $('set-api-base').value = data.apiBase || 'https://api.qoyod.com/2.0';
    if ($('set-qoyod-dep-url')) {
      $('set-qoyod-dep-url').value = data.settings?.qoyodDepreciationUrl || 'https://www.qoyod.com/tenant/depreciations/new';
    }
    $('set-company-name').value = data.settings?.companyName || 'شركة أفق البناء والأعمار';
    $('set-company-en').value = data.settings?.companyNameEn || 'Ofoq Al-Binaa & Al-Emar Co.';
    $('set-currency').value = data.settings?.currency || 'ر.س';
    $('set-default-rate').value = data.settings?.defaultAnnualRate ?? 25;
  } catch (err) {
    const badge = $('mode-badge');
    badge.textContent = 'خطأ اتصال';
    badge.className = 'status-pill status-err';
    showToast(err.message || 'تعذر الاتصال بالخادم');
  }
}

async function loadFixedAssets(forceRefresh = false) {
  const syncBtn = $('btn-sync-accounts');
  syncBtn.classList.add('spinning');
  $('assets-loading').hidden = Boolean(state.snapshot);
  $('assets-error').hidden = true;

  try {
    const params = new URLSearchParams();
    if (forceRefresh) params.set('refresh', '1');
    params.set('calcMethod', state.calcMethod);
    const data = await apiFetch(`/api/fixed-assets?${params.toString()}`);
    state.snapshot = data;

    // Default targetMonth to earliest nextDueMonthKey
    if (!state.targetMonth || !data.availableMonths.some((m) => m.monthKey === state.targetMonth)) {
      state.targetMonth = data.summary?.nextDueMonthKey || '';
    }
    selectAllDueForMonth(state.targetMonth);

    renderSpotlight();
    renderKpis();
    renderAssetsList();
    syncDepreciationControlsFromSnapshot();
    renderRunsHistory();
    if (state.currentTab === 'depreciation') {
      scheduleDepreciationPreview(true);
    }
    if (forceRefresh) {
      showToast('تم تحديث كشف الأصول القابلة للإهلاك من قيود ✓');
    }
  } catch (err) {
    $('assets-error').textContent = err.message || 'تعذر سحب الأصول القابلة للإهلاك من قيود.';
    $('assets-error').hidden = false;
  } finally {
    $('assets-loading').hidden = true;
    syncBtn.classList.remove('spinning');
  }
}

function selectAllDueForMonth(monthKey) {
  state.selectedAssetKeys.clear();
  if (!state.snapshot) return;
  for (const it of state.snapshot.depreciableItems || []) {
    if (it.profile.enabled && !it.isFullyDepreciated && !it.depreciatedMonths.includes(monthKey)) {
      // Only auto-select assets already purchased by monthKey
      if ((it.purchaseDate || '2000-01').slice(0, 7) <= monthKey) {
        state.selectedAssetKeys.add(it.assetKey);
      }
    }
  }
}

function renderSpotlight() {
  const s = state.snapshot?.summary;
  if (!s) return;
  $('spot-next-month').textContent = s.nextDueMonthLabel || '—';
  $('spot-next-meta').textContent = `تاريخ القيد المفترض: ${s.nextDueEntryDate || '—'} • عدد الأصول المستحقة: ${s.nextDueItemsCount} أصل`;
  $('spot-next-amount').textContent = fmtMoneyWithCur(s.nextDueTotalAmount);

  const quickBtn = $('btn-quick-batch-post');
  quickBtn.textContent = `▶ ترحيل ${s.nextDueMonthLabel} دفعة واحدة (${fmtMoneyWithCur(s.nextDueTotalAmount)})`;
  quickBtn.disabled = !(s.nextDueItemsCount > 0 && s.nextDueTotalAmount > 0);
}

function renderKpis() {
  const s = state.snapshot?.summary;
  if (!s) return;
  $('kpi-total-cost').textContent = fmtMoneyWithCur(s.totalCost);
  $('kpi-assets-count').textContent = `${s.activeAssetsCount} أصل قابل للإهلاك`;
  $('kpi-total-accum').textContent = fmtMoneyWithCur(s.totalAccumulated);
  $('kpi-avg-pct').textContent = `نسبة الإهلاك: ${s.averageDepreciationPercent}%`;
  $('kpi-total-nbv').textContent = fmtMoneyWithCur(s.totalNetBookValue);
  $('kpi-total-expense').textContent = fmtMoneyWithCur(s.totalExpenseBalance);
  $('kpi-last-sync').textContent = `آخر مزامنة: ${fmtDateTime(state.snapshot.syncedAt)}`;
}

function renderAssetsList() {
  const container = $('assets-list');
  if (!state.snapshot) {
    container.innerHTML = '';
    return;
  }

  const q = state.assetsSearch.trim().toLowerCase();

  if (state.assetsFilter === 'accounts') {
    const fixed = state.snapshot.assets || [];
    const accum = state.snapshot.accumulatedAccounts || [];
    const exp = state.snapshot.expenseAccounts || [];
    const filterFn = (a) =>
      !q || a.code.toLowerCase().includes(q) || a.name_ar.toLowerCase().includes(q) || a.name_en.toLowerCase().includes(q);

    const renderGroup = (title, badgeCls, badgeText, rows) => `
      <div class="sub-section-title">${title} (${rows.length})</div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>الرمز</th><th>اسم الحساب في قيود</th><th>النوع</th><th>الرصيد الحي</th></tr></thead>
          <tbody>
            ${
              rows.length
                ? rows
                    .map(
                      (a) => `
                <tr>
                  <td class="num"><strong>${escapeHtml(a.code)}</strong></td>
                  <td><strong>${escapeHtml(a.name_ar)}</strong>${a.name_en ? `<div class="asset-name-en">${escapeHtml(a.name_en)}</div>` : ''}</td>
                  <td><span class="badge ${badgeCls}">${badgeText}</span></td>
                  <td class="num"><strong>${fmtMoneyWithCur(a.balance)}</strong></td>
                </tr>`
                    )
                    .join('')
                : `<tr><td colspan="4" class="muted-cell">لا توجد حسابات مطابقة.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    `;

    container.innerHTML =
      renderGroup('حسابات الأصول الثابتة (شجرة قيود)', 'badge-info', 'أصل ثابت', fixed.filter(filterFn)) +
      renderGroup('حسابات مجمع الإهلاك (دائن)', 'badge-warning', 'مجمع إهلاك', accum.filter(filterFn)) +
      renderGroup('حسابات مصروف الإهلاك (مدين)', 'badge-success', 'مصروف إهلاك', exp.filter(filterFn));
    return;
  }

  let items = state.snapshot.depreciableItems || [];
  if (state.assetsFilter === 'due-next') {
    const nextMk = state.snapshot.summary?.nextDueMonthKey;
    items = items.filter((it) => it.nextDueMonthKey === nextMk && !it.isFullyDepreciated);
  }
  if (q) {
    items = items.filter(
      (it) =>
        it.name_ar.toLowerCase().includes(q) ||
        it.name_en.toLowerCase().includes(q) ||
        (it.sku || '').toLowerCase().includes(q) ||
        (it.assetAccountCode || '').toLowerCase().includes(q) ||
        (it.nextDueMonthLabel || '').toLowerCase().includes(q)
    );
  }

  if (!items.length) {
    container.innerHTML = `<div class="empty-state">لا توجد أصول قابلة للإهلاك مطابقة للبحث أو الفلتر الحالي.</div>`;
    return;
  }

  const canSingle = hasPerm('runSingle');
  const canEdit = hasPerm('editRates');

  container.innerHTML = items
    .map((it, idx) => {
      const overdueCount = (it.overdueMonths || []).length;
      const statusBadge = it.isFullyDepreciated
        ? `<span class="badge badge-danger">مُهلَك بالكامل</span>`
        : `<span class="badge badge-info num">${it.profile.annualRate}% سنوياً</span>`;

      const dueStrip = it.isFullyDepreciated
        ? `<div class="asset-due-strip done-strip"><strong>✓ هذا الأصل مُهلَك بالكامل</strong></div>`
        : `
          <div class="asset-due-strip">
            <div>
              <div>
                <strong>الشهر المفترض ترحيله:</strong>
                <span class="badge badge-warning" style="margin-inline-start:4px">${escapeHtml(it.nextDueMonthLabel)}</span>
                ${overdueCount > 1 ? `<span style="font-size:11.5px;color:#b42318;font-weight:700"> (+${overdueCount - 1} أشهر تالية مستحقة)</span>` : ''}
              </div>
              <div style="font-size:12px;color:#667b90;margin-top:2px">
                آخر شهر مُهلَك: <strong>${escapeHtml(it.lastDepreciatedMonthLabel)}</strong> (${it.depreciatedMonthsCount} شهر) •
                تاريخ الشراء: <span class="num">${escapeHtml(it.purchaseDate)}</span>
              </div>
            </div>
            <div style="text-align:left">
              <div style="font-size:11.5px;color:#9a6700">الإهلاك الشهري المفترض (${it.nextDueDays} يوم)</div>
              <strong class="num" style="font-size:16.5px;color:#0f2942">${fmtMoneyWithCur(it.nextDueAmount)}</strong>
            </div>
          </div>
        `;

      return `
        <div class="asset-card has-balance">
          <div class="asset-card-top">
            <div class="asset-title-group">
              <span class="asset-code num">#${idx + 1} • ${escapeHtml(it.assetAccountCode || it.billRef)}</span>
              ${it.sku ? `<span class="badge badge-neutral num" style="margin-inline-start:4px">${escapeHtml(it.sku)}</span>` : ''}
              <h3 class="asset-name">${escapeHtml(it.name_ar)}</h3>
              ${it.name_en && it.name_en !== it.name_ar ? `<div class="asset-name-en">${escapeHtml(it.name_en)}</div>` : ''}
            </div>
            <div>${statusBadge}</div>
          </div>

          ${dueStrip}

          <div class="asset-metrics">
            <div class="metric-box">
              <span>التكلفة الصافية</span>
              <strong class="num">${fmtMoney(it.cost)}</strong>
            </div>
            <div class="metric-box">
              <span>مجمع الإهلاك</span>
              <strong class="num">${fmtMoney(it.accumulatedDepreciation)}</strong>
            </div>
            <div class="metric-box nbv">
              <span>صافي القيمة الدفترية</span>
              <strong class="num">${fmtMoney(it.netBookValue)}</strong>
            </div>
          </div>

          <div class="progress-track" title="نسبة الإهلاك: ${it.depreciatedPercent}%">
            <div class="progress-fill" style="width:${Math.min(100, it.depreciatedPercent)}%"></div>
          </div>

          <div class="asset-meta-row">
            <div class="btn-row">
              ${
                canSingle && !it.isFullyDepreciated && it.nextDueMonthKey && it.nextDueAmount > 0
                  ? `<button type="button" class="btn-primary btn-sm" data-post-single="${escapeHtml(it.assetKey)}">
                      🚗 ترحيل إهلاك هذه السيارة (${escapeHtml(it.nextDueMonthLabel)} — ${fmtMoney(it.nextDueAmount)})
                     </button>`
                  : ''
              }
              ${
                canEdit
                  ? `<button type="button" class="btn-secondary btn-sm" data-edit-item="${escapeHtml(it.assetKey)}">⚙ تعديل النسبة</button>`
                  : ''
              }
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ---------- EDIT ASSET PROFILE MODAL ----------
function populateAccountSelect(selectEl, primaryList, allAccounts, selectedId) {
  const primaryIds = new Set(primaryList.map((a) => a.id));
  const others = allAccounts.filter((a) => !primaryIds.has(a.id));

  let html = `<option value="">— اختر الحساب من قيود —</option>`;
  if (primaryList.length) {
    html += `<optgroup label="حسابات الإهلاك المقترحة">`;
    for (const a of primaryList) {
      html += `<option value="${a.id}">${escapeHtml(a.code)} — ${escapeHtml(a.name_ar)} (${fmtMoney(a.balance)})</option>`;
    }
    html += `</optgroup>`;
  }
  if (others.length) {
    html += `<optgroup label="بقية شجرة الحسابات في قيود">`;
    for (const a of others) {
      html += `<option value="${a.id}">${escapeHtml(a.code)} — ${escapeHtml(a.name_ar)}</option>`;
    }
    html += `</optgroup>`;
  }
  selectEl.innerHTML = html;
  selectEl.value = selectedId ? String(selectedId) : '';
}

function updateAssetModalLiveCalc() {
  const key = $('apm-asset-key').value;
  const item = state.snapshot?.depreciableItems?.find((it) => it.assetKey === key);
  if (!item) return;

  const rate = Math.max(0, Math.min(100, Number($('apm-rate').value) || 0));
  const salvage = Math.max(0, Number($('apm-salvage').value) || 0);
  const base = Math.max(0, item.cost - salvage);
  const annual = (base * rate) / 100;
  const monthly30 = (annual * 30) / 365;
  const monthly31 = (annual * 31) / 365;

  $('apm-live-calc').innerHTML = `
    القسط السنوي: <span class="num">${fmtMoneyWithCur(annual)}</span><br>
    قسط شهر 30 يوم: <span class="num">${fmtMoneyWithCur(monthly30)}</span> •
    قسط شهر 31 يوم: <span class="num">${fmtMoneyWithCur(monthly31)}</span>
  `;
}

function openAssetProfileModal(assetKey) {
  const item = state.snapshot?.depreciableItems?.find((it) => it.assetKey === assetKey);
  if (!item) return;

  $('apm-asset-key').value = item.assetKey;
  $('apm-account-id').value = String(item.assetAccountId || '');
  $('apm-title').textContent = `إعدادات الإهلاك — ${item.name_ar}`;
  $('apm-asset-banner').innerHTML = `
    <strong>${escapeHtml(item.name_ar)}</strong> ${item.sku ? `(<span class="num">${escapeHtml(item.sku)}</span>)` : ''}<br>
    التكلفة الصافية: <strong class="num">${fmtMoneyWithCur(item.cost)}</strong> •
    الشهر المستحق التالي: <strong>${escapeHtml(item.nextDueMonthLabel)}</strong>
  `;
  $('apm-rate').value = item.profile.annualRate ?? 25;
  $('apm-salvage').value = item.profile.salvageValue ?? 0;
  $('apm-purchase-date').value = item.purchaseDate || '';
  $('apm-enabled').checked = item.profile.enabled !== false;
  $('apm-notes').value = item.profile.notes || '';

  populateAccountSelect(
    $('apm-expense-acc'),
    state.snapshot.expenseAccounts || [],
    state.snapshot.allAccounts || [],
    item.profile.expenseAccountId
  );
  populateAccountSelect(
    $('apm-accum-acc'),
    state.snapshot.accumulatedAccounts || [],
    state.snapshot.allAccounts || [],
    item.profile.accumulatedAccountId
  );

  updateAssetModalLiveCalc();
  $('asset-profile-modal').hidden = false;
}

// ---------- RUN DEPRECIATION TAB (BATCH OR SINGLE CAR) ----------
function setRunMode(mode, triggerPreview = true) {
  if (mode === 'batch' && !hasPerm('runBatch')) return;
  if (mode === 'single' && !hasPerm('runSingle')) return;
  state.runMode = mode;
  $('btn-mode-batch').classList.toggle('active', mode === 'batch');
  $('btn-mode-single').classList.toggle('active', mode === 'single');
  $('field-single-asset').hidden = mode !== 'single';
  $('batch-selector-wrap').hidden = mode !== 'batch';

  if (mode === 'single' && state.snapshot?.depreciableItems?.length) {
    if (!state.singleAssetKey) {
      state.singleAssetKey = state.snapshot.depreciableItems[0].assetKey;
    }
    const it = state.snapshot.depreciableItems.find((x) => x.assetKey === state.singleAssetKey);
    if (it && it.nextDueMonthKey) {
      state.targetMonth = it.nextDueMonthKey;
      $('dep-target-month').value = state.targetMonth;
      $('dep-entry-date').value = it.nextDueEntryDate || '';
    }
  }
  if (triggerPreview) scheduleDepreciationPreview(true);
}

function syncDepreciationControlsFromSnapshot() {
  if (!state.snapshot) return;
  const months = state.snapshot.availableMonths || [];
  const monthSel = $('dep-target-month');
  monthSel.innerHTML = months
    .map(
      (m) =>
        `<option value="${escapeHtml(m.monthKey)}">${escapeHtml(m.label)} — ${m.dueCount} أصل مستحق (${fmtMoneyWithCur(m.dueTotal)})</option>`
    )
    .join('');

  if (!state.targetMonth || !months.some((m) => m.monthKey === state.targetMonth)) {
    state.targetMonth = state.snapshot.summary?.nextDueMonthKey || months[0]?.monthKey || '';
  }
  monthSel.value = state.targetMonth;

  const chosenMonth = months.find((m) => m.monthKey === state.targetMonth);
  if (chosenMonth?.entryDate) {
    $('dep-entry-date').value = chosenMonth.entryDate;
  }

  $('dep-calc-method').value = state.calcMethod;
  $('global-calc-method').value = state.calcMethod;

  // Populate single-car dropdown
  const singleSel = $('dep-single-asset');
  const items = state.snapshot.depreciableItems || [];
  singleSel.innerHTML = items
    .map(
      (it) =>
        `<option value="${escapeHtml(it.assetKey)}">${escapeHtml(it.name_ar)} — التالي: ${escapeHtml(it.nextDueMonthLabel)} (${fmtMoneyWithCur(it.nextDueAmount)})</option>`
    )
    .join('');
  if (!state.singleAssetKey && items.length) {
    state.singleAssetKey = items[0].assetKey;
  }
  singleSel.value = state.singleAssetKey;

  renderBatchAssetCheckboxes();
}

function renderBatchAssetCheckboxes() {
  const box = $('dep-asset-selector');
  const items = state.snapshot?.depreciableItems || [];
  const mk = state.targetMonth;

  if (!items.length) {
    box.innerHTML = `<div class="empty-state">لا توجد أصول قابلة للإهلاك.</div>`;
    return;
  }

  box.innerHTML = items
    .map((it) => {
      const alreadyDone = it.depreciatedMonths.includes(mk);
      const notPurchasedYet = (it.purchaseDate || '2000-01').slice(0, 7) > mk;
      const disabled = alreadyDone || notPurchasedYet || it.isFullyDepreciated;
      const checked = !disabled && state.selectedAssetKeys.has(it.assetKey) ? 'checked' : '';
      const statusHtml = alreadyDone
        ? `<span class="badge badge-success">تم الترحيل ✓</span>`
        : notPurchasedYet
        ? `<span class="badge badge-neutral">شراء ${escapeHtml(it.purchaseDate)}</span>`
        : `<span class="badge badge-warning num">${fmtMoneyWithCur(it.nextDueMonthKey === mk ? it.nextDueAmount : it.monthlyEstimate)}</span>`;

      return `
        <label class="asset-check-item ${alreadyDone ? 'already-done' : ''}">
          <div style="display:flex;align-items:center;gap:10px">
            <input type="checkbox" class="dep-asset-cb" value="${escapeHtml(it.assetKey)}" ${checked} ${disabled ? 'disabled' : ''}>
            <div>
              <div><strong>${escapeHtml(it.name_ar)}</strong></div>
              <div style="font-size:12px;color:#667b90">
                التكلفة: <span class="num">${fmtMoney(it.cost)}</span> •
                النسبة: <strong class="num">${it.profile.annualRate}%</strong> •
                المستحق التالي: <strong>${escapeHtml(it.nextDueMonthLabel)}</strong>
              </div>
            </div>
          </div>
          ${statusHtml}
        </label>
      `;
    })
    .join('');
}

function getDepreciationFormPayload() {
  return {
    mode: state.runMode,
    assetKey: state.runMode === 'single' ? state.singleAssetKey : undefined,
    selectedAssetKeys: state.runMode === 'batch' ? Array.from(state.selectedAssetKeys) : undefined,
    targetMonth: $('dep-target-month').value || state.targetMonth,
    entryDate: $('dep-entry-date').value,
    calcMethod: state.calcMethod,
    description: $('dep-description').value.trim(),
    createdBy: state.session?.name || '',
    createdByPhone: state.session?.phone || '',
  };
}

function scheduleDepreciationPreview(immediate = false) {
  clearTimeout(state.previewTimer);
  if (immediate) fetchDepreciationPreview();
  else state.previewTimer = setTimeout(fetchDepreciationPreview, 200);
}

async function fetchDepreciationPreview() {
  if (!state.snapshot) return;
  $('dep-preview-error').hidden = true;
  $('btn-execute-depreciation').disabled = true;

  try {
    const payload = getDepreciationFormPayload();
    const res = await apiFetch('/api/depreciation/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.currentPlan = res.plan;
    renderDepreciationPreview(res.plan);
  } catch (err) {
    $('dep-preview-error').textContent = err.message || 'تعذر احتساب الإهلاك.';
    $('dep-preview-error').hidden = false;
  }
}

function renderDepreciationPreview(plan) {
  const tbody = $('dep-breakdown-tbody');
  const deSummaryGrid = $('dep-de-summary-grid');
  const skipBox = $('dep-skipped-box');
  const execBtn = $('btn-execute-depreciation');

  if (!plan || !plan.lines || !plan.lines.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted-cell">لا توجد أصول مستحقة للترحيل في هذا الشهر بالخيارات المحددة.</td></tr>`;
    if (deSummaryGrid) deSummaryGrid.innerHTML = `<div class="empty-state" style="padding:12px">لا يوجد أمر إهلاك مستحق للترحيل.</div>`;
    execBtn.disabled = true;
  } else {
    tbody.innerHTML =
      plan.lines
        .map(
          (l) => `
        <tr>
          <td>
            <strong>${escapeHtml(l.assetName)}</strong>
            ${l.sku ? `<div style="font-size:11px;color:#667b90" class="num">${escapeHtml(l.sku)}</div>` : ''}
          </td>
          <td class="num">${fmtMoney(l.assetCost)}</td>
          <td class="num"><strong>${l.annualRate}%</strong></td>
          <td class="num">${l.activeDays}</td>
          <td class="num" style="color:#0f2942;font-weight:800">${fmtMoney(l.calculatedAmount)}</td>
          <td class="num" style="color:#146c43;font-weight:700">${fmtMoney(l.newNbv)}</td>
        </tr>`
        )
        .join('') +
      `<tr class="total-row">
        <td colspan="4">إجمالي الإهلاك المستحق (${escapeHtml(plan.period.periodLabel)} — ${plan.lines.length} أصل)</td>
        <td class="num" colspan="2">${fmtMoneyWithCur(plan.totalAmount)}</td>
      </tr>`;

    const g = plan.qoyodFormGuide || {};
    const isMonthlyGuide = (g.periodTypeLabel || 'شهري').includes('شهري');
    const guideYear = g.year || String(plan.period?.year || (g.fromDate || '').slice(0, 4));
    const guideMonth = g.monthName || (plan.period?.periodLabel || '').replace(/\s*\d{4}\s*/, '').trim();
    if (deSummaryGrid) {
      deSummaryGrid.innerHTML = `
        <div class="qoyod-guide-row"><div><span class="g-label">تصنيف الأصل</span><span class="g-val">${escapeHtml(g.classification || 'سيارات')}</span></div></div>
        <div class="qoyod-guide-row"><div><span class="g-label">اسم الأصل</span><span class="g-val">${escapeHtml(g.assetName || 'جميع الأصول')}</span></div></div>
        <div class="qoyod-guide-row"><div><span class="g-label">نوع فترة الإهلاك</span><span class="g-val">${escapeHtml(g.periodTypeLabel || 'شهري')}</span></div></div>
        <div class="qoyod-guide-row"><div><span class="g-label">الفترة</span><span class="g-val">${
          isMonthlyGuide
            ? `السنة: <span class="num">${escapeHtml(guideYear)}</span> • الشهر: <strong>${escapeHtml(guideMonth)}</strong>`
            : `<span class="num">${escapeHtml(g.fromDate || '')}</span> ← <span class="num">${escapeHtml(g.toDate || '')}</span>`
        }</span></div></div>
        <div class="qoyod-guide-row" style="background:#fdf6e7;border-color:#ecc97b"><div><span class="g-label">إجمالي الإهلاك المتوقع</span><span class="g-val num">${fmtMoneyWithCur(plan.totalAmount)}</span></div><span class="badge badge-success">شاشة إهلاك قيود DE</span></div>
      `;
    }

    const allowed = plan.runMode === 'single' ? hasPerm('runSingle') : hasPerm('runBatch');
    execBtn.disabled = !allowed || plan.totalAmount <= 0;
    execBtn.textContent =
      plan.runMode === 'single'
        ? `🚗 عرض ملخص الأمر وترحيل هذه السيارة (${fmtMoneyWithCur(plan.totalAmount)})`
        : `📦 عرض ملخص الأمر وترحيل ${plan.period.periodLabel} (${plan.lines.length} أصل — ${fmtMoneyWithCur(plan.totalAmount)})`;
  }

  if (plan?.skipped && plan.skipped.length) {
    skipBox.innerHTML =
      `<strong>ملاحظة (${plan.skipped.length} أصل مستبعد أو مُرحّل مسبقاً):</strong>` +
      `<ul style="margin:6px 0 0;padding-inline-start:18px">` +
      plan.skipped
        .slice(0, 6)
        .map((s) => `<li><strong>${escapeHtml(s.name)}</strong>: ${escapeHtml(s.reason)}</li>`)
        .join('') +
      (plan.skipped.length > 6 ? `<li>... و ${plan.skipped.length - 6} أصول أخرى</li>` : '') +
      `</ul>`;
    skipBox.hidden = false;
  } else {
    skipBox.hidden = true;
  }
}

// ---------- QOYOD NATIVE DEPRECIATION SCREEN ASSISTANT (NO MANUAL JE!) ----------
function getQoyodDepreciationUrl() {
  return state.bootstrap?.settings?.qoyodDepreciationUrl || 'https://app.qoyod.com/tenant/depreciations/new';
}

async function openConfirmModalForPayload(payload) {
  showToast('جاري تجهيز بيانات شاشة «إهلاك جديد» في قيود...', 1600);
  try {
    const res = await apiFetch('/api/depreciation/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const plan = res.plan;
    if (!plan || !plan.lines || !plan.lines.length || plan.totalAmount <= 0) {
      showToast('لا توجد أصول مستحقة للترحيل في هذه الفترة.');
      return;
    }

    state.pendingConfirmRequest = payload;
    state.pendingConfirmPlan = plan;

    const guide = plan.qoyodFormGuide || {
      classification: 'سيارات',
      assetName: plan.runMode === 'single' ? plan.lines[0].assetName : 'جميع الأصول',
      periodTypeLabel: 'شهري',
      fromDate: plan.period.fromDate,
      toDate: plan.period.toDate,
      expectedAmount: plan.totalAmount,
      currentAccumulatedBalances: [],
    };

    const isSingle = plan.runMode === 'single';
    $('confirm-run-title').textContent = isSingle
      ? `ملخص أمر الإهلاك (شاشة إهلاك قيود DE) — أصل منفرد`
      : `ملخص أمر الإهلاك (شاشة إهلاك قيود DE) — دفعة واحدة (${plan.lines.length} أصل)`;

    if ($('btn-open-qoyod-de-screen')) {
      $('btn-open-qoyod-de-screen').href = state.extensionDeUrl || getQoyodDepreciationUrl();
    }
    if ($('qoyod-de-ref')) $('qoyod-de-ref').value = '';
    $('qoyod-verify-feedback').hidden = true;
    $('ext-auto-panel').hidden = !state.extensionReady;
    if ($('ext-install-hint')) $('ext-install-hint').hidden = state.extensionReady;
    if ($('ext-saved-auth-bar') && $('ext-auth-form-box')) {
      if (!state.extensionReady) {
        $('ext-saved-auth-bar').hidden = true;
        $('ext-auth-form-box').hidden = true;
      } else if (state.hasSavedQoyodAuth) {
        $('ext-saved-auth-bar').hidden = false;
        $('ext-auth-form-box').hidden = true;
      } else {
        $('ext-saved-auth-bar').hidden = true;
        $('ext-auth-form-box').hidden = false;
      }
    }

    const autoBtn = $('btn-run-ext-auto');
    autoBtn.textContent = isSingle
      ? `⚡ تأكيد وترحيل هذه السيارة الآن (صامت بدون فتح قيود — ${fmtMoneyWithCur(plan.totalAmount)})`
      : `⚡ تأكيد وترحيل ${plan.lines.length} أصل الآن (صامت بدون فتح قيود — ${fmtMoneyWithCur(plan.totalAmount)})`;

    window.postMessage({ type: 'OFOQ_APP_PING' }, window.location.origin);

    const previewItemsHtml = plan.lines
      .slice(0, 6)
      .map(
        (l) => `<li><strong>${escapeHtml(l.assetName)}</strong> (${l.annualRate}% • ${l.activeDays} يوم): <strong class="num">${fmtMoneyWithCur(l.calculatedAmount)}</strong></li>`
      )
      .join('');
    const moreCount = Math.max(0, plan.lines.length - 6);

    const renderCopyRow = (label, value, copyVal = null, isLtr = false) => `
      <div class="qoyod-guide-row">
        <div>
          <span class="g-label">${escapeHtml(label)}</span>
          <span class="g-val ${isLtr ? 'num' : ''}">${escapeHtml(value)}</span>
        </div>
        ${copyVal !== null ? `<button type="button" class="btn-secondary btn-sm" data-copy-val="${escapeHtml(copyVal)}">نسخ</button>` : ''}
      </div>
    `;

    const isMonthlyGuide = (guide.periodTypeLabel || 'شهري').includes('شهري');
    const guideYear = guide.year || String(plan.period?.year || (guide.fromDate || '').slice(0, 4));
    const guideMonth = guide.monthName || (plan.period?.periodLabel || '').replace(/\s*\d{4}\s*/, '').trim();

    $('confirm-run-body').innerHTML = `
      <div class="qoyod-guide-grid">
        ${renderCopyRow('تصنيف الأصل في قيود', guide.classification, guide.classification)}
        ${renderCopyRow('اسم الأصل في قيود', guide.assetName, guide.assetName)}
        ${renderCopyRow('نوع فترة الإهلاك', guide.periodTypeLabel || 'شهري', null)}
        ${
          isMonthlyGuide
            ? `${renderCopyRow('الفترة — السنة', guideYear, guideYear, true)}
               ${renderCopyRow('الفترة — الشهر', guideMonth, guideMonth, false)}`
            : `${renderCopyRow('الفترة — من', guide.fromDate, guide.fromDate, true)}
               ${renderCopyRow('الفترة — إلى', guide.toDate, guide.toDate, true)}`
        }
        <div class="qoyod-guide-row" style="background:#fdf6e7;border-color:#ecc97b">
          <div>
            <span class="g-label">إجمالي قيمة الإهلاك المتوقعة (${escapeHtml(plan.period.periodLabel)})</span>
            <span class="g-val num" style="font-size:19px;color:#0f2942">${fmtMoneyWithCur(plan.totalAmount)}</span>
          </div>
          <span class="badge badge-success">شاشة DE فقط (بدون قيد يدوي)</span>
        </div>
      </div>

      <div style="font-size:12.5px;color:#3d5268;background:#f8fafc;border:1px solid #dce3ec;border-radius:10px;padding:9px 12px">
        <strong>الأصول المشمولة في هذا الأمر (${plan.lines.length}):</strong>
        <ul style="margin:5px 0 0;padding-inline-start:18px;line-height:1.65">
          ${previewItemsHtml}
          ${moreCount > 0 ? `<li>... و <strong>${moreCount}</strong> أصول أخرى مشمولة</li>` : ''}
        </ul>
      </div>
    `;
    $('confirm-run-modal').hidden = false;
  } catch (err) {
    showToast(err.message || 'تعذر تجهيز ملخص أمر الإهلاك.');
  }
}

async function executeDirectPostToQoyod() {
  if (!state.pendingConfirmRequest) return;
  const btn = $('btn-direct-post-now');
  const fb = $('qoyod-verify-feedback');
  btn.disabled = true;
  btn.textContent = '⏳ جاري الترحيل الفوري إلى قيود...';
  fb.hidden = true;

  try {
    const res = await apiFetch('/api/depreciation/run', {
      method: 'POST',
      body: JSON.stringify(state.pendingConfirmRequest),
    });

    $('confirm-run-modal').hidden = true;
    state.snapshot = res.snapshot;
    state.pendingConfirmRequest = null;
    state.pendingConfirmPlan = null;

    const stillHas = (state.snapshot.availableMonths || []).find(
      (m) => m.monthKey === state.targetMonth && m.dueCount > 0
    );
    if (!stillHas) {
      state.targetMonth = state.snapshot.summary?.nextDueMonthKey || state.targetMonth;
    }
    selectAllDueForMonth(state.targetMonth);

    renderSpotlight();
    renderKpis();
    renderAssetsList();
    syncDepreciationControlsFromSnapshot();
    renderRunsHistory();
    if (state.currentTab === 'depreciation') scheduleDepreciationPreview(true);

    const jeId = res.run?.qoyodJournalEntryId;
    showToast(
      jeId
        ? `✓ تم الترحيل بنجاح إلى قيود! رقم القيد: #${jeId} — تم تحديث الشهر المستحق التالي`
        : '✓ تم ترحيل الإهلاك إلى قيود بنجاح!',
      6000
    );
  } catch (err) {
    fb.className = 'alert-box alert-error';
    fb.textContent = err.message || 'تعذر تنفيذ الترحيل إلى قيود.';
    fb.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = '▶ تأكيد وترحيل الإهلاك الآن إلى قيود';
  }
}

async function executePendingDepreciationRun(fromAutoExt = false) {
  const plan = state.pendingConfirmPlan;
  if (!plan) return;
  const btn = $('btn-confirm-post-qoyod');
  const fb = $('qoyod-verify-feedback');
  btn.disabled = true;
  btn.textContent = 'جاري التحقق من أرصدة قيود...';
  if (!fromAutoExt) fb.hidden = true;

  const maxPasses = fromAutoExt ? 4 : 1;
  try {
    let res = null;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      if (pass > 0) {
        if (fb) {
          fb.className = 'alert-box alert-success';
          fb.textContent = `⏳ جاري تأكيد تحديث رصيد مجمع الإهلاك من قيود (${pass + 1}/${maxPasses})...`;
          fb.hidden = false;
        }
        await new Promise((r) => setTimeout(r, 2500));
      }

      res = await apiFetch('/api/depreciation/verify-qoyod', {
        method: 'POST',
        body: JSON.stringify({
          mode: plan.runMode,
          calcMethod: plan.calcMethod,
          periodKey: plan.period.periodKey,
          periodLabel: plan.period.periodLabel,
          fromDate: plan.period.fromDate,
          toDate: plan.period.toDate,
          entryDate: plan.period.entryDate,
          expectedAmount: plan.totalAmount,
          qoyodReference: $('qoyod-de-ref').value.trim(),
          beforeBalances: plan.qoyodFormGuide?.currentAccumulatedBalances || [],
          lines: plan.lines,
          debitAmounts: plan.debitAmounts,
          creditAmounts: plan.creditAmounts,
          createdBy: state.session?.name || '',
          createdByPhone: state.session?.phone || '',
        }),
      });

      if (res.detected) break;
    }

    if (res?.snapshot) {
      state.snapshot = res.snapshot;
      renderSpotlight();
      renderKpis();
      renderAssetsList();
      syncDepreciationControlsFromSnapshot();
      renderRunsHistory();
    }

    if (!res?.detected) {
      fb.className = 'alert-box alert-warning';
      fb.textContent = res?.message || 'لم يُرصد تغيير جديد في رصيد مجمع الإهلاك بعد.';
      fb.hidden = false;
      return;
    }

    $('confirm-run-modal').hidden = true;
    state.pendingConfirmRequest = null;
    state.pendingConfirmPlan = null;

    const stillHas = (state.snapshot.availableMonths || []).find(
      (m) => m.monthKey === state.targetMonth && m.dueCount > 0
    );
    if (!stillHas) {
      state.targetMonth = state.snapshot.summary?.nextDueMonthKey || state.targetMonth;
    }
    selectAllDueForMonth(state.targetMonth);
    renderSpotlight();
    renderKpis();
    renderAssetsList();
    syncDepreciationControlsFromSnapshot();
    renderRunsHistory();
    if (state.currentTab === 'depreciation') scheduleDepreciationPreview(true);

    showToast(res.message || 'تم التحقق ومزامنة الإهلاك الرسمي من قيود ✓', 5500);
  } catch (err) {
    fb.className = 'alert-box alert-error';
    fb.textContent = err.message || 'تعذر التحقق من أرصدة قيود.';
    fb.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = '↻ مزامنة الأرصدة من قيود';
  }
}

function renderRunsHistory() {
  const listEl = $('dep-runs-list');
  if (!state.snapshot) {
    listEl.innerHTML = '';
    return;
  }

  if (state.historyFilter === 'qoyod') {
    const qEntries = state.snapshot.qoyodDepreciationEntries || [];
    $('dep-runs-count').textContent = String(qEntries.length);
    if (!qEntries.length) {
      listEl.innerHTML = `<div class="empty-state">لا توجد قيود يومية إهلاك مسجلة في قيود حتى الآن.</div>`;
      return;
    }
    const byId = new Map((state.snapshot.allAccounts || []).map((a) => [a.id, a]));
    listEl.innerHTML = qEntries
      .map(
        (je) => `
      <div class="run-card">
        <div class="run-card-top">
          <strong>قيد قيود #${je.id}</strong>
          <strong class="num" style="color:#0f2942">${fmtMoneyWithCur(je.totalDebit)}</strong>
        </div>
        <div class="run-card-meta"><span>التاريخ: <strong class="num">${escapeHtml(je.date)}</strong></span></div>
        <div style="font-size:13px;margin-bottom:6px">${escapeHtml(je.description || '—')}</div>
        <div style="font-size:12px;color:#667b90">
          مدين: ${je.debitAmounts.map((d) => `${byId.get(d.accountId)?.name_ar || '#' + d.accountId} (${fmtMoney(d.amount)})`).join('، ')}<br>
          دائن: ${je.creditAmounts.map((c) => `${byId.get(c.accountId)?.name_ar || '#' + c.accountId} (${fmtMoney(c.amount)})`).join('، ')}
        </div>
      </div>`
      )
      .join('');
    return;
  }

  const runs = state.snapshot.recentRuns || [];
  $('dep-runs-count').textContent = String(runs.length);
  if (!runs.length) {
    listEl.innerHTML = `<div class="empty-state">لم يتم ترحيل قيود من التطبيق بعد. يمكنك الترحيل دفعة واحدة أو سيارة سيارة.</div>`;
    return;
  }

  listEl.innerHTML = runs
    .map(
      (r) => `
    <div class="run-card">
      <div class="run-card-top">
        <div>
          <strong>${escapeHtml(r.periodLabel || r.periodKey)}</strong>
          <span class="badge ${r.runMode === 'single' ? 'badge-info' : 'badge-warning'}" style="margin-inline-start:6px">
            ${r.runMode === 'single' ? 'سيارة واحدة' : `دفعة (${(r.lines || []).length} أصل)`}
          </span>
          <span class="badge ${r.mode === 'qoyod_native' || r.mode === 'live' ? 'badge-success' : 'badge-neutral'}" style="margin-inline-start:4px">
            ${r.mode === 'qoyod_native' ? `إهلاك قيود ${r.qoyodReference || 'DE'}` : r.mode === 'live' ? `قيود #${r.qoyodJournalEntryId || ''}` : 'تجريبي'}
          </span>
        </div>
        <strong class="num" style="color:#0f2942;font-size:15.5px">${fmtMoneyWithCur(r.totalAmount)}</strong>
      </div>
      <div class="run-card-meta">
        <span>التاريخ: <strong class="num">${escapeHtml(r.entryDate)}</strong></span>
        <span>بواسطة: <strong>${escapeHtml(r.createdBy || '—')}</strong></span>
        <span>${fmtDateTime(r.createdAt)}</span>
      </div>
      <div class="btn-row">
        <button type="button" class="btn-secondary btn-sm" data-open-run="${escapeHtml(r.id)}">التفاصيل وسند PDF</button>
      </div>
    </div>`
    )
    .join('');
}

function openRunDetailModal(runId) {
  const run = (state.snapshot?.recentRuns || []).find((r) => r.id === runId);
  if (!run) return;
  state.activeRunDetail = run;

  $('rdm-title').textContent = `سند تشغيل الإهلاك — ${run.periodLabel || run.periodKey}`;
  $('rdm-body').innerHTML = `
    <div class="connection-summary" style="margin-bottom:4px">
      <div><span class="summary-k">رقم القيد في قيود</span><strong class="num">#${run.qoyodJournalEntryId || '—'}</strong></div>
      <div><span class="summary-k">تاريخ القيد</span><strong class="num">${escapeHtml(run.entryDate)}</strong></div>
      <div><span class="summary-k">إجمالي القيد</span><strong class="num">${fmtMoneyWithCur(run.totalAmount)}</strong></div>
      <div><span class="summary-k">بواسطة</span><strong>${escapeHtml(run.createdBy || '—')}</strong></div>
    </div>
    <div style="font-size:13px"><strong>البيان:</strong> ${escapeHtml(run.description)}</div>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>الأصل / السيارة</th><th>التكلفة</th><th>النسبة</th><th>القسط المرحّل</th></tr></thead>
        <tbody>
          ${(run.lines || [])
            .map(
              (l) => `
            <tr>
              <td>${escapeHtml(l.assetName)}</td>
              <td class="num">${fmtMoney(l.assetCost)}</td>
              <td class="num">${l.annualRate}%</td>
              <td class="num"><strong>${fmtMoneyWithCur(l.calculatedAmount)}</strong></td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
  $('run-detail-modal').hidden = false;
}

// ---------- PDF REPORTS (NO BANK TABLE) ----------
function openPdfModal(title, filename, htmlBody) {
  $('pdf-modal-title').textContent = title;
  state.pdfFilename = filename;
  $('pdf-sheet').innerHTML = `
    <div class="pdf-head">
      <div class="pdf-head-brand">
        <img src="/icons/logo.png" alt="شعار ${escapeHtml(companyName())}">
        <div>
          <h2>${escapeHtml(companyName())}</h2>
          <p>${escapeHtml(companyNameEn())}</p>
        </div>
      </div>
      <div style="text-align:left;font-size:12px;color:#667b90">
        <div><strong>${escapeHtml(title)}</strong></div>
        <div class="num">${new Date().toISOString().slice(0, 10)}</div>
      </div>
    </div>
    ${htmlBody}
    <div style="margin-top:18px;padding-top:10px;border-top:1px solid #dce3ec;display:flex;justify-content:space-between;font-size:11.5px;color:#667b90">
      <span>أُصدر بواسطة: ${escapeHtml(state.session?.name || '—')}</span>
      <span>كشف الأصول القابلة للإهلاك — ${escapeHtml(companyName())}</span>
    </div>
  `;
  $('pdf-modal').hidden = false;
}

function exportFixedAssetsPdf() {
  if (!state.snapshot) return;
  const s = state.snapshot.summary;
  const items = state.snapshot.depreciableItems || [];

  const body = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px">
      <div style="border:1px solid #dce3ec;border-radius:8px;padding:8px;background:#f8fafc">
        <div style="font-size:11px;color:#667b90">إجمالي التكلفة</div>
        <strong class="num" style="font-size:14px">${fmtMoneyWithCur(s.totalCost)}</strong>
      </div>
      <div style="border:1px solid #dce3ec;border-radius:8px;padding:8px;background:#f8fafc">
        <div style="font-size:11px;color:#667b90">مجمع الإهلاك</div>
        <strong class="num" style="font-size:14px">${fmtMoneyWithCur(s.totalAccumulated)}</strong>
      </div>
      <div style="border:1px solid #a6d8be;border-radius:8px;padding:8px;background:#e8f5ee">
        <div style="font-size:11px;color:#146c43">صافي القيمة الدفترية</div>
        <strong class="num" style="font-size:14px;color:#146c43">${fmtMoneyWithCur(s.totalNetBookValue)}</strong>
      </div>
      <div style="border:1px solid #ecc97b;border-radius:8px;padding:8px;background:#fdf6e7">
        <div style="font-size:11px;color:#9a6700">المفترض لـ ${escapeHtml(s.nextDueMonthLabel)}</div>
        <strong class="num" style="font-size:14px;color:#0f2942">${fmtMoneyWithCur(s.nextDueTotalAmount)}</strong>
      </div>
    </div>

    <table class="data-table" style="font-size:11.5px">
      <thead>
        <tr>
          <th>#</th>
          <th>الأصل / السيارة</th>
          <th>تاريخ الشراء</th>
          <th>التكلفة</th>
          <th>المجمع</th>
          <th>صافي القيمة</th>
          <th>الشهر المفترض</th>
          <th>قسط الشهر</th>
        </tr>
      </thead>
      <tbody>
        ${items
          .map(
            (it, i) => `
          <tr>
            <td class="num">${i + 1}</td>
            <td><strong>${escapeHtml(it.name_ar)}</strong></td>
            <td class="num">${escapeHtml(it.purchaseDate)}</td>
            <td class="num">${fmtMoney(it.cost)}</td>
            <td class="num">${fmtMoney(it.accumulatedDepreciation)}</td>
            <td class="num">${fmtMoney(it.netBookValue)}</td>
            <td>${escapeHtml(it.nextDueMonthLabel)}</td>
            <td class="num"><strong>${fmtMoney(it.nextDueAmount)}</strong></td>
          </tr>`
          )
          .join('')}
        <tr class="total-row">
          <td colspan="3">الإجمالي (${items.length} أصل)</td>
          <td class="num">${fmtMoney(s.totalCost)}</td>
          <td class="num">${fmtMoney(s.totalAccumulated)}</td>
          <td class="num">${fmtMoney(s.totalNetBookValue)}</td>
          <td>${escapeHtml(s.nextDueMonthLabel)}</td>
          <td class="num">${fmtMoneyWithCur(s.nextDueTotalAmount)}</td>
        </tr>
      </tbody>
    </table>
  `;
  openPdfModal('كشف الأصول القابلة للإهلاك والإهلاك الشهري المفترض', `كشف-الأصول-أفق-البناء-${new Date().toISOString().slice(0, 10)}.pdf`, body);
}

function exportRunVoucherPdf(run) {
  const body = `
    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:14px;font-size:13px">
      <div><strong>الفترة:</strong> ${escapeHtml(run.periodLabel || run.periodKey)}</div>
      <div><strong>تاريخ القيد:</strong> <span class="num">${escapeHtml(run.entryDate)}</span></div>
      <div><strong>رقم القيد في قيود:</strong> <span class="num">#${run.qoyodJournalEntryId || '—'}</span></div>
      <div><strong>إجمالي قسط الإهلاك:</strong> <strong class="num">${fmtMoneyWithCur(run.totalAmount)}</strong></div>
    </div>
    <div style="margin-bottom:12px;font-size:13px"><strong>البيان:</strong> ${escapeHtml(run.description)}</div>
    <table class="data-table" style="margin-bottom:14px">
      <thead><tr><th>الأصل / السيارة</th><th>التكلفة</th><th>النسبة</th><th>القسط المرحّل</th><th>صافي بعد الإهلاك</th></tr></thead>
      <tbody>
        ${(run.lines || [])
          .map(
            (l) => `
          <tr>
            <td>${escapeHtml(l.assetName)}</td>
            <td class="num">${fmtMoney(l.assetCost)}</td>
            <td class="num">${l.annualRate}%</td>
            <td class="num"><strong>${fmtMoney(l.calculatedAmount)}</strong></td>
            <td class="num">${fmtMoney(l.newNbv)}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>
    <table class="data-table">
      <thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th></tr></thead>
      <tbody>
        ${(run.debitAmounts || [])
          .map((d) => `<tr><td>${escapeHtml(d.code)} — ${escapeHtml(d.name)}</td><td class="num"><strong>${fmtMoney(d.amount)}</strong></td><td class="num">—</td></tr>`)
          .join('')}
        ${(run.creditAmounts || [])
          .map((c) => `<tr><td>${escapeHtml(c.code)} — ${escapeHtml(c.name)}</td><td class="num">—</td><td class="num"><strong>${fmtMoney(c.amount)}</strong></td></tr>`)
          .join('')}
        <tr class="total-row">
          <td>الإجمالي</td>
          <td class="num">${fmtMoneyWithCur(run.totalAmount)}</td>
          <td class="num">${fmtMoneyWithCur(run.totalAmount)}</td>
        </tr>
      </tbody>
    </table>
  `;
  openPdfModal('سند قيد إهلاك أصول ثابتة', `قيد-إهلاك-${run.periodKey || run.entryDate}.pdf`, body);
}

// ---------- ADMIN USERS ----------
function renderAdminPermsCheckboxes(selectedPerms = null) {
  const defaults = selectedPerms || {
    assets: true,
    runBatch: true,
    runSingle: true,
    editRates: false,
    settings: false,
    admin: false,
  };
  $('admin-perms-grid').innerHTML = PERM_LABELS.map(
    (p) => `
    <label class="perm-item">
      <input type="checkbox" name="adminPerm" value="${p.key}" ${defaults[p.key] ? 'checked' : ''}>
      <span>${escapeHtml(p.label)}</span>
    </label>
  `
  ).join('');
}

async function syncUsersFromServer() {
  try {
    const res = await apiFetch('/api/users');
    if (Array.isArray(res.users)) saveManagedUsers(res.users);
  } catch {}
  renderAdminUsersList();
}

async function pushUsersToServer(users, revokedPhone = null) {
  try {
    await apiFetch('/api/users', {
      method: 'PUT',
      body: JSON.stringify({ users, revokedPhone }),
    });
  } catch {
    showToast('تم الحفظ محلياً (تعذر المزامنة السحابية الآن)');
  }
}

function renderAdminUsersList() {
  const list = getManagedUsers();
  $('admin-users-count').textContent = String(list.length);
  const el = $('admin-users-list');
  if (!list.length) {
    el.innerHTML = `<div class="empty-state">لا يوجد مستخدمون إضافيون بعد. أضف مستخدماً بالأعلى وحدد له صلاحية الترحيل دفعة واحدة أو سيارة سيارة.</div>`;
    return;
  }

  el.innerHTML = list
    .map((u) => {
      const enabledLabels = PERM_LABELS.filter((p) => u.mask & p.bit).map((p) => p.label);
      const waUrl = buildUserCodeWhatsAppUrl(u, companyName());
      return `
        <div class="user-card">
          <div class="user-card-head">
            <div>
              <strong>${escapeHtml(u.name)}</strong>
              <span class="num" style="color:#667b90;margin-inline-start:6px">${escapeHtml(u.phone)}</span>
            </div>
            <span class="badge ${u.active !== false ? 'badge-success' : 'badge-danger'}">
              ${u.active !== false ? 'مفعّل' : 'موقوف'}
            </span>
          </div>
          <div style="margin-bottom:8px"><span class="code-pill num">${escapeHtml(u.code)}</span></div>
          <div style="font-size:12px;color:#667b90;margin-bottom:10px">الصلاحيات: ${enabledLabels.map(escapeHtml).join(' • ') || '—'}</div>
          <div class="btn-row">
            <a class="btn-primary btn-sm" style="text-decoration:none" href="${waUrl}" target="_blank" rel="noopener">إرسال الكود واتساب</a>
            <button type="button" class="btn-secondary btn-sm" data-copy-code="${escapeHtml(u.code)}">نسخ الكود</button>
            <button type="button" class="btn-secondary btn-sm" data-edit-user="${escapeHtml(u.phone)}">تعديل</button>
            <button type="button" class="btn-secondary btn-sm" data-toggle-user="${escapeHtml(u.phone)}">${u.active !== false ? 'إيقاف' : 'تفعيل'}</button>
            <button type="button" class="btn-danger btn-sm" data-delete-user="${escapeHtml(u.phone)}">حذف</button>
          </div>
        </div>
      `;
    })
    .join('');
}

// ---------- SHARE & INSTALL APP MODAL ----------
const DEFAULT_CLOUD_ORIGIN = 'https://ofoq-qoyod-assets.vercel.app';

function getShareBaseOrigin() {
  const origin = window.location.origin || '';
  if (origin.startsWith('https://') && !origin.includes('localhost') && !origin.includes('127.0.0.1')) {
    return origin.replace(/\/+$/, '');
  }
  return DEFAULT_CLOUD_ORIGIN;
}

function getShareUrls() {
  const base = getShareBaseOrigin();
  return {
    appUrl: `${base}/`,
    installUrl: `${base}/install.html`,
    apkUrl: `${base}/download/ofoq-assets-qoyod.apk`,
  };
}

function buildShareMessageText() {
  const { appUrl, installUrl, apkUrl } = getShareUrls();
  return [
    `*تطبيق ${companyName()} — كشف الأصول القابلة للإهلاك وتشغيل الإهلاك*`,
    '',
    '📲 *صفحة التثبيت السريع (لأندرويد وآيفون وكمبيوتر):*',
    installUrl,
    '',
    '📱 *تحميل تطبيق الأندرويد مباشرة (APK):*',
    apkUrl,
    '',
    '🌐 *رابط فتح التطبيق مباشرة:*',
    appUrl,
    '',
    'بعد التثبيت افتح التطبيق وأدخل اسمك ورقم تليفونك وكود التفعيل للدخول.',
  ].join('\n');
}

function openShareModal() {
  const { installUrl, apkUrl } = getShareUrls();
  $('share-company-title').textContent = `${companyName()} — الأصول والإهلاك`;
  $('share-install-url').value = installUrl;
  $('share-apk-url').value = apkUrl;
  $('btn-download-apk-direct').href = apkUrl;
  $('share-qr-img').src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=6&data=${encodeURIComponent(installUrl)}`;
  $('btn-install-pwa').hidden = !state.deferredInstallPrompt;
  $('share-modal').hidden = false;
}

function downloadPcUrlShortcut() {
  const { appUrl } = getShareUrls();
  const content = `[InternetShortcut]\r\nURL=${appUrl}\r\n`;
  const blob = new Blob([content], { type: 'application/internet-shortcut;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'أفق-البناء-الأصول-والإهلاك.url';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
  showToast('تم تنزيل اختصار الكمبيوتر (.url) ✓');
}

// ---------- EVENT BINDING ----------
function bindEvents() {
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('login-error');
    errBox.hidden = true;

    const name = $('login-name').value.trim();
    const phone = normalizePhone($('login-phone').value);
    const code = $('login-code').value.trim();

    const verified = verifyActivationCode(phone, code, name);
    if (!verified.valid) {
      errBox.textContent = verified.error;
      errBox.hidden = false;
      return;
    }

    if (!verified.isSuperAdmin) {
      try {
        const q = new URLSearchParams({ phone, name });
        const chk = await apiFetch(`/api/users/check?${q.toString()}`);
        if (chk.active === false) {
          errBox.textContent = chk.reason || 'هذا الحساب موقوف أو محذوف.';
          errBox.hidden = false;
          return;
        }
        if (chk.found && chk.nameMatches === false) {
          errBox.textContent = 'الاسم المدخل غير مطابق للحساب المسجّل برقم التليفون هذا.';
          errBox.hidden = false;
          return;
        }
      } catch {}
    }

    const session = {
      name: verified.boundName || name,
      phone,
      mask: verified.mask,
      permissions: verified.permissions,
      loggedInAt: new Date().toISOString(),
    };
    saveSession(session);
    state.session = session;
    await enterApp();
  });

  $('btn-request-code-wa').addEventListener('click', () => {
    window.open(buildRequestCodeWhatsAppUrl($('login-name').value, $('login-phone').value), '_blank', 'noopener');
  });

  $('btn-logout').addEventListener('click', () => forceLogout(''));

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-go-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.goTab));
  });

  $('btn-sync-accounts').addEventListener('click', () => loadFixedAssets(true));
  $('btn-open-share').addEventListener('click', openShareModal);

  $('btn-copy-install-url').addEventListener('click', async () => {
    const url = $('share-install-url').value;
    try {
      await navigator.clipboard.writeText(url);
      showToast('تم نسخ رابط التثبيت ✓');
    } catch {
      showToast(url);
    }
  });

  $('btn-copy-apk-url').addEventListener('click', async () => {
    const url = $('share-apk-url').value;
    try {
      await navigator.clipboard.writeText(url);
      showToast('تم نسخ رابط ملف الأندرويد APK ✓');
    } catch {
      showToast(url);
    }
  });

  $('btn-share-whatsapp').addEventListener('click', () => {
    const text = buildShareMessageText();
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  });

  $('btn-share-native').addEventListener('click', async () => {
    const { installUrl } = getShareUrls();
    const text = buildShareMessageText();
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${companyName()} — الأصول والإهلاك`,
          text,
          url: installUrl,
        });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('تم نسخ رسالة التثبيت والروابط — الصقها في أي تطبيق للمشاركة ✓');
    } catch {
      window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    }
  });

  $('btn-download-pc-shortcut').addEventListener('click', downloadPcUrlShortcut);

  $('btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    try {
      const choice = await state.deferredInstallPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        showToast('جاري تثبيت أيقونة التطبيق على جهازك ✓');
      }
    } catch {}
    state.deferredInstallPrompt = null;
    $('btn-install-pwa').hidden = true;
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    const btn = $('btn-install-pwa');
    if (btn) btn.hidden = false;
  });

  $('btn-refresh-assets').addEventListener('click', () => loadFixedAssets(true));
  $('btn-export-assets-pdf').addEventListener('click', exportFixedAssetsPdf);

  // Quick Batch Post from Spotlight Banner
  $('btn-quick-batch-post').addEventListener('click', () => {
    if (!hasPerm('runBatch') || !state.snapshot) return;
    const mk = state.snapshot.summary?.nextDueMonthKey;
    const dueKeys = (state.snapshot.depreciableItems || [])
      .filter((it) => it.nextDueMonthKey === mk && it.profile.enabled && !it.isFullyDepreciated)
      .map((it) => it.assetKey);

    openConfirmModalForPayload({
      mode: 'batch',
      targetMonth: mk,
      selectedAssetKeys: dueKeys,
      entryDate: state.snapshot.summary?.nextDueEntryDate,
      calcMethod: state.calcMethod,
      createdBy: state.session?.name || '',
      createdByPhone: state.session?.phone || '',
    });
  });

  // Global & Depreciation Calculation Method Sync
  const handleMethodChange = (val) => {
    state.calcMethod = val === 'equal_12' ? 'equal_12' : 'actual_days';
    $('global-calc-method').value = state.calcMethod;
    $('dep-calc-method').value = state.calcMethod;
    loadFixedAssets(false);
  };
  $('global-calc-method').addEventListener('change', (e) => handleMethodChange(e.target.value));
  $('dep-calc-method').addEventListener('change', (e) => handleMethodChange(e.target.value));

  $('assets-filter-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.assetsFilter = chip.dataset.filter;
    $('assets-filter-chips')
      .querySelectorAll('.chip')
      .forEach((c) => c.classList.toggle('active', c === chip));
    renderAssetsList();
  });

  $('assets-search').addEventListener('input', (e) => {
    state.assetsSearch = e.target.value;
    renderAssetsList();
  });

  // Per-car actions right inside the Depreciable Assets Statement!
  $('assets-list').addEventListener('click', (e) => {
    const postBtn = e.target.closest('[data-post-single]');
    if (postBtn) {
      if (!hasPerm('runSingle')) {
        showToast('ليس لديك صلاحية ترحيل الإهلاك سيارة سيارة.');
        return;
      }
      const key = postBtn.dataset.postSingle;
      const it = state.snapshot?.depreciableItems?.find((x) => x.assetKey === key);
      if (!it || !it.nextDueMonthKey) return;
      openConfirmModalForPayload({
        mode: 'single',
        assetKey: key,
        targetMonth: it.nextDueMonthKey,
        entryDate: it.nextDueEntryDate,
        calcMethod: state.calcMethod,
        createdBy: state.session?.name || '',
        createdByPhone: state.session?.phone || '',
      });
      return;
    }

    const editBtn = e.target.closest('[data-edit-item]');
    if (editBtn) {
      openAssetProfileModal(editBtn.dataset.editItem);
    }
  });

  // Edit Asset Profile Modal
  $('apm-rate').addEventListener('input', updateAssetModalLiveCalc);
  $('apm-salvage').addEventListener('input', updateAssetModalLiveCalc);

  $('asset-profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const profile = {
      assetKey: $('apm-asset-key').value,
      accountId: Number($('apm-account-id').value) || null,
      annualRate: Number($('apm-rate').value),
      salvageValue: Number($('apm-salvage').value) || 0,
      purchaseDate: $('apm-purchase-date').value || undefined,
      expenseAccountId: Number($('apm-expense-acc').value) || null,
      accumulatedAccountId: Number($('apm-accum-acc').value) || null,
      enabled: $('apm-enabled').checked,
      notes: $('apm-notes').value.trim(),
    };
    try {
      const res = await apiFetch('/api/fixed-assets/profiles', {
        method: 'PUT',
        body: JSON.stringify({ profile, calcMethod: state.calcMethod, updatedBy: state.session?.name || '' }),
      });
      state.snapshot = res.snapshot;
      $('asset-profile-modal').hidden = true;
      renderSpotlight();
      renderKpis();
      renderAssetsList();
      syncDepreciationControlsFromSnapshot();
      showToast('تم حفظ إعدادات الإهلاك وتحديث الحسبة بنجاح ✓');
    } catch (err) {
      showToast(err.message || 'تعذر حفظ الإعدادات');
    }
  });

  // Tab 2 Run Mode Switcher (Batch vs Single)
  $('btn-mode-batch').addEventListener('click', () => setRunMode('batch', true));
  $('btn-mode-single').addEventListener('click', () => setRunMode('single', true));

  $('dep-target-month').addEventListener('change', (e) => {
    state.targetMonth = e.target.value;
    const chosen = (state.snapshot?.availableMonths || []).find((m) => m.monthKey === state.targetMonth);
    if (chosen?.entryDate) $('dep-entry-date').value = chosen.entryDate;
    selectAllDueForMonth(state.targetMonth);
    renderBatchAssetCheckboxes();
    scheduleDepreciationPreview(true);
  });

  $('dep-single-asset').addEventListener('change', (e) => {
    state.singleAssetKey = e.target.value;
    const it = state.snapshot?.depreciableItems?.find((x) => x.assetKey === state.singleAssetKey);
    if (it && it.nextDueMonthKey) {
      state.targetMonth = it.nextDueMonthKey;
      $('dep-target-month').value = state.targetMonth;
      $('dep-entry-date').value = it.nextDueEntryDate || '';
    }
    scheduleDepreciationPreview(true);
  });

  $('dep-entry-date').addEventListener('input', () => scheduleDepreciationPreview(false));
  $('dep-description').addEventListener('input', () => scheduleDepreciationPreview(false));

  $('btn-select-all-due').addEventListener('click', () => {
    selectAllDueForMonth(state.targetMonth);
    renderBatchAssetCheckboxes();
    scheduleDepreciationPreview(true);
  });
  $('btn-clear-all-due').addEventListener('click', () => {
    state.selectedAssetKeys.clear();
    renderBatchAssetCheckboxes();
    scheduleDepreciationPreview(true);
  });

  $('dep-asset-selector').addEventListener('change', (e) => {
    const cb = e.target.closest('.dep-asset-cb');
    if (!cb) return;
    if (cb.checked) state.selectedAssetKeys.add(cb.value);
    else state.selectedAssetKeys.delete(cb.value);
    scheduleDepreciationPreview(true);
  });

  $('btn-recalc-preview').addEventListener('click', () => fetchDepreciationPreview());
  $('btn-execute-depreciation').addEventListener('click', () => {
    openConfirmModalForPayload(getDepreciationFormPayload());
  });
  $('btn-confirm-post-qoyod').addEventListener('click', executePendingDepreciationRun);

  if ($('ext-status-badge')) {
    $('ext-status-badge').addEventListener('click', () => {
      window.postMessage({ type: 'OFOQ_APP_PING' }, window.location.origin);
      if (state.extensionReady) {
        showToast('🟢 إضافة الترحيل الأوتوماتيك في قيود متصلة وتعمل بنجاح ✓');
      } else {
        showToast('الإضافة غير متصلة بهذه النافذة: حدّث الإضافة في chrome://extensions ثم اضغط F5 في نفس متصفح Chrome', 5500);
      }
    });
  }

  $('btn-run-ext-auto').addEventListener('click', () => {
    const plan = state.pendingConfirmPlan;
    if (!plan) return;
    const fb = $('qoyod-verify-feedback');
    if (!state.extensionReady) {
      window.postMessage({ type: 'OFOQ_APP_PING' }, window.location.origin);
      fb.className = 'alert-box alert-error';
      fb.innerHTML =
        'إضافة Chrome غير متصلة بهذه النافذة بعد! افتح <code>chrome://extensions</code> ← اضغط زر التحديث <strong>↻</strong> على إضافة <strong>أفق البناء</strong> ← ثم أعد تحميل هذه الصفحة (<code>F5</code>) في نفس متصفح Chrome المفتوح فيه قيود.';
      fb.hidden = false;
      return;
    }
    const guide = plan.qoyodFormGuide || {};
    const firstLine = (plan.lines || [])[0] || {};
    fb.className = 'alert-box alert-success';
    fb.textContent = '⚡ جاري تشغيل الترحيل الأوتوماتيك في شاشة «إهلاك جديد (DE)» بقيود...';
    fb.hidden = false;

    window.postMessage(
      {
        type: 'OFOQ_APP_START_DE_JOB',
        job: {
          runMode: plan.runMode,
          calcMethod: plan.calcMethod,
          classification: guide.classification || 'سيارات',
          assetName: guide.assetName || 'جميع الأصول',
          assetNameEn: plan.runMode === 'single' ? firstLine.assetNameEn || '' : '',
          sku: plan.runMode === 'single' ? firstLine.sku || '' : '',
          productId: plan.runMode === 'single' ? firstLine.qoyodProductId || null : null,
          periodTypeLabel: guide.periodTypeLabel || 'شهري',
          fromDate: guide.fromDate || plan.period.fromDate,
          toDate: guide.toDate || plan.period.toDate,
          expectedAmount: plan.totalAmount,
          autoSave: true,
          qoyodUrl: state.extensionDeUrl || getQoyodDepreciationUrl(),
        },
      },
      window.location.origin
    );

    clearTimeout(state._extAckTimer);
    state._extAckTimer = setTimeout(() => {
      fb.className = 'alert-box alert-error';
      fb.innerHTML =
        'لم تستجب الإضافة خلال ثانيتين (يحدث ذلك بعد تحديث الإضافة قبل عمل F5). اضغط <strong>F5</strong> لإعادة تحميل الصفحة ثم أعد الضغط.';
      fb.hidden = false;
    }, 2500);
  });

  if ($('btn-toggle-auth-form')) {
    $('btn-toggle-auth-form').addEventListener('click', () => {
      const box = $('ext-auth-form-box');
      if (box) box.hidden = !box.hidden;
    });
  }

  if ($('btn-save-ext-auth')) {
    $('btn-save-ext-auth').addEventListener('click', () => {
      const email = $('ext-qoyod-email')?.value.trim() || '';
      const password = $('ext-qoyod-pass')?.value || '';
      if (!email || !password) {
        showToast('أدخل البريد الإلكتروني وكلمة المرور في قيود لحفظ الدخول التلقائي.');
        return;
      }
      window.postMessage({ type: 'OFOQ_APP_SAVE_QOYOD_AUTH', email, password }, window.location.origin);
    });
  }

  // Listen to Chrome Extension Bridge messages
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'OFOQ_EXT_READY') {
      state.extensionReady = true;
      state.extensionVersion = data.version || '';
      state.hasSavedQoyodAuth = Boolean(data.hasSavedAuth);
      state.savedQoyodEmail = data.savedEmail || '';
      if (data.qoyodDeUrl) state.extensionDeUrl = data.qoyodDeUrl;
      if ($('ext-status-badge')) {
        $('ext-status-badge').textContent = `جسر DE v${data.version || '1'}`;
        $('ext-status-badge').className = 'status-pill status-live';
      }
      if ($('ext-auto-panel')) {
        $('ext-auto-panel').hidden = false;
        $('ext-auto-panel').innerHTML = `<strong>🟢 إضافة الترحيل الأوتوماتيك في قيود (DE) متصلة وجاهزة! (الإصدار v${escapeHtml(data.version || '1')})</strong>`;
      }
      if ($('ext-install-hint')) $('ext-install-hint').hidden = true;
      if ($('ext-saved-auth-bar') && $('ext-auth-form-box')) {
        if (data.hasSavedAuth) {
          $('ext-saved-auth-bar').hidden = false;
          $('ext-saved-auth-text').textContent = `🔐 الدخول التلقائي الدائم لقيود مفعّل (${data.savedEmail})`;
          $('ext-auth-form-box').hidden = true;
          if ($('ext-qoyod-email')) $('ext-qoyod-email').value = data.savedEmail || '';
        } else {
          $('ext-saved-auth-bar').hidden = true;
          $('ext-auth-form-box').hidden = false;
        }
      }
      return;
    }

    if (data.type === 'OFOQ_EXT_AUTH_SAVED') {
      if (data.ok) {
        if ($('ext-qoyod-pass')) $('ext-qoyod-pass').value = '';
        showToast('تم حفظ بيانات دخول قيود محلياً في المتصفح للدخول التلقائي الدائم ✓', 4000);
      } else {
        showToast(data.error || 'تعذر حفظ بيانات الدخول التلقائي.');
      }
      return;
    }

    if (data.type === 'OFOQ_EXT_JOB_STARTED') {
      clearTimeout(state._extAckTimer);
      const fb = $('qoyod-verify-feedback');
      if (!data.ok) {
        if (fb) {
          fb.className = 'alert-box alert-error';
          fb.textContent = `تعذر تشغيل الإضافة: ${data.error || 'أعد تحميل الصفحة (F5) وجرب مرة أخرى.'}`;
          fb.hidden = false;
        }
      } else if (fb) {
        fb.className = 'alert-box alert-success';
        fb.textContent = '⚡ جاري تنفيذ الإهلاك في الخلفية خطوة بخطوة (بدون إظهار شاشة قيود)...';
        fb.hidden = false;
      }
      return;
    }

    if (data.type === 'OFOQ_EXT_JOB_PROGRESS') {
      const fb = $('qoyod-verify-feedback');
      if (fb) {
        fb.className = 'alert-box alert-success';
        fb.textContent = `⚡ ${data.message || 'جاري التنفيذ في الخلفية...'}`;
        fb.hidden = false;
      }
      return;
    }

    if (data.type === 'OFOQ_EXT_JOB_DONE') {
      const r = data.result || {};
      const fb = $('qoyod-verify-feedback');
      if (r.ok) {
        if (r.qoyodRef && $('qoyod-de-ref')) $('qoyod-de-ref').value = r.qoyodRef;
        if (fb) {
          fb.className = 'alert-box alert-success';
          fb.textContent = r.message || '✅ تم الحفظ في شاشة قيود! جاري تأكيد زيادة مجمع الإهلاك والمصروف...';
          fb.hidden = false;
        }
        showToast(r.message || 'تم الحفظ في قيود! جاري مزامنة الأرصدة...', 4500);
        setTimeout(() => {
          if (state.pendingConfirmPlan) executePendingDepreciationRun(true);
          else loadFixedAssets(true);
        }, 2000);
      } else if (fb && !r.cancelled) {
        fb.className = 'alert-box alert-warning';
        fb.textContent = r.message || 'تعذر إكمال الترحيل التلقائي.';
        fb.hidden = false;
      }
    }
  });

  $('confirm-run-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy-val]');
    if (!btn) return;
    try {
      await navigator.clipboard.writeText(btn.dataset.copyVal);
      showToast(`تم نسخ: ${btn.dataset.copyVal} ✓`);
    } catch {
      showToast(btn.dataset.copyVal);
    }
  });

  if ($('btn-copy-qoyod-guide')) {
    $('btn-copy-qoyod-guide').addEventListener('click', async () => {
      const g = state.pendingConfirmPlan?.qoyodFormGuide;
      if (!g) return;
      const text = [
        `تصنيف الأصل: ${g.classification}`,
        `اسم الأصل: ${g.assetName}`,
        `نوع فترة الإهلاك: ${g.periodTypeLabel}`,
        `من: ${g.fromDate}`,
        `إلى: ${g.toDate}`,
        `القيمة المتوقعة: ${fmtMoneyWithCur(g.expectedAmount)}`,
      ].join('\n');
      try {
        await navigator.clipboard.writeText(text);
        showToast('تم نسخ ملخص بيانات شاشة قيود ✓');
      } catch {
        showToast('تعذر النسخ التلقائي');
      }
    });
  }

  $('history-filter-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.historyFilter = chip.dataset.hfilter;
    $('history-filter-chips')
      .querySelectorAll('.chip')
      .forEach((c) => c.classList.toggle('active', c === chip));
    renderRunsHistory();
  });

  $('dep-runs-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-run]');
    if (btn) openRunDetailModal(btn.dataset.openRun);
  });

  $('btn-rdm-pdf').addEventListener('click', () => {
    if (state.activeRunDetail) {
      $('run-detail-modal').hidden = true;
      exportRunVoucherPdf(state.activeRunDetail);
    }
  });

  // PDF Actions
  $('btn-pdf-print').addEventListener('click', () => window.print());
  $('btn-pdf-download').addEventListener('click', async () => {
    const sheet = $('pdf-sheet');
    if (window.html2pdf) {
      showToast('جاري تجهيز ملف PDF...');
      await window
        .html2pdf()
        .set({
          margin: 8,
          filename: state.pdfFilename,
          image: { type: 'jpeg', quality: 0.98 },
          html2canvas: { scale: 2, useCORS: true },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        })
        .from(sheet)
        .save();
    } else {
      window.print();
    }
  });

  // Settings
  $('btn-test-qoyod').addEventListener('click', async () => {
    const fb = $('settings-feedback');
    fb.hidden = true;
    try {
      const res = await apiFetch('/api/settings/test', {
        method: 'POST',
        body: JSON.stringify({
          apiKey: $('set-api-key').value.trim() || undefined,
          apiBase: $('set-api-base').value.trim(),
        }),
      });
      fb.className = 'alert-box alert-success field-full';
      fb.textContent = `${res.message} (أصول: ${res.counts?.fixedAssetsPage1 ?? 0} | مجمع: ${res.counts?.accumulatedPage1 ?? 0} | مصروف: ${res.counts?.expensePage1 ?? 0})`;
      fb.hidden = false;
      await loadBootstrap();
      await loadFixedAssets(true);
    } catch (err) {
      fb.className = 'alert-box alert-error field-full';
      fb.textContent = err.message || 'فشل الاتصال بقيود.';
      fb.hidden = false;
    }
  });

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = $('settings-feedback');
    fb.hidden = true;
    try {
      await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          apiKey: $('set-api-key').value.trim() || undefined,
          apiBase: $('set-api-base').value.trim(),
          qoyodDepreciationUrl: $('set-qoyod-dep-url')?.value.trim() || undefined,
          companyName: $('set-company-name').value.trim(),
          companyNameEn: $('set-company-en').value.trim(),
          currency: $('set-currency').value.trim(),
          defaultAnnualRate: Number($('set-default-rate').value),
        }),
      });
      $('set-api-key').value = '';
      fb.className = 'alert-box alert-success field-full';
      fb.textContent = 'تم حفظ الإعدادات وتحديث الربط مع قيود بنجاح ✓';
      fb.hidden = false;
      await loadBootstrap();
      await loadFixedAssets(true);
    } catch (err) {
      fb.className = 'alert-box alert-error field-full';
      fb.textContent = err.message || 'تعذر حفظ الإعدادات.';
      fb.hidden = false;
    }
  });

  // Admin Users Form
  $('admin-user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = $('admin-form-feedback');
    fb.hidden = true;
    const perms = {};
    document.querySelectorAll('input[name="adminPerm"]').forEach((cb) => {
      perms[cb.value] = cb.checked;
    });
    try {
      const { record, isUpdate, list } = upsertManagedUser({
        name: $('admin-u-name').value,
        phone: $('admin-u-phone').value,
        permissions: perms,
        originalPhone: $('admin-edit-original-phone').value || null,
      });
      await pushUsersToServer(list);
      renderAdminUsersList();
      $('admin-user-form').reset();
      $('admin-edit-original-phone').value = '';
      $('btn-admin-cancel-edit').hidden = true;
      renderAdminPermsCheckboxes();

      fb.className = 'alert-box alert-success field-full';
      fb.innerHTML = `${isUpdate ? 'تم تحديث بيانات المستخدم' : 'تم إضافة المستخدم'} بنجاح! كود التفعيل: <strong class="num">${escapeHtml(record.code)}</strong>`;
      fb.hidden = false;
    } catch (err) {
      fb.className = 'alert-box alert-error field-full';
      fb.textContent = err.message;
      fb.hidden = false;
    }
  });

  $('btn-admin-cancel-edit').addEventListener('click', () => {
    $('admin-user-form').reset();
    $('admin-edit-original-phone').value = '';
    $('btn-admin-cancel-edit').hidden = true;
    renderAdminPermsCheckboxes();
  });

  $('admin-users-list').addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      try {
        await navigator.clipboard.writeText(copyBtn.dataset.copyCode);
        showToast('تم نسخ كود التفعيل ✓');
      } catch {
        showToast(copyBtn.dataset.copyCode);
      }
      return;
    }
    const editBtn = e.target.closest('[data-edit-user]');
    if (editBtn) {
      const u = getManagedUsers().find((x) => normalizePhone(x.phone) === normalizePhone(editBtn.dataset.editUser));
      if (!u) return;
      $('admin-edit-original-phone').value = u.phone;
      $('admin-u-name').value = u.name;
      $('admin-u-phone').value = u.phone;
      renderAdminPermsCheckboxes(u.permissions);
      $('btn-admin-cancel-edit').hidden = false;
      $('admin-u-name').focus();
      return;
    }
    const togBtn = e.target.closest('[data-toggle-user]');
    if (togBtn) {
      try {
        const { user, list } = toggleManagedUserActive(togBtn.dataset.toggleUser);
        await pushUsersToServer(list, user.active ? null : user.phone);
        renderAdminUsersList();
        showToast(user.active ? 'تم تفعيل المستخدم ✓' : 'تم إيقاف المستخدم فوراً ✓');
      } catch (err) {
        showToast(err.message);
      }
      return;
    }
    const delBtn = e.target.closest('[data-delete-user]');
    if (delBtn) {
      if (!confirm('هل تريد حذف هذا المستخدم وإلغاء دخوله فوراً؟')) return;
      const phone = delBtn.dataset.deleteUser;
      const list = deleteManagedUser(phone);
      await pushUsersToServer(list, phone);
      renderAdminUsersList();
      showToast('تم حذف المستخدم وإيقاف صلاحيته فوراً ✓');
    }
  });

  $('admin-code-form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const updated = setAdminCode($('new-admin-code').value);
      $('new-admin-code').value = '';
      showToast(`تم تحديث كود الأدمن إلى: ${updated}`);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $(btn.dataset.closeModal).hidden = true;
    });
  });
  document.querySelectorAll('.modal-overlay').forEach((ov) => {
    ov.addEventListener('click', (e) => {
      if (e.target === ov) ov.hidden = true;
    });
  });

  window.addEventListener('focus', () => checkSessionActiveWithServer());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkSessionActiveWithServer();
  });
}

async function enterApp() {
  $('auth-screen').hidden = true;
  $('app').hidden = false;
  applyPermissionsToUI();
  renderAdminPermsCheckboxes();
  await loadBootstrap();
  await loadFixedAssets(false);

  if (state.sessionCheckTimer) clearInterval(state.sessionCheckTimer);
  state.sessionCheckTimer = setInterval(checkSessionActiveWithServer, 15000);
}

async function init() {
  bindEvents();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  await loadBootstrap();

  const existing = getSession();
  if (existing) {
    state.session = existing;
    const stillActive = await checkSessionActiveWithServer();
    if (stillActive) {
      await enterApp();
      return;
    }
  }
  $('auth-screen').hidden = false;
  $('app').hidden = true;
}

init();
