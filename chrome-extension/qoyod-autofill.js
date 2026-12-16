// Ofoq Al-Binaa — Official Qoyod Fixed Assets Depreciation Screen Auto-Filler v1.3.0
// Strictly scoped to the Qoyod Depreciation form with MAIN-world jQuery/Select2/Datepicker & custom dropdown support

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
        fontSize: '13.5px',
        fontWeight: '700',
        direction: 'rtl',
        boxShadow: '0 14px 36px rgba(15,41,66,0.34)',
        maxWidth: '94vw',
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

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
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

  function findTargetForm() {
    const saveBtn = findSaveButton(document);
    if (saveBtn) {
      const form = saveBtn.closest('form');
      if (form) return { form, saveBtn };
    }
    const forms = Array.from(document.querySelectorAll('form')).filter((f) => {
      const txt = normAr(f.textContent);
      return txt.includes(normAr('تصنيف الأصل')) || txt.includes(normAr('نوع فترة الإهلاك')) || txt.includes('depreciation');
    });
    if (forms.length) return { form: forms[0], saveBtn: findSaveButton(forms[0]) || saveBtn };
    return { form: null, saveBtn };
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

      // Walk up up to 4 levels within the form to handle Bootstrap col-md-3 / col-md-9 layouts
      let parent = lbl.parentElement;
      for (let depth = 0; depth < 4 && parent && parent !== scope; depth += 1) {
        const candidates = Array.from(parent.querySelectorAll(tagSelector));
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1 && depth > 0) {
          // Prefer visible or select2-backed control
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
        score += /^\d{3,4}$/.test(tok) ? 300 : 70;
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

    inputEl.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (nativeSetter) nativeSetter.call(inputEl, valToSet);
    else inputEl.value = valToSet;

    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    await triggerMainWorld(inputEl, valToSet, true);
    inputEl.dispatchEvent(new Event('blur', { bubbles: true }));
    return Boolean(inputEl.value && inputEl.value.trim());
  }

  function findLinkByText(candidates) {
    const links = Array.from(document.querySelectorAll('a, button'));
    for (const cand of candidates) {
      const nc = normAr(cand);
      for (const el of links) {
        const t = normAr(el.textContent);
        if (t === nc || (t.length < 36 && t.includes(nc))) return el;
      }
    }
    return null;
  }

  try {
    const { pendingJob } = await chrome.storage.local.get('pendingJob');
    if (!pendingJob || Date.now() - Number(pendingJob.createdAt || 0) > MAX_AGE_MS) {
      return;
    }

    if (/login|sign_in|users\/sign_in/i.test(window.location.pathname)) {
      showBanner('يرجى تسجيل الدخول إلى حسابك في قيود أولاً.', 'warn');
      return;
    }

    // Post-submit verification: ONLY treat as succeeded if Qoyod ACTUALLY left the /new form URL and has no error alerts!
    if (pendingJob.status === 'submitted') {
      const stillOnNewForm =
        pendingJob.submittedFromUrl && window.location.href === pendingJob.submittedFromUrl;
      const formCheck = findTargetForm();
      const hasErrorEl = document.querySelector('.alert-danger, .error-explanation, .field_with_errors, .invalid-feedback, .parsley-errors-list li');

      if (stillOnNewForm || (formCheck.form && formCheck.saveBtn) || hasErrorEl) {
        const errText = (hasErrorEl?.textContent || '').trim().slice(0, 180);
        showBanner(
          errText
            ? `لم يحفظ قيود بعد: ${errText} — راجع الحقول ثم اضغط «حفظ»`
            : 'لم تكتمل عملية الحفظ في قيود بعد — راجع الحقول المعبّأة ثم اضغط «حفظ»',
          'warn',
          true
        );
        // Keep listening in case the user manually clicks Save now
        if (formCheck.saveBtn) {
          formCheck.saveBtn.style.outline = '4px solid #c88a2b';
        }
        return;
      }

      // Qoyod genuinely redirected away from the /new form!
      showBanner(`✅ تم حفظ الإهلاك الرسمي (${pendingJob.qoyodRef || 'DE'}) في قيود! جاري المزامنة...`, 'success', false);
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

    await sleep(600);

    // Check Step 1 -> Step 2 ("اختر نوع الإهلاك" -> "إهلاك مسجل")
    let { form, saveBtn } = findTargetForm();
    if (!form && normAr(document.body.textContent).includes(normAr('اختر نوع الإهلاك'))) {
      const recBtn = findLinkByText(['إهلاك مسجل', 'اهلاك مسجل', 'Recorded Depreciation']);
      if (recBtn) {
        showBanner('الخطوة 1: جاري اختيار «إهلاك مسجل»...', 'info');
        recBtn.click();
        await sleep(1200);
        ({ form, saveBtn } = findTargetForm());
      }
    }

    // Auto-navigate via Qoyod menu if not yet on "إهلاك جديد"
    if (!form) {
      const addDeBtn = findLinkByText(['إضافة إهلاك', 'اضافة اهلاك', 'إهلاك جديد', 'اهلاك جديد', 'New Depreciation', 'Add Depreciation']);
      if (addDeBtn) {
        showBanner('جاري فتح شاشة «إهلاك جديد» في قيود...', 'info');
        addDeBtn.click();
        return;
      }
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
      showBanner('افتح شاشة «الأصول الثابتة ← الإهلاك ← إهلاك جديد» في قيود ثم أعد المحاولة.', 'warn');
      return;
    }

    // Save exact DE creation URL for all future runs
    await chrome.runtime.sendMessage({ type: 'OFOQ_SET_DE_URL', url: window.location.href });

    // Scope ALL control discovery strictly inside the DE form!
    const allSelects = Array.from(form.querySelectorAll('select'));
    const allVisibleInputs = Array.from(
      form.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"])')
    ).filter(isVisible);

    // Grab DE reference (e.g., DE85) from the reference input
    const refInput =
      findControlInRow(form, ['الرقم المرجعي', 'reference'], ['الرقم المرجعي'], 'input') ||
      allVisibleInputs.find((i) => /^DE\d+$/i.test((i.value || '').trim()));
    const qoyodRef = refInput && refInput.value ? refInput.value.trim() : null;

    // 1) Asset Classification select
    const catSelect =
      findControlInRow(form, ['تصنيف الأصل', 'تصنيف الاصل'], ['تصنيف الاصل', 'classification'], 'select') ||
      allSelects[0] ||
      null;

    // 2) Asset Name select
    const assetSelect =
      findControlInRow(form, ['اسم الأصل', 'اسم الاصل'], ['اسم الاصل', 'asset name'], 'select') ||
      allSelects[1] ||
      null;

    // 3) Period Type select
    const periodTypeSelect =
      findControlInRow(form, ['نوع فترة الإهلاك', 'نوع فتره الاهلاك'], ['فتره الاهلاك', 'period'], 'select') ||
      allSelects[2] ||
      null;

    // 4) From & To Date inputs (STRICT exact label match for 'من' / 'إلى', falling back to the 2 non-reference inputs!)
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

    showBanner(`جاري تعبئة ${qoyodRef || 'DE'} (${pendingJob.assetName} • ${pendingJob.fromDate} ← ${pendingJob.toDate})...`, 'info');

    // Fill Step 1: Classification
    const pickedCat = await setSelectValue(catSelect, [
      pendingJob.classification || 'سيارات',
      'سيارات',
      'Fleet',
      'Vehicles',
    ]);
    await sleep(1300); // Wait for Qoyod AJAX to load cars under the chosen classification

    // Fill Step 2: Asset Name ("جميع الأصول" or exact single car!)
    let pickedAsset = null;
    if (assetSelect) {
      const wantedAssetCandidates =
        pendingJob.runMode === 'single'
          ? [pendingJob.assetName, pendingJob.assetNameEn, pendingJob.sku].filter(Boolean)
          : ['جميع الأصول', 'جميع الاصول', 'All Assets', 'الكل'];

      for (let attempt = 0; attempt < 6; attempt += 1) {
        pickedAsset = await setSelectValue(assetSelect, wantedAssetCandidates);
        if (pickedAsset) break;
        await sleep(500);
      }
    }

    // Fill Step 3: Period Type ("يومى" / "يومي" / "شهري")
    const pickedPeriod = await setSelectValue(periodTypeSelect, [
      pendingJob.periodTypeLabel || 'يومي',
      pendingJob.calcMethod === 'equal_12' ? 'شهري' : 'يومي',
      'يومى',
      'Daily',
      'Monthly',
    ]);
    await sleep(400);

    // Fill Step 4: From & To dates
    const fromOk = await setDateInputValue(fromInput, pendingJob.fromDate);
    const toOk = await setDateInputValue(toInput, pendingJob.toDate);
    await sleep(250);

    const statusSummary = `التصنيف:${pickedCat ? '✓' : '✗'} | الأصل:${pickedAsset ? '✓' : '✗'} | الفترة:${pickedPeriod ? '✓' : '✗'} | من:${fromOk ? '✓' : '✗'} | إلى:${toOk ? '✓' : '✗'}`;

    const missing = [];
    if (!pickedCat) missing.push('تصنيف الأصل');
    if (pendingJob.runMode === 'single' && !pickedAsset) missing.push('اسم السيارة');
    if (!fromOk) missing.push('من');
    if (!toOk) missing.push('إلى');

    if (missing.length) {
      showBanner(`توقف للمراجعة (${statusSummary}) — يرجى إكمال: ${missing.join('، ')} ثم اضغط «حفظ»`, 'warn', true);
      if (saveBtn) {
        saveBtn.style.outline = '4px solid #c88a2b';
        saveBtn.style.boxShadow = '0 0 0 6px rgba(200,138,43,0.4)';
        saveBtn.addEventListener(
          'click',
          async () => {
            await chrome.storage.local.set({
              pendingJob: { ...pendingJob, qoyodRef, status: 'submitted', submittedFromUrl: window.location.href },
            });
          },
          { once: true }
        );
      }
      return;
    }

    const updatedJob = {
      ...pendingJob,
      qoyodRef: qoyodRef || null,
      submittedFromUrl: window.location.href,
    };

    if (pendingJob.autoSave && saveBtn) {
      updatedJob.status = 'submitted';
      await chrome.storage.local.set({ pendingJob: updatedJob });
      showBanner(`✅ ${statusSummary} — جاري الحفظ الآن في قيود (${qoyodRef || 'DE'})...`, 'success', false);
      await sleep(500);
      saveBtn.click();
    } else {
      showBanner(`✅ جاهز (${statusSummary}) — اضغط «حفظ» الآن للتأكيد`, 'success', true);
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
