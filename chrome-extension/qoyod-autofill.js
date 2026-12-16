// Ofoq Al-Binaa — Official Qoyod Fixed Assets Depreciation Screen Auto-Filler v1.2.0
// Runs strictly inside the user's own logged-in Qoyod tab when triggered from Ofoq App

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

  function findControlByLabelPatterns(patterns, tagSelector = 'select, input, textarea') {
    const labels = Array.from(document.querySelectorAll('label, th, td, span, div.col-form-label, div.control-label'));
    for (const lbl of labels) {
      if (lbl.children.length > 3) continue;
      const txt = normAr(lbl.textContent);
      if (!txt || txt.length > 60) continue;
      if (!patterns.some((p) => txt.includes(normAr(p)))) continue;

      if (lbl.tagName === 'LABEL' && lbl.htmlFor) {
        const target = document.getElementById(lbl.htmlFor);
        if (target && target.matches(tagSelector)) return target;
      }
      const container = lbl.closest('.form-group, .row, .field, tr, .mb-3, .input-group, div');
      if (container) {
        const found = container.querySelector(tagSelector);
        if (found) return found;
      }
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
        score += /^\d{3,4}$/.test(tok) ? 250 : 60;
      }
    }
    return score;
  }

  async function setNativeSelectValue(selectEl, wantedCandidates) {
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
    inputEl.dispatchEvent(new Event('blur', { bubbles: true }));
    await triggerMainWorld(inputEl, valToSet, true);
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
    if (refInput && refInput.value && refInput.value.trim()) return refInput.value.trim();
    const anyDe = Array.from(document.querySelectorAll('input[type="text"]')).find((i) => /^DE\d+$/i.test((i.value || '').trim()));
    return anyDe ? anyDe.value.trim() : null;
  }

  function findLinkByText(candidates) {
    const links = Array.from(document.querySelectorAll('a, button'));
    for (const cand of candidates) {
      const nc = normAr(cand);
      for (const el of links) {
        const t = normAr(el.textContent);
        if (t === nc || (t.length < 36 && t.includes(nc))) {
          return el;
        }
      }
    }
    return null;
  }

  try {
    const { pendingJob } = await chrome.storage.local.get('pendingJob');
    if (!pendingJob || Date.now() - Number(pendingJob.createdAt || 0) > MAX_AGE_MS) {
      return;
    }

    // Login check
    if (/login|sign_in|users\/sign_in/i.test(window.location.pathname)) {
      showBanner('يرجى تسجيل الدخول إلى حسابك في قيود أولاً وسيكمل المساعد تلقائياً فور الدخول.', 'warn');
      return;
    }

    // Check if previous step already submitted and Qoyod navigated away!
    if (pendingJob.status === 'submitted') {
      const hasErrorAlert = Boolean(document.querySelector('.alert-danger, .error-explanation, .field_with_errors'));
      if (hasErrorAlert) {
        const errTxt = (document.querySelector('.alert-danger, .error-explanation')?.textContent || '').trim().slice(0, 180);
        showBanner(`تنبيه من قيود: ${errTxt || 'يرجى مراجعة الحقول'}`, 'error', true);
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
        message: `تم حفظ الإهلاك الرسمي (${pendingJob.qoyodRef || 'DE'}) في شاشة قيود بنجاح!`,
      });
      return;
    }

    await sleep(550);

    // Check if we are ALREADY on Step 2 ("إهلاك جديد" form with تصنيف الأصل)
    let catSelect =
      findControlByLabelPatterns(['تصنيف الأصل', 'تصنيف الاصل', 'asset classification', 'classification'], 'select') ||
      document.querySelector('select[name*="category"], select[name*="classification"]');

    // If on Step 1 ("اختر نوع الإهلاك"), click "إهلاك مسجل"
    if (!catSelect && normAr(document.body.textContent).includes(normAr('اختر نوع الإهلاك'))) {
      const recBtn = findLinkByText(['إهلاك مسجل', 'اهلاك مسجل', 'Recorded Depreciation']);
      if (recBtn) {
        showBanner('الخطوة 1: جاري اختيار «إهلاك مسجل»...', 'info');
        recBtn.click();
        await sleep(1200);
        catSelect =
          findControlByLabelPatterns(['تصنيف الأصل', 'تصنيف الاصل', 'asset classification', 'classification'], 'select') ||
          document.querySelector('select[name*="category"], select[name*="classification"]');
      }
    }

    // If NOT on "إهلاك جديد" yet (e.g., on Dashboard, Fixed Assets list, or Depreciation list), auto-navigate via Qoyod's own UI links!
    if (!catSelect) {
      // 1) Try clicking "إضافة إهلاك" / "إهلاك جديد" directly (if on Depreciation list page)
      const addDeBtn = findLinkByText(['إضافة إهلاك', 'اضافة اهلاك', 'إهلاك جديد', 'اهلاك جديد', 'New Depreciation', 'Add Depreciation']);
      if (addDeBtn) {
        showBanner('جاري فتح شاشة «إهلاك جديد» في قيود...', 'info');
        addDeBtn.click();
        return;
      }
      // 2) Try clicking "الإهلاك" in sidebar/menu
      const depMenuLink = Array.from(document.querySelectorAll('a')).find((a) => {
        const t = normAr(a.textContent);
        const h = String(a.getAttribute('href') || '');
        return (t === normAr('الإهلاك') || t === normAr('الاهلاك') || t === 'depreciation') && h && h !== '#';
      });
      if (depMenuLink) {
        showBanner('جاري الانتقال إلى قائمة «الإهلاك» في قيود...', 'info');
        depMenuLink.click();
        return;
      }
      // 3) Expand "الأصول الثابتة" in sidebar first, then click "الإهلاك"
      const faMenu = findLinkByText(['الأصول الثابتة', 'الاصول الثابتة', 'Fixed Assets']);
      if (faMenu) {
        showBanner('جاري فتح قائمة «الأصول الثابتة ← الإهلاك»...', 'info');
        faMenu.click();
        await sleep(500);
        const depLink2 = Array.from(document.querySelectorAll('a')).find((a) => {
          const t = normAr(a.textContent);
          const h = String(a.getAttribute('href') || '');
          return (t === normAr('الإهلاك') || t === normAr('الاهلاك') || t === 'depreciation') && h && h !== '#';
        });
        if (depLink2) {
          depLink2.click();
          return;
        }
      }

      showBanner('افتح شاشة «الأصول الثابتة ← الإهلاك ← إهلاك جديد» في قيود، ثم اضغط أيقونة الإضافة لحفظ رابطها تلقائياً.', 'warn');
      return;
    }

    // We ARE on Qoyod's "إهلاك جديد" screen -> save this exact URL automatically for all future runs!
    await chrome.runtime.sendMessage({ type: 'OFOQ_SET_DE_URL', url: window.location.href });

    const qoyodRef = detectReferenceValue();
    showBanner(`جاري تعبئة شاشة «إهلاك جديد» (${qoyodRef || 'DE'} • ${pendingJob.assetName})...`, 'info');

    // 1) Asset Classification
    const pickedCat = await setNativeSelectValue(catSelect, [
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

    await sleep(1200);

    // 2) Asset Name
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
        pickedAsset = await setNativeSelectValue(assetSelect, wantedAssetCandidates);
        if (pickedAsset) break;
        await sleep(500);
      }
    }

    // 3) Depreciation Period Type
    const periodTypeSelect =
      findControlByLabelPatterns(['نوع فترة الإهلاك', 'نوع فتره الاهلاك', 'depreciation period'], 'select') ||
      document.querySelector('select[name*="period"], select[name*="type"]');

    if (periodTypeSelect) {
      await setNativeSelectValue(periodTypeSelect, [
        pendingJob.periodTypeLabel || 'يومي',
        pendingJob.calcMethod === 'equal_12' ? 'شهري' : 'يومي',
        'Daily',
        'Monthly',
      ]);
      await sleep(350);
    }

    // 4) From / To Dates
    let fromInput = findControlByLabelPatterns(['من', 'from'], 'input');
    let toInput = findControlByLabelPatterns(['إلى', 'الى', 'to'], 'input');
    if (!fromInput || !toInput) {
      const dateInputs = Array.from(
        document.querySelectorAll('input[type="date"], input[name*="from"], input[name*="start"], input[name*="to"], input[name*="end"], input.datepicker')
      ).filter((i) => i.offsetParent !== null);
      if (!fromInput && dateInputs[0]) fromInput = dateInputs[0];
      if (!toInput && dateInputs[1]) toInput = dateInputs[1];
    }

    const fromOk = await setDateInputValue(fromInput, pendingJob.fromDate);
    const toOk = await setDateInputValue(toInput, pendingJob.toDate);
    const saveBtn = findSaveButton();

    const missing = [];
    if (!pickedCat) missing.push('تصنيف الأصل');
    if (pendingJob.runMode === 'single' && !pickedAsset) missing.push('اسم السيارة');
    if (!fromOk) missing.push('من');
    if (!toOk) missing.push('إلى');

    if (missing.length) {
      showBanner(`تمت تعبئة باقي الحقول — يرجى مراجعة (${missing.join('، ')}) ثم اضغط «حفظ»`, 'warn', true);
      if (saveBtn) {
        saveBtn.style.outline = '4px solid #c88a2b';
        saveBtn.style.boxShadow = '0 0 0 6px rgba(200,138,43,0.35)';
      }
      return;
    }

    const updatedJob = { ...pendingJob, qoyodRef: qoyodRef || null };

    if (pendingJob.autoSave && saveBtn) {
      updatedJob.status = 'submitted';
      await chrome.storage.local.set({ pendingJob: updatedJob });
      showBanner(
        `✅ تمت تعبئة جميع الحقول (${qoyodRef || 'DE'} • ${pickedAsset || pendingJob.assetName}) — جاري الحفظ في قيود...`,
        'success',
        false
      );
      await sleep(500);
      saveBtn.click();
    } else {
      showBanner(
        `✅ تمت تعبئة جميع الحقول (${qoyodRef || 'DE'} • ${pickedAsset || pendingJob.assetName}) — اضغط «حفظ» الآن للتأكيد`,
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
  } finally {
    window.__ofoqAutofillRunning = false;
  }
})();
