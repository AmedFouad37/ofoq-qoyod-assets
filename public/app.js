import {
  SUPER_ADMIN,
  PERM_LABELS,
  ALL_PERMS_MASK,
  normalizePhone,
  normalizeUserName,
  maskToPermissions,
  verifyActivationCode,
  getAdminCode,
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
  assetsFilter: 'active',
  assetsSearch: '',
  historyFilter: 'app',
  selectedDepIds: new Set(),
  currentPlan: null,
  activeRunDetail: null,
  pdfFilename: 'ofoq-report.pdf',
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
    const d = new Date(iso);
    return d.toLocaleString('ar-SA', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return String(iso).slice(0, 16);
  }
}

function showToast(msg, durationMs = 3400) {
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
  } catch {
    // Keep session on transient network error
  }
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
    : hasPerm('runDepreciation')
    ? 'محاسب إهلاك'
    : 'مشاهد';

  const tabPerms = {
    assets: hasPerm('assets') || hasPerm('runDepreciation') || hasPerm('editRates'),
    depreciation: hasPerm('runDepreciation'),
    settings: hasPerm('settings'),
    admin: hasPerm('admin'),
  };

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const t = btn.dataset.tab;
    btn.hidden = !tabPerms[t];
  });

  $('btn-go-run-dep').hidden = !tabPerms.depreciation;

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
    renderDepreciationAssetSelector();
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
  document.title = `${companyName()} — الأصول الثابتة والإهلاك`;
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

    // Populate Settings form
    $('settings-mode-text').textContent = data.mode === 'live' ? 'متصل بحساب قيود (LIVE)' : 'الوضع التجريبي (DEMO)';
    $('settings-masked-key').textContent = data.maskedApiKey || 'غير مُدخل';
    $('settings-cloud-kv').textContent = data.persistentCloud ? 'مُفعّل (سحابي دائم)' : 'تخزين محلي / خادم';
    $('set-api-base').value = data.apiBase || 'https://api.qoyod.com/2.0';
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
    const data = await apiFetch(`/api/fixed-assets${forceRefresh ? '?refresh=1' : ''}`);
    state.snapshot = data;

    // Initialize selectedDepIds on first load with enabled assets having cost > 0
    if (state.selectedDepIds.size === 0) {
      data.assets
        .filter((a) => a.cost > 0 && a.profile.enabled)
        .forEach((a) => state.selectedDepIds.add(a.id));
    }

    renderKpis();
    renderAssetsList();
    renderDepreciationAssetSelector();
    renderRunsHistory();
    if (state.currentTab === 'depreciation') {
      scheduleDepreciationPreview(true);
    }
    if (forceRefresh) {
      showToast('تمت مزامنة أرصدة الأصول والإهلاك من قيود بنجاح ✓');
    }
  } catch (err) {
    $('assets-error').textContent = err.message || 'تعذر سحب الأصول الثابتة من قيود.';
    $('assets-error').hidden = false;
  } finally {
    $('assets-loading').hidden = true;
    syncBtn.classList.remove('spinning');
  }
}

function renderKpis() {
  const s = state.snapshot?.summary;
  if (!s) return;
  $('kpi-total-cost').textContent = fmtMoneyWithCur(s.totalCost);
  $('kpi-assets-count').textContent = `${s.activeAssetsCount} أصول نشطة من ${s.totalAssetAccountsCount}`;
  $('kpi-total-accum').textContent = fmtMoneyWithCur(s.totalAccumulated);
  $('kpi-avg-pct').textContent = `نسبة الإهلاك الكلية: ${s.averageDepreciationPercent}%`;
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

  if (state.assetsFilter === 'dep-accounts') {
    const accum = state.snapshot.accumulatedAccounts || [];
    const exp = state.snapshot.depreciationExpenses || [];
    const filterFn = (a) =>
      !q ||
      a.code.toLowerCase().includes(q) ||
      a.name_ar.toLowerCase().includes(q) ||
      a.name_en.toLowerCase().includes(q);

    const accumRows = accum.filter(filterFn);
    const expRows = exp.filter(filterFn);

    const renderGroup = (title, badgeCls, badgeText, rows) => `
      <div class="sub-section-title">${title} (${rows.length})</div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>الرمز</th>
              <th>اسم الحساب في قيود</th>
              <th>التصنيف</th>
              <th>الرصيد الحي</th>
            </tr>
          </thead>
          <tbody>
            ${
              rows.length
                ? rows
                    .map(
                      (a) => `
                <tr>
                  <td class="num"><strong>${escapeHtml(a.code)}</strong></td>
                  <td>
                    <div><strong>${escapeHtml(a.name_ar)}</strong></div>
                    ${a.name_en ? `<div class="asset-name-en">${escapeHtml(a.name_en)}</div>` : ''}
                  </td>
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
      renderGroup('حسابات مجمع الإهلاك (الطرف الدائن)', 'badge-warning', 'مجمع إهلاك', accumRows) +
      renderGroup('حسابات مصروف الإهلاك (الطرف المدين)', 'badge-info', 'مصروف إهلاك', expRows);
    return;
  }

  let list = state.snapshot.assets || [];
  if (state.assetsFilter === 'active') {
    list = list.filter((a) => a.cost > 0);
  }
  if (q) {
    list = list.filter(
      (a) =>
        a.code.toLowerCase().includes(q) ||
        a.name_ar.toLowerCase().includes(q) ||
        a.name_en.toLowerCase().includes(q)
    );
  }

  if (!list.length) {
    container.innerHTML = `<div class="empty-state">لا توجد حسابات أصول مطابقة للفلتر الحالي.</div>`;
    return;
  }

  const canEdit = hasPerm('editRates');

  container.innerHTML = list
    .map((a) => {
      const rate = a.profile.annualRate || 0;
      const expText = a.expenseAccount
        ? `${a.expenseAccount.code} — ${a.expenseAccount.name_ar}`
        : 'غير مربوط ⚠️';
      const accumText = a.accumulatedAccount
        ? `${a.accumulatedAccount.code} — ${a.accumulatedAccount.name_ar}`
        : 'غير مربوط ⚠️';

      const statusBadge =
        a.cost <= 0
          ? `<span class="badge badge-neutral">رصيد صفري</span>`
          : a.isFullyDepreciated
          ? `<span class="badge badge-danger">مُهلَك بالكامل</span>`
          : a.profile.enabled
          ? `<span class="badge badge-success">مُفعّل للإهلاك (${rate}% سنوياً)</span>`
          : `<span class="badge badge-warning">موقوف مؤقتاً</span>`;

      const sharedNote = a.isSharedAccumulated
        ? `<div style="font-size:11.5px;color:#9a6700;margin-top:4px">ℹ️ يشترك في حساب مجمع الإهلاك مع أصول أخرى — المجمع الظاهر موزع نسبياً حسب التكلفة.</div>`
        : '';

      return `
        <div class="asset-card ${a.cost > 0 ? 'has-balance' : ''}">
          <div class="asset-card-top">
            <div class="asset-title-group">
              <span class="asset-code num">${escapeHtml(a.code)}</span>
              <h3 class="asset-name">${escapeHtml(a.name_ar)}</h3>
              ${a.name_en ? `<div class="asset-name-en">${escapeHtml(a.name_en)}</div>` : ''}
            </div>
            <div>${statusBadge}</div>
          </div>

          <div class="asset-metrics">
            <div class="metric-box">
              <span>التكلفة (الرصيد)</span>
              <strong class="num">${fmtMoney(a.cost)}</strong>
            </div>
            <div class="metric-box">
              <span>مجمع الإهلاك</span>
              <strong class="num">${fmtMoney(a.allocatedAccumulated)}</strong>
            </div>
            <div class="metric-box nbv">
              <span>صافي القيمة الدفترية</span>
              <strong class="num">${fmtMoney(a.netBookValue)}</strong>
            </div>
          </div>

          <div class="progress-track" title="نسبة الإهلاك: ${a.depreciatedPercent}%">
            <div class="progress-fill" style="width:${Math.min(100, a.depreciatedPercent)}%"></div>
          </div>

          <div class="asset-links-line">
            <div><strong>مدين (المصروف):</strong> ${escapeHtml(expText)}</div>
            <div><strong>دائن (المجمع):</strong> ${escapeHtml(accumText)}</div>
            ${sharedNote}
          </div>

          <div class="asset-meta-row">
            <span>
              القسط الشهري التلقائي: <strong class="num">${fmtMoneyWithCur(a.monthlyEstimate)}</strong>
              • السنوي: <strong class="num">${fmtMoneyWithCur(a.annualEstimate)}</strong>
            </span>
            ${
              canEdit
                ? `<button type="button" class="btn-secondary btn-sm" data-edit-asset="${a.id}">⚙ تعديل النسبة والربط</button>`
                : ''
            }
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
  const accId = Number($('apm-account-id').value);
  const asset = state.snapshot?.assets?.find((a) => a.id === accId);
  if (!asset) return;

  const rate = Math.max(0, Math.min(100, Number($('apm-rate').value) || 0));
  const salvage = Math.max(0, Number($('apm-salvage').value) || 0);
  const base = Math.max(0, asset.cost - salvage);
  const annual = (base * rate) / 100;
  const monthly = annual / 12;
  const years = rate > 0 ? (100 / rate).toFixed(1) : '—';

  $('apm-live-calc').innerHTML = `
    القيمة القابلة للإهلاك: <span class="num">${fmtMoneyWithCur(base)}</span> •
    العمر المقابل: <span class="num">${years}</span> سنة<br>
    القسط السنوي التلقائي: <span class="num">${fmtMoneyWithCur(annual)}</span> •
    القسط الشهري التلقائي: <span class="num">${fmtMoneyWithCur(monthly)}</span>
  `;
}

function openAssetProfileModal(accountId) {
  const asset = state.snapshot?.assets?.find((a) => a.id === Number(accountId));
  if (!asset) return;

  $('apm-account-id').value = String(asset.id);
  $('apm-title').textContent = `إعدادات الإهلاك — ${asset.name_ar}`;
  $('apm-asset-banner').innerHTML = `
    <strong>${escapeHtml(asset.code)} — ${escapeHtml(asset.name_ar)}</strong><br>
    التكلفة الحالية في قيود: <strong class="num">${fmtMoneyWithCur(asset.cost)}</strong> •
    صافي القيمة الدفترية: <strong class="num">${fmtMoneyWithCur(asset.netBookValue)}</strong>
  `;
  $('apm-rate').value = asset.profile.annualRate ?? 25;
  $('apm-salvage').value = asset.profile.salvageValue ?? 0;
  $('apm-enabled').checked = asset.profile.enabled !== false;
  $('apm-notes').value = asset.profile.notes || '';

  populateAccountSelect(
    $('apm-expense-acc'),
    state.snapshot.expenseAccounts || [],
    state.snapshot.allAccounts || [],
    asset.profile.expenseAccountId
  );
  populateAccountSelect(
    $('apm-accum-acc'),
    state.snapshot.accumulatedAccounts || [],
    state.snapshot.allAccounts || [],
    asset.profile.accumulatedAccountId
  );

  updateAssetModalLiveCalc();
  $('asset-profile-modal').hidden = false;
}

// ---------- RUN DEPRECIATION TAB ----------
function initDepreciationControls() {
  const now = new Date();
  $('dep-year').value = String(now.getFullYear());
  $('dep-month').value = String(now.getMonth() + 1);
  $('dep-quarter').value = String(Math.ceil((now.getMonth() + 1) / 3));
  $('dep-half').value = now.getMonth() < 6 ? '1' : '2';
  syncPeriodFieldsVisibility();
  updateDefaultEntryDate();
}

function lastDayIso(year, month1Based) {
  const d = new Date(Date.UTC(year, month1Based, 0));
  return d.toISOString().slice(0, 10);
}

function updateDefaultEntryDate() {
  const type = $('dep-period-type').value;
  const year = Number($('dep-year').value) || new Date().getFullYear();
  if (type === 'monthly') {
    const m = Number($('dep-month').value) || 1;
    $('dep-entry-date').value = lastDayIso(year, m);
  } else if (type === 'quarterly') {
    const q = Number($('dep-quarter').value) || 1;
    $('dep-entry-date').value = lastDayIso(year, q * 3);
  } else if (type === 'semiannual') {
    const h = Number($('dep-half').value) || 1;
    $('dep-entry-date').value = lastDayIso(year, h === 1 ? 6 : 12);
  } else if (type === 'annual') {
    $('dep-entry-date').value = `${year}-12-31`;
  } else if (!$('dep-entry-date').value) {
    $('dep-entry-date').value = new Date().toISOString().slice(0, 10);
  }
}

function syncPeriodFieldsVisibility() {
  const type = $('dep-period-type').value;
  $('field-dep-year').hidden = type === 'days';
  $('field-dep-month').hidden = type !== 'monthly';
  $('field-dep-quarter').hidden = type !== 'quarterly';
  $('field-dep-half').hidden = type !== 'semiannual';
  $('field-dep-days').hidden = type !== 'days';
}

function renderDepreciationAssetSelector() {
  const box = $('dep-asset-selector');
  const activeAssets = (state.snapshot?.assets || []).filter((a) => a.cost > 0);
  if (!activeAssets.length) {
    box.innerHTML = `<div class="empty-state">لا توجد أصول ثابتة ذات رصيد أكبر من صفر في قيود حالياً.</div>`;
    return;
  }

  box.innerHTML = activeAssets
    .map((a) => {
      const checked = state.selectedDepIds.has(a.id) ? 'checked' : '';
      return `
        <label class="asset-check-item">
          <div style="display:flex;align-items:center;gap:10px">
            <input type="checkbox" class="dep-asset-cb" value="${a.id}" ${checked}>
            <div>
              <div><strong>${escapeHtml(a.code)} — ${escapeHtml(a.name_ar)}</strong></div>
              <div style="font-size:12px;color:#667b90">
                التكلفة: <span class="num">${fmtMoneyWithCur(a.cost)}</span> •
                النسبة السنوية: <strong class="num">${a.profile.annualRate}%</strong>
              </div>
            </div>
          </div>
          <span class="badge ${a.profile.annualRate > 0 ? 'badge-info' : 'badge-warning'} num">${a.profile.annualRate}%</span>
        </label>
      `;
    })
    .join('');
}

function getDepreciationFormPayload() {
  return {
    periodType: $('dep-period-type').value,
    year: Number($('dep-year').value),
    month: Number($('dep-month').value),
    quarter: Number($('dep-quarter').value),
    half: Number($('dep-half').value),
    customDays: Number($('dep-days').value),
    entryDate: $('dep-entry-date').value,
    description: $('dep-description').value.trim(),
    selectedAccountIds: Array.from(state.selectedDepIds),
    allowDuplicate: $('dep-allow-duplicate').checked,
    createdBy: state.session?.name || '',
    createdByPhone: state.session?.phone || '',
  };
}

function scheduleDepreciationPreview(immediate = false) {
  clearTimeout(state.previewTimer);
  if (immediate) {
    fetchDepreciationPreview();
  } else {
    state.previewTimer = setTimeout(fetchDepreciationPreview, 220);
  }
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
  const jeTbody = $('dep-je-tbody');
  const dupBox = $('dep-duplicate-warning');
  const skipBox = $('dep-skipped-box');

  if (plan.alreadyRunForPeriod) {
    const last = plan.priorRunsForPeriod[0];
    $('dep-duplicate-text').innerHTML = `
      ⚠️ <strong>تنبيه منع التكرار:</strong> تم تشغيل وترحيل الإهلاك مسبقاً لفترة <strong>${escapeHtml(plan.period.periodLabel)}</strong>
      بتاريخ <span class="num">${escapeHtml(last?.entryDate || '—')}</span>
      بمبلغ <strong class="num">${fmtMoneyWithCur(last?.totalAmount || 0)}</strong>
      ${last?.qoyodJournalEntryId ? `(رقم القيد في قيود: #${last.qoyodJournalEntryId})` : ''}.
    `;
    dupBox.hidden = false;
  } else {
    dupBox.hidden = true;
    $('dep-allow-duplicate').checked = false;
  }

  if (!plan.lines.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted-cell">لا توجد أصول قابلة للإهلاك بالخيارات الحالية.</td></tr>`;
    jeTbody.innerHTML = `<tr><td colspan="4" class="muted-cell">لا يوجد قيد للترحيل.</td></tr>`;
    $('dep-je-total-debit').textContent = fmtMoney(0);
    $('dep-je-total-credit').textContent = fmtMoney(0);
    $('btn-execute-depreciation').disabled = true;
  } else {
    tbody.innerHTML =
      plan.lines
        .map(
          (l) => `
        <tr>
          <td>
            <strong>${escapeHtml(l.assetName)}</strong>
            <div style="font-size:11.5px;color:#667b90" class="num">${escapeHtml(l.assetCode)}</div>
          </td>
          <td class="num">${fmtMoney(l.assetCost)}</td>
          <td class="num"><strong>${l.annualRate}%</strong></td>
          <td class="num" style="color:#0f2942;font-weight:800">
            ${fmtMoney(l.calculatedAmount)}
            ${l.capped ? '<div style="font-size:10.5px;color:#9a6700">مقيد بالمتبقي</div>' : ''}
          </td>
          <td class="num" style="color:#146c43;font-weight:700">${fmtMoney(l.newNbv)}</td>
        </tr>
      `
        )
        .join('') +
      `<tr class="total-row">
        <td colspan="3">إجمالي قسط الإهلاك للفترة (${escapeHtml(plan.period.periodLabel)})</td>
        <td class="num" colspan="2">${fmtMoneyWithCur(plan.totalAmount)}</td>
      </tr>`;

    const jeRows = [
      ...plan.debitAmounts.map(
        (d) => `
        <tr>
          <td><strong>${escapeHtml(d.code)} — ${escapeHtml(d.name)}</strong></td>
          <td><span class="badge badge-info">مدين</span></td>
          <td class="num"><strong>${fmtMoney(d.amount)}</strong></td>
          <td class="num">—</td>
        </tr>`
      ),
      ...plan.creditAmounts.map(
        (c) => `
        <tr>
          <td><strong>${escapeHtml(c.code)} — ${escapeHtml(c.name)}</strong></td>
          <td><span class="badge badge-warning">دائن</span></td>
          <td class="num">—</td>
          <td class="num"><strong>${fmtMoney(c.amount)}</strong></td>
        </tr>`
      ),
    ];
    jeTbody.innerHTML = jeRows.join('');
    $('dep-je-total-debit').textContent = fmtMoneyWithCur(plan.totalAmount);
    $('dep-je-total-credit').textContent = fmtMoneyWithCur(plan.totalAmount);

    const blockedByDup = plan.alreadyRunForPeriod && !$('dep-allow-duplicate').checked;
    $('btn-execute-depreciation').disabled = blockedByDup || plan.totalAmount <= 0;
  }

  if (plan.skipped && plan.skipped.length) {
    skipBox.innerHTML =
      `<strong>أصول تم استبعادها تلقائياً:</strong><ul style="margin:6px 0 0;padding-inline-start:18px">` +
      plan.skipped.map((s) => `<li><strong>${escapeHtml(s.name)}</strong>: ${escapeHtml(s.reason)}</li>`).join('') +
      `</ul>`;
    skipBox.hidden = false;
  } else {
    skipBox.hidden = true;
  }
}

function openConfirmRunModal() {
  const plan = state.currentPlan;
  if (!plan || !plan.lines.length || plan.totalAmount <= 0) return;

  $('confirm-run-body').innerHTML = `
    <div class="alert-box alert-warning" style="margin-bottom:0">
      سيتم الآن إنشاء وترحيل <strong>قيد يومية رسمي</strong> في حساب <strong>${escapeHtml(companyName())}</strong> على قيود.
    </div>
    <div><strong>الفترة:</strong> ${escapeHtml(plan.period.periodLabel)}</div>
    <div><strong>تاريخ القيد:</strong> <span class="num">${escapeHtml(plan.period.entryDate)}</span></div>
    <div><strong>إجمالي قسط الإهلاك:</strong> <strong class="num" style="font-size:17px;color:#0f2942">${fmtMoneyWithCur(plan.totalAmount)}</strong></div>
    <div><strong>البيان:</strong> ${escapeHtml(plan.description)}</div>
    <div><strong>عدد الأصول المشمولة:</strong> ${plan.lines.length}</div>
  `;
  $('confirm-run-modal').hidden = false;
}

async function executeDepreciationRun() {
  const btn = $('btn-confirm-post-qoyod');
  btn.disabled = true;
  btn.textContent = 'جاري ترحيل القيد إلى قيود...';

  try {
    const payload = getDepreciationFormPayload();
    const res = await apiFetch('/api/depreciation/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    $('confirm-run-modal').hidden = true;
    state.snapshot = res.snapshot;
    renderKpis();
    renderAssetsList();
    renderDepreciationAssetSelector();
    renderRunsHistory();
    scheduleDepreciationPreview(true);

    const jeId = res.run?.qoyodJournalEntryId;
    showToast(
      jeId
        ? `تم ترحيل قيد الإهلاك إلى قيود بنجاح! رقم القيد: #${jeId} ✓`
        : 'تم تشغيل الإهلاك بنجاح ✓',
      5000
    );
  } catch (err) {
    $('confirm-run-modal').hidden = true;
    $('dep-preview-error').textContent = err.message || 'فشل ترحيل قيد الإهلاك إلى قيود.';
    $('dep-preview-error').hidden = false;
    showToast(err.message || 'فشل ترحيل القيد');
  } finally {
    btn.disabled = false;
    btn.textContent = '✓ تأكيد والترحيل الفوري لقيود';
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
      listEl.innerHTML = `<div class="empty-state">لا توجد قيود يومية يدوية للإهلاك مسجلة في قيود حتى الآن.</div>`;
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
        <div class="run-card-meta">
          <span>التاريخ: <strong class="num">${escapeHtml(je.date)}</strong></span>
        </div>
        <div style="font-size:13px;margin-bottom:6px">${escapeHtml(je.description || '—')}</div>
        <div style="font-size:12px;color:#667b90">
          مدين: ${je.debitAmounts
            .map((d) => `${byId.get(d.accountId)?.name_ar || '#' + d.accountId} (${fmtMoney(d.amount)})`)
            .join('، ')}
          <br>
          دائن: ${je.creditAmounts
            .map((c) => `${byId.get(c.accountId)?.name_ar || '#' + c.accountId} (${fmtMoney(c.amount)})`)
            .join('، ')}
        </div>
      </div>`
      )
      .join('');
    return;
  }

  const runs = state.snapshot.recentRuns || [];
  $('dep-runs-count').textContent = String(runs.length);
  if (!runs.length) {
    listEl.innerHTML = `<div class="empty-state">لم يتم تشغيل الإهلاك من التطبيق بعد. اختر الفترة بالأعلى واضغط "تشغيل وترحيل قيد الإهلاك".</div>`;
    return;
  }

  listEl.innerHTML = runs
    .map(
      (r) => `
    <div class="run-card">
      <div class="run-card-top">
        <div>
          <strong>${escapeHtml(r.periodLabel || r.periodKey)}</strong>
          <span class="badge ${r.mode === 'live' ? 'badge-success' : 'badge-warning'}" style="margin-inline-start:6px">
            ${r.mode === 'live' ? `مرحل لقيود #${r.qoyodJournalEntryId || ''}` : 'تجريبي'}
          </span>
        </div>
        <strong class="num" style="color:#0f2942;font-size:15.5px">${fmtMoneyWithCur(r.totalAmount)}</strong>
      </div>
      <div class="run-card-meta">
        <span>تاريخ القيد: <strong class="num">${escapeHtml(r.entryDate)}</strong></span>
        <span>بواسطة: <strong>${escapeHtml(r.createdBy || '—')}</strong></span>
        <span>${fmtDateTime(r.createdAt)}</span>
      </div>
      <div class="btn-row">
        <button type="button" class="btn-secondary btn-sm" data-open-run="${escapeHtml(r.id)}">عرض التفاصيل وسند PDF</button>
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
    <div><strong>البيان:</strong> ${escapeHtml(run.description)}</div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr><th>الأصل</th><th>التكلفة</th><th>النسبة</th><th>القسط المرحّل</th></tr>
        </thead>
        <tbody>
          ${(run.lines || [])
            .map(
              (l) => `
            <tr>
              <td>${escapeHtml(l.assetCode)} — ${escapeHtml(l.assetName)}</td>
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
    <div style="margin-top:20px;padding-top:10px;border-top:1px solid #dce3ec;display:flex;justify-content:space-between;font-size:11.5px;color:#667b90">
      <span>أُصدر بواسطة: ${escapeHtml(state.session?.name || '—')}</span>
      <span>نظام الأصول الثابتة والإهلاك — ${escapeHtml(companyName())}</span>
    </div>
  `;
  $('pdf-modal').hidden = false;
}

function exportFixedAssetsPdf() {
  if (!state.snapshot) return;
  const s = state.snapshot.summary;
  const activeAssets = (state.snapshot.assets || []).filter((a) => a.cost > 0);
  const rows = activeAssets.length ? activeAssets : state.snapshot.assets || [];

  const body = `
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px">
      <div style="border:1px solid #dce3ec;border-radius:8px;padding:10px;background:#f8fafc">
        <div style="font-size:11.5px;color:#667b90">إجمالي تكلفة الأصول</div>
        <strong class="num" style="font-size:16px">${fmtMoneyWithCur(s.totalCost)}</strong>
      </div>
      <div style="border:1px solid #dce3ec;border-radius:8px;padding:10px;background:#f8fafc">
        <div style="font-size:11.5px;color:#667b90">إجمالي مجمع الإهلاك</div>
        <strong class="num" style="font-size:16px">${fmtMoneyWithCur(s.totalAccumulated)}</strong>
      </div>
      <div style="border:1px solid #dce3ec;border-radius:8px;padding:10px;background:#e8f5ee">
        <div style="font-size:11.5px;color:#146c43">صافي القيمة الدفترية</div>
        <strong class="num" style="font-size:16px;color:#146c43">${fmtMoneyWithCur(s.totalNetBookValue)}</strong>
      </div>
    </div>

    <table class="data-table">
      <thead>
        <tr>
          <th>الرمز</th>
          <th>حساب الأصل الثابت</th>
          <th>التكلفة</th>
          <th>النسبة السنوية</th>
          <th>مجمع الإهلاك</th>
          <th>صافي القيمة</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (a) => `
          <tr>
            <td class="num">${escapeHtml(a.code)}</td>
            <td>${escapeHtml(a.name_ar)}</td>
            <td class="num">${fmtMoney(a.cost)}</td>
            <td class="num">${a.profile.annualRate}%</td>
            <td class="num">${fmtMoney(a.allocatedAccumulated)}</td>
            <td class="num"><strong>${fmtMoney(a.netBookValue)}</strong></td>
          </tr>`
          )
          .join('')}
        <tr class="total-row">
          <td colspan="2">الإجمالي</td>
          <td class="num">${fmtMoney(s.totalCost)}</td>
          <td class="num">${s.averageDepreciationPercent}%</td>
          <td class="num">${fmtMoney(s.totalAccumulated)}</td>
          <td class="num">${fmtMoneyWithCur(s.totalNetBookValue)}</td>
        </tr>
      </tbody>
    </table>
  `;
  openPdfModal('كشف الأصول الثابتة والإهلاك', `كشف-الأصول-أفق-البناء-${new Date().toISOString().slice(0, 10)}.pdf`, body);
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

    <h4 style="margin:10px 0 6px">تفاصيل احتساب الأصول:</h4>
    <table class="data-table" style="margin-bottom:14px">
      <thead>
        <tr><th>الأصل</th><th>التكلفة</th><th>النسبة السنوية</th><th>القسط المرحّل</th><th>صافي بعد الإهلاك</th></tr>
      </thead>
      <tbody>
        ${(run.lines || [])
          .map(
            (l) => `
          <tr>
            <td>${escapeHtml(l.assetCode)} — ${escapeHtml(l.assetName)}</td>
            <td class="num">${fmtMoney(l.assetCost)}</td>
            <td class="num">${l.annualRate}%</td>
            <td class="num"><strong>${fmtMoney(l.calculatedAmount)}</strong></td>
            <td class="num">${fmtMoney(l.newNbv)}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>

    <h4 style="margin:10px 0 6px">القيد المحاسبي المرحّل إلى قيود:</h4>
    <table class="data-table">
      <thead>
        <tr><th>الحساب</th><th>مدين</th><th>دائن</th></tr>
      </thead>
      <tbody>
        ${(run.debitAmounts || [])
          .map(
            (d) => `<tr><td>${escapeHtml(d.code)} — ${escapeHtml(d.name)}</td><td class="num"><strong>${fmtMoney(d.amount)}</strong></td><td class="num">—</td></tr>`
          )
          .join('')}
        ${(run.creditAmounts || [])
          .map(
            (c) => `<tr><td>${escapeHtml(c.code)} — ${escapeHtml(c.name)}</td><td class="num">—</td><td class="num"><strong>${fmtMoney(c.amount)}</strong></td></tr>`
          )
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
  const defaults = selectedPerms || { assets: true, runDepreciation: true, editRates: false, settings: false, admin: false };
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
    if (Array.isArray(res.users)) {
      saveManagedUsers(res.users);
    }
  } catch {}
  renderAdminUsersList();
}

async function pushUsersToServer(users, revokedPhone = null) {
  try {
    await apiFetch('/api/users', {
      method: 'PUT',
      body: JSON.stringify({ users, revokedPhone }),
    });
  } catch (err) {
    showToast('تم الحفظ محلياً (تعذر المزامنة السحابية الآن)');
  }
}

function renderAdminUsersList() {
  const list = getManagedUsers();
  $('admin-users-count').textContent = String(list.length);
  const el = $('admin-users-list');
  if (!list.length) {
    el.innerHTML = `<div class="empty-state">لا يوجد مستخدمون إضافيون بعد. استخدم النموذج بالأعلى لإضافة مستخدم وتوليد كود التفعيل.</div>`;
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
          <div style="margin-bottom:8px">
            <span class="code-pill num">${escapeHtml(u.code)}</span>
          </div>
          <div style="font-size:12px;color:#667b90;margin-bottom:10px">
            الصلاحيات: ${enabledLabels.map(escapeHtml).join(' • ') || '—'}
          </div>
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

// ---------- EVENT BINDING ----------
function bindEvents() {
  // Login Form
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

    // Cross-check with server for non-super-admin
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
    const url = buildRequestCodeWhatsAppUrl($('login-name').value, $('login-phone').value);
    window.open(url, '_blank', 'noopener');
  });

  $('btn-logout').addEventListener('click', () => {
    forceLogout('');
  });

  // Navigation
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-go-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.goTab));
  });

  // Sync & Assets Actions
  $('btn-sync-accounts').addEventListener('click', () => loadFixedAssets(true));
  $('btn-refresh-assets').addEventListener('click', () => loadFixedAssets(true));
  $('btn-go-run-dep').addEventListener('click', () => switchTab('depreciation'));
  $('btn-export-assets-pdf').addEventListener('click', exportFixedAssetsPdf);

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

  $('assets-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-edit-asset]');
    if (btn) openAssetProfileModal(btn.dataset.editAsset);
  });

  // Asset Profile Modal
  $('apm-rate').addEventListener('input', updateAssetModalLiveCalc);
  $('apm-salvage').addEventListener('input', updateAssetModalLiveCalc);

  $('asset-profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const profile = {
      accountId: Number($('apm-account-id').value),
      annualRate: Number($('apm-rate').value),
      salvageValue: Number($('apm-salvage').value) || 0,
      expenseAccountId: Number($('apm-expense-acc').value) || null,
      accumulatedAccountId: Number($('apm-accum-acc').value) || null,
      enabled: $('apm-enabled').checked,
      notes: $('apm-notes').value.trim(),
    };
    try {
      const res = await apiFetch('/api/fixed-assets/profiles', {
        method: 'PUT',
        body: JSON.stringify({ profile, updatedBy: state.session?.name || '' }),
      });
      state.snapshot = res.snapshot;
      if (profile.enabled) state.selectedDepIds.add(profile.accountId);
      else state.selectedDepIds.delete(profile.accountId);
      $('asset-profile-modal').hidden = true;
      renderKpis();
      renderAssetsList();
      renderDepreciationAssetSelector();
      showToast('تم حفظ نسبة الإهلاك وربط الحسابات بنجاح ✓');
    } catch (err) {
      showToast(err.message || 'تعذر حفظ الإعدادات');
    }
  });

  // Depreciation Controls
  $('dep-period-type').addEventListener('change', () => {
    syncPeriodFieldsVisibility();
    updateDefaultEntryDate();
    scheduleDepreciationPreview(true);
  });
  ['dep-year', 'dep-month', 'dep-quarter', 'dep-half'].forEach((id) => {
    $(id).addEventListener('change', () => {
      updateDefaultEntryDate();
      scheduleDepreciationPreview(true);
    });
  });
  ['dep-days', 'dep-entry-date', 'dep-description'].forEach((id) => {
    $(id).addEventListener('input', () => scheduleDepreciationPreview(false));
  });
  $('dep-allow-duplicate').addEventListener('change', () => {
    if (state.currentPlan) renderDepreciationPreview(state.currentPlan);
  });
  $('dep-asset-selector').addEventListener('change', (e) => {
    const cb = e.target.closest('.dep-asset-cb');
    if (!cb) return;
    const id = Number(cb.value);
    if (cb.checked) state.selectedDepIds.add(id);
    else state.selectedDepIds.delete(id);
    scheduleDepreciationPreview(true);
  });
  $('btn-recalc-preview').addEventListener('click', () => fetchDepreciationPreview());
  $('btn-execute-depreciation').addEventListener('click', openConfirmRunModal);
  $('btn-confirm-post-qoyod').addEventListener('click', executeDepreciationRun);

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
      fb.textContent = `${res.message} (حسابات الأصول بالصفحة الأولى: ${res.counts?.fixedAssetsPage1 ?? 0} | المجمع: ${res.counts?.accumulatedPage1 ?? 0} | المصروف: ${res.counts?.expensePage1 ?? 0})`;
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

  // Modal close handlers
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
  initDepreciationControls();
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
