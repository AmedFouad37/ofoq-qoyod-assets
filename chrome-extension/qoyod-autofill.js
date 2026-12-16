// Ofoq Al-Binaa — Official Qoyod Fixed Assets Depreciation Screen Silent Runner v1.4.0
// Runs step-by-step inside a background tab of https://app.qoyod.com/tenant/depreciations/new

(async function runQoyodAutofill() {
  if (window.__ofoqAutofillRunning) return;
  window.__ofoqAutofillRunning = true;
  const MAX_AGE_MS = 4 * 60 * 1000;

  function normAr(str) {
    return String(str || '')
      .trim()
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[*:\-_/()]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function reportProgress(step, message) {
    try {
      await chrome.runtime.sendMessage({ type: 'OFOQ_JOB_STATUS', step, message });
    } catch {}
  }

  let fidCounter = 0;
  async function triggerMainWorld(el, value, isDate = false) {
    if (!el) return;
    fidCounter += 1;
    const fid = `ofoq-${Date.now()}-${fidCounter}`;
    el.setAttribute('data-ofoq-fid', fid);
    try {
      await chrome.runtime.sendMessage({ type: 'OFOQ_MAIN_TRIGGER', fid, value, isDate });
    } catch {}
  }

  // Works reliably EVEN in a silent background tab (active: false) where getBoundingClientRect() is 0x0!
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return false;
      const st = window.getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      cur = cur.parentElement;
    }
    return true;
  }

  function isStep1Visible() {
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, div, p, span'));
    for (const h of headings) {
      if (h.children.length > 1) continue;
      if (normAr(h.textContent) === normAr('اختر نوع الإهلاك') && isVisible(h)) {
        return true;
      }
    }
    return false;
  }

  async function triggerMainClick(el) {
    if (!el) return;
    fidCounter += 1;
    const fid = `ofoq-clk-${Date.now()}-${fidCounter}`;
    el.setAttribute('data-ofoq-fid', fid);
    try {
      await chrome.runtime.sendMessage({ type: 'OFOQ_MAIN_CLICK', fid });
    } catch {
      try { el.click(); } catch {}
    }
  }

  function isRecordedDeStep2Ready() {
    const { form, saveBtn } = findVisibleDeForm();
    if (!form || !saveBtn) return false;
    const selects = Array.from(form.querySelectorAll('select'));
    const txt = normAr(form.textContent);
    // Recorded depreciation ("إهلاك مسجل") specifically has classification + asset + period type
    return (
      selects.length >= 2 ||
      txt.includes(normAr('تصنيف الاصل')) ||
      txt.includes(normAr('فتره الاهلاك'))
    );
  }

  function collectStep1Cards() {
    const heading = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, div, p, span')).find(
      (h) => h.children.length <= 1 && normAr(h.textContent) === normAr('اختر نوع الإهلاك') && isVisible(h)
    );
    const scope =
      (heading && heading.closest('main, .content, .page-content, .card, .panel, section, .container, .container-fluid')) ||
      document.body;
    const candidates = [];
    const seen = new Set();

    const pushUnique = (el, priority) => {
      if (!el || seen.has(el) || !isVisible(el)) return;
      if (el.closest('nav, header, aside, .sidebar, .navbar, .topbar')) return;
      const t = normAr(el.textContent);
      if (t.includes(normAr('الخطوة الاولى')) || t.includes(normAr('الخطوة الثانية'))) return;
      seen.add(el);
      candidates.push({ el, priority, text: (el.textContent || '').trim().slice(0, 60) });
    };

    // Priority 1: Explicit text match for "إهلاك مسجل" / "أصل قابل للإهلاك" / "recorded"
    for (const el of scope.querySelectorAll('a, button, label, div, li')) {
      const t = normAr(el.textContent);
      if (
        t &&
        t.length < 70 &&
        (t.includes(normAr('إهلاك مسجل')) ||
          t.includes(normAr('اهلاك مسجل')) ||
          t.includes(normAr('قابل للاهلاك')) ||
          t.includes('recorded'))
      ) {
        const card = el.closest('a, button, .card, [onclick], [data-type], [class*="depreciat"], [class*="option"], [class*="box"]') || el;
        pushUnique(card, 1);
      }
    }

    // Priority 2: Icon cards inside the Step-1 section (do NOT rely on getBoundingClientRect in background tab!)
    const mediaEls = Array.from(scope.querySelectorAll('img, svg')).filter(
      (m) => isVisible(m) && !m.closest('nav, header, aside, .sidebar, .navbar, .topbar')
    );
    for (const m of mediaEls) {
      const card = m.closest('a, button, [onclick], .card, [class*="box"], [class*="type"], [class*="step"], div') || m;
      const hint = `${card.textContent} ${card.className} ${m.getAttribute('src') || ''} ${m.getAttribute('alt') || ''}`;
      const isCarOrRecorded = /record|car|vehicle|مسجل|depreciable/i.test(hint);
      pushUnique(card, isCarOrRecorded ? 2 : 3);
      pushUnique(m, isCarOrRecorded ? 2 : 4);
    }

    candidates.sort((a, b) => a.priority - b.priority);
    return candidates;
  }

  async function returnToStep1IfNeeded() {
    const step1Tab = Array.from(document.querySelectorAll('a, button, div, span, li')).find(
      (el) => el.children.length <= 2 && normAr(el.textContent).includes(normAr('الخطوة الاولى')) && isVisible(el)
    );
    if (step1Tab) {
      await triggerMainClick(step1Tab);
      await sleep(400);
    }
  }

  async function advanceFromStep1ToStep2() {
    const cards = collectStep1Cards();
    const tried = [];
    for (const c of cards.slice(0, 6)) {
      tried.push(c.text || `${c.el.tagName}.${String(c.el.className || '').slice(0, 20)}`);
      await triggerMainClick(c.el);
      for (let i = 0; i < 6; i += 1) {
        await sleep(250);
        if (isRecordedDeStep2Ready()) return { ok: true, tried };
      }
      // If we clicked the OTHER Step-1 card (not "إهلاك مسجل"), go back to Step 1 and try the next card
      if (!isStep1Visible() && !isRecordedDeStep2Ready()) {
        await returnToStep1IfNeeded();
      }
    }
    return { ok: false, tried };
  }

  function findSaveButton(scope = document) {
    const btns = Array.from(scope.querySelectorAll('button, input[type="submit"], a.btn'));
    for (const b of btns) {
      if (!isVisible(b)) continue;
      const t = normAr(b.tagName === 'INPUT' ? b.value : b.textContent);
      if (t === 'حفظ' || t === 'save' || t === 'حفظ وترحيل' || t.startsWith('حفظ ')) {
        return b;
      }
    }
    return null;
  }

  function findVisibleDeForm() {
    const saveBtn = findSaveButton(document);
    if (saveBtn) {
      const form = saveBtn.closest('form');
      if (form && isVisible(form)) return { form, saveBtn };
    }
    return { form: null, saveBtn: null };
  }

  function findControlInRow(scope, exactPatterns, partialPatterns, tagSelector) {
    const labels = Array.from(scope.querySelectorAll('label, span, div, td, th')).filter(
      (el) => el.children.length <= 2 && el.textContent && el.textContent.trim().length <= 45
    );

    for (const lbl of labels) {
      const txt = normAr(lbl.textContent);
      if (!txt) continue;
      const matched =
        exactPatterns.some((p) => txt === normAr(p)) ||
        partialPatterns.some((p) => txt.includes(normAr(p)));
      if (!matched) continue;

      if (lbl.tagName === 'LABEL' && lbl.htmlFor) {
        const byFor = document.getElementById(lbl.htmlFor);
        if (byFor && byFor.matches(tagSelector)) return byFor;
      }

      let parent = lbl.parentElement;
      for (let depth = 0; depth < 4 && parent && parent !== scope; depth += 1) {
        const candidates = Array.from(parent.querySelectorAll(tagSelector));
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1 && depth > 0) {
          const vis = candidates.find((c) => isVisible(c) || c.tagName === 'SELECT');
          if (vis) return vis;
        }
        parent = parent.parentElement;
      }
    }
    return null;
  }

  function scoreOptionMatch(optText, wantedTokens, exactWanted) {
    const normOpt = normAr(optText);
    const normWanted = normAr(exactWanted);
    if (!normOpt) return 0;
    if (normOpt === normWanted) return 1000;
    if (normOpt.includes(normWanted) || normWanted.includes(normOpt)) return 650;
    let score = 0;
    for (const tok of wantedTokens) {
      if (tok.length >= 2 && normOpt.includes(tok)) {
        score += /^\d{3,4}$/.test(tok) ? 400 : 75;
      }
    }
    return score;
  }

  async function setSelectValue(selectEl, wantedCandidates) {
    if (!selectEl || selectEl.tagName !== 'SELECT') return null;
    const opts = Array.from(selectEl.options || []).filter((o) => !o.disabled);
    if (!opts.length) return null;

    let bestOpt = null;
    let bestScore = 0;
    for (const wanted of wantedCandidates) {
      const tokens = normAr(wanted).split(' ').filter(Boolean);
      for (const opt of opts) {
        const optText = opt.textContent.trim();
        if (!optText || normAr(optText) === normAr('يرجى الاختيار') || normAr(optText) === 'please select') continue;
        const sc = scoreOptionMatch(optText, tokens, wanted);
        if (sc > bestScore) {
          bestScore = sc;
          bestOpt = opt;
        }
      }
    }
    if (!bestOpt || bestScore < 60) return null;

    selectEl.value = bestOpt.value;
    bestOpt.selected = true;
    selectEl.dispatchEvent(new Event('input', { bubbles: true }));
    selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    await triggerMainWorld(selectEl, bestOpt.value, false);
    return bestOpt.textContent.trim();
  }

  async function setDateInputValue(inputEl, isoDate) {
    if (!inputEl) return false;
    const ph = String(inputEl.placeholder || inputEl.value || '').trim();
    let valToSet = isoDate;
    if (inputEl.type !== 'date') {
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(ph) || /dd\/mm\/yyyy/i.test(ph)) {
        const [y, m, d] = isoDate.split('-');
        valToSet = `${d}/${m}/${y}`;
      } else if (/^\d{2}-\d{2}-\d{4}$/.test(ph) || /dd-mm-yyyy/i.test(ph)) {
        const [y, m, d] = isoDate.split('-');
        valToSet = `${d}-${m}-${y}`;
      }
    }

    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (nativeSetter) nativeSetter.call(inputEl, valToSet);
    else inputEl.value = valToSet;

    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    await triggerMainWorld(inputEl, valToSet, true);
    inputEl.dispatchEvent(new Event('blur', { bubbles: true }));
    return Boolean(inputEl.value && inputEl.value.trim());
  }

  try {
    const { pendingJob } = await chrome.storage.local.get('pendingJob');
    if (!pendingJob || Date.now() - Number(pendingJob.createdAt || 0) > MAX_AGE_MS) {
      return;
    }

    // Only act in our dedicated background Qoyod tab
    if (/login|sign_in|users\/sign_in/i.test(window.location.pathname)) {
      await chrome.runtime.sendMessage({
        type: 'OFOQ_JOB_STATUS',
        done: true,
        ok: false,
        needsLogin: true,
        message: 'حساب قيود يحتاج تسجيل الدخول أولاً في Chrome. سجّل الدخول ثم أعد المحاولة.',
      });
      return;
    }

    // Post-submit check after Qoyod finishes saving!
    if (pendingJob.status === 'submitted') {
      await sleep(500);
      const stillOnNew = pendingJob.submittedFromUrl && window.location.href === pendingJob.submittedFromUrl;
      const errEl = document.querySelector('.alert-danger, .error-explanation, .field_with_errors, .invalid-feedback, .parsley-errors-list li');

      if (stillOnNew || errEl) {
        const errText = (errEl?.textContent || '').trim().slice(0, 200);
        await chrome.runtime.sendMessage({
          type: 'OFOQ_JOB_STATUS',
          done: true,
          ok: false,
          message: errText ? `رسالة من قيود: ${errText}` : 'لم يقبل قيود حفظ الإهلاك (ربما الفترة مُهلكة مسبقاً أو حقل غير مكتمل).',
        });
        return;
      }

      // Redirected away from /new -> Saved cleanly in Qoyod!
      await chrome.runtime.sendMessage({
        type: 'OFOQ_JOB_STATUS',
        done: true,
        ok: true,
        autoSaved: true,
        qoyodRef: pendingJob.qoyodRef || null,
        message: `تم حفظ الإهلاك الرسمي (${pendingJob.qoyodRef || 'DE'}) في قيود بنجاح! جاري التحقق من زيادة مجمع الإهلاك والمصروف...`,
      });
      return;
    }

    await reportProgress('opened', '1/5 تم فتح شاشة الإهلاك في الخلفية...');

    // Wait up to 5 seconds for either Step 1 or Step 2 to finish rendering in the background tab
    for (let w = 0; w < 15; w += 1) {
      if (isStep1Visible() || findVisibleDeForm().form) break;
      await sleep(350);
    }

    // STEP 1: If Step 1 ("اختر نوع الإهلاك") is visible, click the "إهلاك مسجل" card via MAIN-world jQuery + native click!
    let step1Debug = [];
    if (isStep1Visible()) {
      await reportProgress('step1', '2/5 اختيار نوع الإهلاك (إهلاك مسجل)...');
      const adv = await advanceFromStep1ToStep2();
      step1Debug = adv.tried || [];
      if (!adv.ok) {
        await chrome.runtime.sendMessage({
          type: 'OFOQ_JOB_STATUS',
          done: true,
          ok: false,
          message: `لم تنتقل شاشة قيود للخطوة الثانية بعد الضغط على بطاقات الخطوة الأولى [${step1Debug.join(' | ') || 'لا توجد بطاقات'}].`,
        });
        return;
      }
    }

    const { form, saveBtn } = findVisibleDeForm();
    if (!form || !saveBtn) {
      const diag = `url=${window.location.pathname} | title=${document.title} | forms=${document.querySelectorAll('form').length} | selects=${document.querySelectorAll('select').length} | step1=${isStep1Visible()}`;
      await chrome.runtime.sendMessage({
        type: 'OFOQ_JOB_STATUS',
        done: true,
        ok: false,
        message: `لم تظهر حقول الخطوة الثانية «إهلاك مسجل» في قيود بعد (${diag}).`,
      });
      return;
    }

    // Save exact confirmed DE URL
    await chrome.runtime.sendMessage({ type: 'OFOQ_SET_DE_URL', url: window.location.href });

    const allSelects = Array.from(form.querySelectorAll('select'));
    const allVisibleInputs = Array.from(
      form.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"])')
    ).filter(isVisible);

    const refInput =
      findControlInRow(form, ['الرقم المرجعي', 'reference'], ['الرقم المرجعي'], 'input') ||
      allVisibleInputs.find((i) => /^DE\d+$/i.test((i.value || '').trim()));
    const qoyodRef = refInput && refInput.value ? refInput.value.trim() : null;

    const catSelect =
      findControlInRow(form, ['تصنيف الأصل', 'تصنيف الاصل'], ['تصنيف الاصل', 'classification'], 'select') ||
      allSelects[0] ||
      null;
    const assetSelect =
      findControlInRow(form, ['اسم الأصل', 'اسم الاصل'], ['اسم الاصل', 'asset name'], 'select') ||
      allSelects[1] ||
      null;
    const periodTypeSelect =
      findControlInRow(form, ['نوع فترة الإهلاك', 'نوع فتره الاهلاك'], ['فتره الاهلاك', 'period'], 'select') ||
      allSelects[2] ||
      null;

    const nonRefInputs = allVisibleInputs.filter((i) => i !== refInput);
    const fromInput =
      findControlInRow(form, ['من', 'from'], [], 'input') ||
      nonRefInputs.find((i) => /from|start/i.test(`${i.name} ${i.id}`)) ||
      nonRefInputs[0] ||
      null;
    const toInput =
      findControlInRow(form, ['إلى', 'الى', 'to'], [], 'input') ||
      nonRefInputs.find((i) => i !== fromInput && /to|end/i.test(`${i.name} ${i.id}`)) ||
      nonRefInputs.find((i) => i !== fromInput) ||
      null;

    // STEP 2: Classification ("تصنيف الأصل")
    await reportProgress('category', `3/5 اختيار تصنيف الأصل (${pendingJob.classification || 'سيارات'})...`);
    const pickedCat = await setSelectValue(catSelect, [
      pendingJob.classification || 'سيارات',
      'سيارات',
      'Fleet',
      'Vehicles',
    ]);

    // Wait up to 6 seconds for Qoyod AJAX to populate the Asset Name dropdown options
    for (let w = 0; w < 15; w += 1) {
      await sleep(400);
      if (assetSelect && assetSelect.options.length > 2) break;
    }

    // STEP 3: Asset Name ("اسم الأصل")
    await reportProgress('asset', `4/5 اختيار الأصل (${pendingJob.assetName}) والفترة (${pendingJob.fromDate} ← ${pendingJob.toDate})...`);
    let pickedAsset = null;
    if (assetSelect) {
      const plateDigits = (String(pendingJob.assetName || '').match(/\d{3,4}/g) || []).filter((d) => !/^202\d$/.test(d));
      const wantedAssetCandidates =
        pendingJob.runMode === 'single'
          ? [pendingJob.assetName, pendingJob.assetNameEn, pendingJob.sku, ...plateDigits].filter(Boolean)
          : ['جميع الأصول', 'جميع الاصول', 'All Assets', 'الكل'];

      for (let attempt = 0; attempt < 6; attempt += 1) {
        pickedAsset = await setSelectValue(assetSelect, wantedAssetCandidates);
        if (pickedAsset) break;
        await sleep(400);
      }
    }

    // STEP 4: Period Type & Dates
    const pickedPeriod = await setSelectValue(periodTypeSelect, [
      pendingJob.periodTypeLabel || 'يومي',
      'يومى',
      pendingJob.calcMethod === 'equal_12' ? 'شهري' : 'يومي',
      'Daily',
      'Monthly',
    ]);
    await sleep(300);

    const fromOk = await setDateInputValue(fromInput, pendingJob.fromDate);
    const toOk = await setDateInputValue(toInput, pendingJob.toDate);
    await sleep(300);

    const missing = [];
    if (!pickedCat) missing.push('تصنيف الأصل');
    if (pendingJob.runMode === 'single' && !pickedAsset) missing.push('اسم السيارة');
    if (!fromOk) missing.push('تاريخ من');
    if (!toOk) missing.push('تاريخ إلى');

    if (missing.length) {
      const sampleOpts = assetSelect
        ? Array.from(assetSelect.options || []).slice(0, 6).map((o) => o.textContent.trim()).filter(Boolean)
        : [];
      await chrome.runtime.sendMessage({
        type: 'OFOQ_JOB_STATUS',
        done: true,
        ok: false,
        debugOptions: sampleOpts,
        message: `تعذر إكمال (${missing.join('، ')}) تلقائياً. خيارات الأصول المتاحة في قيود: [${sampleOpts.join(' | ') || 'فارغة'}]`,
      });
      return;
    }

    // STEP 5: Click Save ("حفظ") silently in the background!
    await reportProgress('saving', `5/5 جاري حفظ ${qoyodRef || 'DE'} في قيود...`);
    const beforeSubmitUrl = window.location.href;
    await chrome.storage.local.set({
      pendingJob: {
        ...pendingJob,
        qoyodRef: qoyodRef || null,
        status: 'submitted',
        submittedFromUrl: beforeSubmitUrl,
      },
    });
    await sleep(300);
    await triggerMainClick(saveBtn);

    // Fallback monitor in case Qoyod submits via AJAX / Turbo without a full page reload
    for (let s = 0; s < 24; s += 1) {
      await sleep(500);
      if (window.location.href !== beforeSubmitUrl) {
        await chrome.runtime.sendMessage({
          type: 'OFOQ_JOB_STATUS',
          done: true,
          ok: true,
          autoSaved: true,
          qoyodRef: qoyodRef || null,
          message: `تم حفظ الإهلاك الرسمي (${qoyodRef || 'DE'}) في قيود بنجاح! جاري التحقق من زيادة مجمع الإهلاك والمصروف...`,
        });
        return;
      }
      const errEl = document.querySelector('.alert-danger, .error-explanation, .field_with_errors, .invalid-feedback, .parsley-errors-list li, .toast-error, .swal2-error');
      if (errEl && isVisible(errEl) && (errEl.textContent || '').trim()) {
        await chrome.runtime.sendMessage({
          type: 'OFOQ_JOB_STATUS',
          done: true,
          ok: false,
          message: `رسالة من قيود: ${(errEl.textContent || '').trim().slice(0, 200)}`,
        });
        return;
      }
      const okToast = document.querySelector('.alert-success, .toast-success');
      if (okToast && isVisible(okToast) && (okToast.textContent || '').trim()) {
        await chrome.runtime.sendMessage({
          type: 'OFOQ_JOB_STATUS',
          done: true,
          ok: true,
          autoSaved: true,
          qoyodRef: qoyodRef || null,
          message: `تم حفظ الإهلاك الرسمي (${qoyodRef || 'DE'}) في قيود بنجاح! جاري التحقق من زيادة مجمع الإهلاك والمصروف...`,
        });
        return;
      }
    }
    await chrome.runtime.sendMessage({
      type: 'OFOQ_JOB_STATUS',
      done: true,
      ok: false,
      message: 'تم الضغط على «حفظ» داخل قيود ولم تستجب الصفحة خلال 12 ثانية. يرجى مراجعة الرصيد أو المحاولة مرة أخرى.',
    });
  } finally {
    window.__ofoqAutofillRunning = false;
  }
})();
