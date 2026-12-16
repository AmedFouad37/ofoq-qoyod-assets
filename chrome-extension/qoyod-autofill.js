// Ofoq Al-Binaa — Official Qoyod Fixed Assets Depreciation Screen Auto-Filler
// Runs strictly inside the user's own logged-in Qoyod tab when triggered by the user from Ofoq app

(async function runQoyodAutofill() {
  const MAX_AGE_MS = 3 * 60 * 1000;

  function normAr(str) {
    return String(str || '')
      .trim()
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[-_/*():]+/g, ' ')
      .replace(/\s+/g, ' ');
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function showBanner(text, tone = 'info', showCancel = true) {
    let el = document.getElementById('ofoq-ext-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ofoq-ext-banner';
      Object.assign(el.style, {
        position: 'fixed',
        top: '12px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: '2147483647',
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        padding: '12px 18px',
        borderRadius: '14px',
        fontFamily: 'Cairo, Segoe UI, Tahoma, sans-serif',
        fontSize: '14px',
        fontWeight: '700',
        direction: 'rtl',
        boxShadow: '0 14px 36px rgba(15,41,66,0.34)',
        maxWidth: '92vw',
      });
      document.body.appendChild(el);
    }

    const palette = {
      info: { bg: '#0f2942', color: '#ffffff', border: '2px solid #c88a2b' },
      success: { bg: '#146c43', color: '#ffffff', border: '2px solid #86efac' },
      warn: { bg: '#9a6700', color: '#ffffff', border: '2px solid #fde68a' },
      error: { bg: '#b42318', color: '#ffffff', border: '2px solid #fecaca' },
    }[tone] || { bg: '#0f2942', color: '#ffffff', border: '2px solid #c88a2b' };

    el.style.background = palette.bg;
    el.style.color = palette.color;
    el.style.border = palette.border;
    el.innerHTML = `<span>⚡ ${text}</span>`;

    if (showCancel) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'إلغاء';
      Object.assign(btn.style, {
        background: 'rgba(255,255,255,0.18)',
        color: '#fff',
        border: '1px solid rgba(255,255,255,0.4)',
        borderRadius: '8px',
        padding: '4px 10px',
        cursor: 'pointer',
        fontWeight: '700',
      });
      btn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'OFOQ_CANCEL_JOB' });
        el.remove();
      });
      el.appendChild(btn);
    }
  }

  function findControlByLabelPatterns(patterns, tagSelector = 'select, input, textarea') {
    const labels = Array.from(document.querySelectorAll('label, th, td, span, div.col-form-label, div.control-label'));
    for (const lbl of labels) {
      if (lbl.children.length > 3) continue;
      const txt = normAr(lbl.textContent);
      if (!txt || txt.length > 60) continue;
      if (!patterns.some((p) => txt.includes(normAr(p)))) continue;

      // 1) Explicit htmlFor
      if (lbl.tagName === 'LABEL' && lbl.htmlFor) {
        const target = document.getElementById(lbl.htmlFor);
        if (target && target.matches(tagSelector)) return target;
      }
      // 2) Inside same form-group / row container
      const container = lbl.closest('.form-group, .row, .field, tr, .mb-3, .input-group, div');
      if (container) {
        const found = container.querySelector(tagSelector);
        if (found) return found;
      }
      // 3) Next sibling container
      let sib = lbl.nextElementSibling;
      for (let i = 0; i < 3 && sib; i += 1) {
        if (sib.matches?.(tagSelector)) return sib;
        const inner = sib.querySelector?.(tagSelector);
        if (inner) return inner;
        sib = sib.nextElementSibling;
      }
    }
    return null;
  }

  function scoreOptionMatch(optText, wantedTokens, exactWanted) {
    const normOpt = normAr(optText);
    const normWanted = normAr(exactWanted);
    if (!normOpt) return 0;
    if (normOpt === normWanted) return 1000;
    if (normOpt.includes(normWanted) || normWanted.includes(normOpt)) return 600;
    let score = 0;
    for (const tok of wantedTokens) {
      if (tok.length >= 2 && normOpt.includes(tok)) {
        // Give extra weight to plate digits (e.g. 1122, 4721)
        score += /^\d{3,4}$/.test(tok) ? 250 : 60;
      }
    }
    return score;
  }

  function setNativeSelectValue(selectEl, wantedCandidates) {
    if (!selectEl || selectEl.tagName !== 'SELECT') return null;
    const opts = Array.from(selectEl.options || []).filter((o) => !o.disabled && String(o.value).trim() !== '');
    if (!opts.length) return null;

    let bestOpt = null;
    let bestScore = 0;
    for (const wanted of wantedCandidates) {
      const tokens = normAr(wanted).split(' ').filter(Boolean);
      for (const opt of opts) {
        const sc = scoreOptionMatch(opt.textContent, tokens, wanted);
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
    return bestOpt.textContent.trim();
  }

  function setDateInputValue(inputEl, isoDate) {
    if (!inputEl) return false;
    // Detect DD-MM-YYYY or DD/MM/YYYY if Qoyod text datepicker expects it, else YYYY-MM-DD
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
    inputEl.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  }

  function findSaveButton() {
    const btns = Array.from(document.querySelectorAll('button, input[type="submit"], a.btn'));
    for (const b of btns) {
      const t = normAr(b.tagName === 'INPUT' ? b.value : b.textContent);
      if (t === 'حفظ' || t === 'save' || t === 'حفظ وترحيل' || t.startsWith('حفظ ')) {
        if (b.offsetParent !== null) return b;
      }
    }
    return null;
  }

  function detectReferenceValue() {
    const refInput = findControlByLabelPatterns(['الرقم المرجعي', 'reference'], 'input');
    if (refInput && refInput.value && refInput.value.trim()) {
      return refInput.value.trim();
    }
    const anyDe = Array.from(document.querySelectorAll('input[type="text"]')).find((i) => /^DE\d+$/i.test((i.value || '').trim()));
    return anyDe ? anyDe.value.trim() : null;
  }

  // Check if there is an active job in storage
  const { pendingJob } = await chrome.storage.local.get('pendingJob');
  if (!pendingJob || Date.now() - Number(pendingJob.createdAt || 0) > MAX_AGE_MS) {
    return;
  }

  // Check if user is on login page
  if (/login|sign_in|users\/sign_in/i.test(window.location.pathname)) {
    showBanner('يرجى تسجيل الدخول إلى حسابك في قيود أولاً ثم سيكمل المساعد تلقائياً.', 'warn');
    return;
  }

  // If the previous step already clicked Save and Qoyod redirected away from /new -> job succeeded!
  if (pendingJob.status === 'submitted') {
    const hasErrorAlert = Boolean(document.querySelector('.alert-danger, .error-explanation, .field_with_errors'));
    if (hasErrorAlert) {
      const errTxt = (document.querySelector('.alert-danger, .error-explanation')?.textContent || '').trim().slice(0, 160);
      showBanner(`أبلغ قيود عن ملاحظة: ${errTxt || 'يرجى مراجعة الحقول'}`, 'error', true);
      await chrome.runtime.sendMessage({
        type: 'OFOQ_JOB_STATUS',
        done: true,
        ok: false,
        message: errTxt || 'ظهرت رسالة خطأ من قيود أثناء الحفظ.',
      });
      return;
    }
    showBanner(`تم حفظ الإهلاك الرسمي ${pendingJob.qoyodRef || 'DE'} في قيود بنجاح! جاري المزامنة...`, 'success', false);
    await chrome.runtime.sendMessage({
      type: 'OFOQ_JOB_STATUS',
      done: true,
      ok: true,
      autoSaved: true,
      qoyodRef: pendingJob.qoyodRef || null,
      returnToApp: true,
      message: `تم حفظ الإهلاك الرسمي (${pendingJob.qoyodRef || 'DE'}) في قيود بنجاح!`,
    });
    return;
  }

  // Wait briefly for Qoyod form DOM to render
  await sleep(600);

  // Check if Qoyod is on Step 1 ("اختر نوع الإهلاك") and needs clicking "إهلاك مسجل"
  const pageText = normAr(document.body.textContent);
  if (pageText.includes(normAr('اختر نوع الإهلاك')) && !findControlByLabelPatterns(['تصنيف الأصل', 'classification'], 'select')) {
    const step1Targets = Array.from(document.querySelectorAll('a, button, label, div, span')).filter((el) => {
      const t = normAr(el.textContent);
      return (t === normAr('إهلاك مسجل') || t === normAr('الخطوة الثانية إهلاك مسجل')) && el.children.length <= 2;
    });
    if (step1Targets.length) {
      showBanner('جاري اختيار «إهلاك مسجل» (الخطوة الأولى)...', 'info');
      step1Targets[0].click();
      await sleep(1200);
    }
  }

  showBanner(`جاري تعبئة شاشة «إهلاك جديد» (${pendingJob.assetName} — ${pendingJob.fromDate} إلى ${pendingJob.toDate})...`, 'info');

  // 1) Grab Qoyod auto-generated Reference (e.g., DE85)
  const qoyodRef = detectReferenceValue();

  // 2) Select Asset Classification ("تصنيف الأصل")
  const catSelect =
    findControlByLabelPatterns(['تصنيف الأصل', 'تصنيف الاصل', 'asset classification', 'classification'], 'select') ||
    document.querySelector('select[name*="category"], select[name*="classification"]');

  if (!catSelect) {
    showBanner('افتح شاشة «الأصول الثابتة ← الإهلاك ← إهلاك جديد» ثم أعد الضغط من التطبيق (أو احفظ رابطها من أيقونة الإضافة).', 'warn');
    return;
  }

  const pickedCat = setNativeSelectValue(catSelect, [
    pendingJob.classification || 'سيارات',
    'سيارات',
    'Fleet',
    'Vehicles',
  ]);
  await chrome.runtime.sendMessage({
    type: 'OFOQ_JOB_STATUS',
    step: 'classification',
    message: `تم اختيار تصنيف الأصل: ${pickedCat || pendingJob.classification}`,
  });

  // Wait for Qoyod AJAX to populate the Asset Name dropdown after Classification changes
  await sleep(1100);

  // 3) Select Asset Name ("اسم الأصل") -> "جميع الأصول" OR specific car!
  const assetSelect =
    findControlByLabelPatterns(['اسم الأصل', 'اسم الاصل', 'asset name'], 'select') ||
    document.querySelector('select[name*="asset"]');

  let pickedAsset = null;
  if (assetSelect) {
    const wantedAssetCandidates =
      pendingJob.runMode === 'single'
        ? [pendingJob.assetName, pendingJob.assetNameEn, pendingJob.sku].filter(Boolean)
        : ['جميع الأصول', 'جميع الاصول', 'All Assets', 'الكل'];

    for (let attempt = 0; attempt < 6; attempt += 1) {
      pickedAsset = setNativeSelectValue(assetSelect, wantedAssetCandidates);
      if (pickedAsset) break;
      await sleep(500);
    }
  }

  // 4) Select Period Type ("نوع فترة الإهلاك") -> "يومي" or "شهري"
  const periodTypeSelect =
    findControlByLabelPatterns(['نوع فترة الإهلاك', 'نوع فتره الاهلاك', 'depreciation period'], 'select') ||
    document.querySelector('select[name*="period"], select[name*="type"]');

  if (periodTypeSelect) {
    setNativeSelectValue(periodTypeSelect, [
      pendingJob.periodTypeLabel || 'يومي',
      pendingJob.calcMethod === 'equal_12' ? 'شهري' : 'يومي',
      'Daily',
      'Monthly',
    ]);
    await sleep(300);
  }

  // 5) Fill From Date ("من") and To Date ("إلى")
  let fromInput = findControlByLabelPatterns(['من', 'from'], 'input');
  let toInput = findControlByLabelPatterns(['إلى', 'الى', 'to'], 'input');

  // Fallback: locate the two visible date/text inputs near "الفترة"
  if (!fromInput || !toInput) {
    const dateInputs = Array.from(
      document.querySelectorAll('input[type="date"], input[name*="from"], input[name*="start"], input[name*="to"], input[name*="end"], input.datepicker')
    ).filter((i) => i.offsetParent !== null);
    if (!fromInput && dateInputs[0]) fromInput = dateInputs[0];
    if (!toInput && dateInputs[1]) toInput = dateInputs[1];
  }

  const fromOk = setDateInputValue(fromInput, pendingJob.fromDate);
  const toOk = setDateInputValue(toInput, pendingJob.toDate);

  const saveBtn = findSaveButton();
  const missing = [];
  if (!pickedCat) missing.push('تصنيف الأصل');
  if (pendingJob.runMode === 'single' && !pickedAsset) missing.push('اسم السيارة');
  if (!fromOk) missing.push('تاريخ من');
  if (!toOk) missing.push('تاريخ إلى');

  if (missing.length) {
    showBanner(`تمت تعبئة أغلب الحقول — يرجى مراجعة (${missing.join('، ')}) ثم اضغط «حفظ»`, 'warn', true);
    if (saveBtn) {
      saveBtn.style.outline = '4px solid #c88a2b';
      saveBtn.style.boxShadow = '0 0 0 6px rgba(200,138,43,0.35)';
    }
    return;
  }

  // Save captured ref onto pendingJob before submit
  const updatedJob = { ...pendingJob, qoyodRef: qoyodRef || null };

  if (pendingJob.autoSave && saveBtn) {
    updatedJob.status = 'submitted';
    await chrome.storage.local.set({ pendingJob: updatedJob });
    showBanner(
      `تمت تعبئة جميع الحقول بنجاح (${qoyodRef || 'DE'} • ${pickedAsset || pendingJob.assetName}) — جاري الضغط على «حفظ» تلقائياً...`,
      'success',
      false
    );
    await sleep(450);
    saveBtn.click();

    // If Qoyod submits via AJAX without page reload, verify after 3.5s
    setTimeout(async () => {
      const check = await chrome.storage.local.get('pendingJob');
      if (check.pendingJob && check.pendingJob.id === updatedJob.id) {
        const hasErr = Boolean(document.querySelector('.alert-danger, .error-explanation, .field_with_errors'));
        if (!hasErr) {
          await chrome.runtime.sendMessage({
            type: 'OFOQ_JOB_STATUS',
            done: true,
            ok: true,
            autoSaved: true,
            qoyodRef: qoyodRef || null,
            returnToApp: true,
            message: `تم حفظ الإهلاك الرسمي (${qoyodRef || 'DE'}) في قيود بنجاح!`,
          });
        }
      }
    }, 3500);
  } else {
    // Pause on Save button for 1-click user confirmation, and auto-sync right after click!
    showBanner(
      `✅ جاهز! تمت تعبئة جميع حقول (${qoyodRef || 'DE'} • ${pickedAsset || pendingJob.assetName}) — اضغط «حفظ» الآن للتأكيد`,
      'success',
      true
    );
    if (saveBtn) {
      saveBtn.style.outline = '4px solid #c88a2b';
      saveBtn.style.boxShadow = '0 0 0 6px rgba(200,138,43,0.4)';
      saveBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      saveBtn.addEventListener(
        'click',
        async () => {
          updatedJob.status = 'submitted';
          await chrome.storage.local.set({ pendingJob: updatedJob });
        },
        { once: true }
      );
    }
  }
})();
