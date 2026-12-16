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

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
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

  function clickRecordedDepreciationCard() {
    // On Qoyod Step 1 ("اختر نوع الإهلاك"), there are two big cards:
    // 1) "إهلاك مسجل" / "الإهلاك المسجل" (Recorded Depreciation — car going downhill with $)
    // 2) "إهلاك مجمع" / "إهلاك يدوي"
    const allEls = Array.from(document.querySelectorAll('a, button, div, label, span, img, p, h3, h4'));
    for (const el of allEls) {
      if (!isVisible(el)) continue;
      const t = normAr(el.textContent);
      if (
        (t === normAr('إهلاك مسجل') ||
          t === normAr('الاهلاك المسجل') ||
          t === normAr('تسجيل اهلاك') ||
          t === 'recorded depreciation' ||
          (t.includes(normAr('إهلاك مسجل')) && t.length < 40)) &&
        !t.includes(normAr('الخطوة الثانية'))
      ) {
        const clickable = el.closest('a, button, .card, [onclick], [data-step], [class*="box"], [class*="option"], [class*="type"]') || el;
        clickable.click();
        return true;
      }
    }

    // Fallback: click the card containing the car-with-dollar image or left/second card under "اختر نوع الإهلاك"
    const imgs = Array.from(document.querySelectorAll('img, svg')).filter((img) => {
      if (!isVisible(img)) return false;
      const rect = img.getBoundingClientRect();
      return rect.width >= 60 && rect.height >= 60 && rect.top > 180;
    });
    if (imgs.length >= 2) {
      // In RTL layout on Qoyod screenshot, the two big cards are side by side; try clicking the one whose container mentions recorded/مسجل, else the first card
      for (const img of imgs) {
        const card = img.closest('a, button, div[onclick], div.card, div') || img;
        if (/مسجل|record|car|depreciat/i.test(`${card.textContent} ${img.getAttribute('src') || ''} ${img.getAttribute('alt') || ''}`)) {
          card.click();
          return true;
        }
      }
      const fallbackCard = imgs[0].closest('a, button, div') || imgs[0];
      fallbackCard.click();
      return true;
    }
    return false;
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
    await sleep(700);

    // STEP 1: If Step 1 ("اختر نوع الإهلاك") is visible, click the "إهلاك مسجل" card FIRST!
    if (isStep1Visible()) {
      await reportProgress('step1', '2/5 اختيار نوع الإهلاك (إهلاك مسجل)...');
      const clicked = clickRecordedDepreciationCard();
      if (!clicked) {
        await chrome.runtime.sendMessage({
          type: 'OFOQ_JOB_STATUS',
          done: true,
          ok: false,
          message: 'تعذر العثور على بطاقة «إهلاك مسجل» في الخطوة الأولى بقيود.',
        });
        return;
      }
      // Wait up to 5 seconds for Step 2 form to become visible
      for (let i = 0; i < 15; i += 1) {
        await sleep(350);
        if (!isStep1Visible() && findVisibleDeForm().form) break;
      }
    }

    const { form, saveBtn } = findVisibleDeForm();
    if (!form || !saveBtn) {
      await chrome.runtime.sendMessage({
        type: 'OFOQ_JOB_STATUS',
        done: true,
        ok: false,
        message: 'لم تظهر حقول الخطوة الثانية «إهلاك مسجل» في قيود بعد. تأكد أن حسابك مسجّل الدخول.',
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
    await chrome.storage.local.set({
      pendingJob: {
        ...pendingJob,
        qoyodRef: qoyodRef || null,
        status: 'submitted',
        submittedFromUrl: window.location.href,
      },
    });
    await sleep(300);
    saveBtn.click();
  } finally {
    window.__ofoqAutofillRunning = false;
  }
})();
