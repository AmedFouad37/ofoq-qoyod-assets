// Ofoq Al-Binaa — Manifest V3 Background Service Worker v1.7.0
// 100% First-Party Minimized Engine + Automatic Seamless Qoyod Login & Auto-Resume:
// - Opens Qoyod directly in a minimized background popup (sends all first-party SameSite/RememberMe cookies!)
// - If Qoyod session expired: auto-signs in silently (using locally saved credentials or Chrome autofill + Remember Me,
//   never bypassing CAPTCHA); if human login is ever needed once, shows the sign-in box and IMMEDIATELY minimizes &
//   completes DE posting automatically the instant login finishes!
// - Resolves Asset IDs & submits DE form 100% first-party inside Qoyod's MAIN world, then auto-closes the window.

const DEFAULT_DE_URL = 'https://app.qoyod.com/tenant/depreciations/new';
const EXT_VERSION = '1.7.8';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isLoginUrl(url) {
  return /\/login|\/sign_in|\/users\/sign_in/i.test(String(url || ''));
}

function waitForTabComplete(tabId, timeoutMs = 16000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (tab) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(timer);
      resolve(tab || null);
    };
    const onUpd = (id, info, tab) => {
      if (id === tabId && info.status === 'complete') finish(tab);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.tabs
      .get(tabId)
      .then((t) => {
        if (t && t.status === 'complete' && t.url && !t.url.startsWith('about:')) finish(t);
      })
      .catch(() => finish(null));
  });
}

// Runs in MAIN world on Qoyod page to check if login form is shown and optionally auto-submit saved/autofilled credentials
function qoyodMainWorldCheckOrAutoLogin(savedAuth) {
  return (async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const isVis = (el) => {
      if (!el || el.nodeType !== 1) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hidden) return false;
        const st = window.getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
        cur = cur.parentElement;
      }
      return true;
    };

    const hasDeForm = Boolean(
      document.querySelector('select[name="depreciation[asset_classifications][]"]') ||
        document.querySelector('input[name="depreciation[depreciation_type]"]')
    );
    const passInp = document.querySelector('input[type="password"]');
    if (hasDeForm || (!passInp && !/sign_in|login/i.test(window.location.pathname))) {
      return { state: 'authenticated', url: window.location.href };
    }

    // Always pre-check "Remember me / تذكرني" so Qoyod keeps the session alive long-term
    const rememberBox = document.querySelector(
      'input[type="checkbox"][name*="remember"], input[type="checkbox"][id*="remember"]'
    );
    if (rememberBox && !rememberBox.checked) {
      rememberBox.checked = true;
      rememberBox.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // Respect CAPTCHAs strictly: never attempt automated submission if any CAPTCHA/challenge is present
    const captchaEl = document.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile'
    );
    if (captchaEl && isVis(captchaEl)) {
      return { state: 'needs_user_login', reason: 'captcha' };
    }

    // Wait briefly in case Chrome Password Manager autofills email/password
    await sleep(850);

    const form = passInp?.closest('form') || document.querySelector('form');
    const emailInp =
      (form &&
        form.querySelector(
          'input[type="email"], input[name*="email"], input[id*="email"], input[type="text"][name*="user"]'
        )) ||
      document.querySelector('input[type="email"], input[name*="email"]');

    if (!emailInp || !passInp) {
      return { state: 'needs_user_login', reason: 'no_inputs' };
    }

    const setInputVal = (inp, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(inp, val);
      else inp.value = val;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    };

    if (savedAuth?.email && savedAuth?.password) {
      setInputVal(emailInp, savedAuth.email);
      setInputVal(passInp, savedAuth.password);
    }

    const hasEmail = Boolean((emailInp.value || '').trim());
    const hasPass = Boolean((passInp.value || '').trim());
    if (!hasEmail || !hasPass) {
      return { state: 'needs_user_login', reason: 'no_credentials' };
    }

    const submitBtn =
      (form && form.querySelector('input[type="submit"], button[type="submit"], button[name="button"]')) ||
      document.querySelector('input[type="submit"], button[type="submit"]');

    if (!submitBtn) {
      return { state: 'needs_user_login', reason: 'no_submit_btn' };
    }

    submitBtn.click();
    return { state: 'submitted_login' };
  })();
}

// Executed DIRECTLY inside Qoyod's MAIN world on /tenant/depreciations/new (100% first-party!)
function qoyodMainWorldFillAndSubmit(cfg) {
  return (async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const normAr = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/[*:\-_/()]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const isVis = (el) => {
      if (!el || el.nodeType !== 1) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hidden) return false;
        const st = window.getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
        cur = cur.parentElement;
      }
      return true;
    };

    const scoreMatch = (optText, wantedList) => {
      const nOpt = normAr(optText);
      if (!nOpt || nOpt === normAr('يرجى الاختيار') || nOpt === 'please select') return 0;
      let best = 0;
      for (const w of wantedList) {
        if (!w) continue;
        const nW = normAr(w);
        if (!nW) continue;
        if (nOpt === nW) best = Math.max(best, 1000);
        else if (nOpt.includes(nW) || nW.includes(nOpt)) best = Math.max(best, 650);
        else {
          let sc = 0;
          for (const tok of nW.split(' ').filter(Boolean)) {
            if (tok.length >= 2 && nOpt.includes(tok)) sc += /^\d{3,4}$/.test(tok) ? 400 : 75;
          }
          best = Math.max(best, sc);
        }
      }
      return best;
    };

    const $ = window.jQuery || window.$ || null;

    // Wait up to 4s for form DOM to be ready
    let form = null;
    for (let w = 0; w < 14; w += 1) {
      const postingTypeInp = document.querySelector('input[name="depreciation[depreciation_type]"][value="posting"]');
      form =
        postingTypeInp?.closest('form') ||
        document.querySelector('select[name="depreciation[asset_classifications][]"]')?.closest('form') ||
        null;
      if (form) break;
      await sleep(300);
    }

    if (!form) {
      return { ok: false, error: `لم يتم العثور على نموذج إهلاك مسجل في صفحة قيود (${window.location.pathname}).` };
    }

    // STEP 1: Advance from Step 1 ("اختر نوع الإهلاك") to Step 2 ("إهلاك مسجل") if form is currently hidden
    if (!isVis(form)) {
      const candidates = [];
      const seen = new Set();
      const addCand = (el, prio) => {
        if (!el || seen.has(el) || !isVis(el)) return;
        if (el.closest('nav, header, aside, .sidebar, .navbar')) return;
        const t = normAr(el.textContent);
        if (t.includes(normAr('الخطوة الاولى')) || t.includes(normAr('الخطوة الثانية'))) return;
        seen.add(el);
        candidates.push({ el, prio });
      };

      // Check elements with jQuery click handlers or onclick attributes first!
      for (const el of document.querySelectorAll('a, button, label, div, li, span, img, svg')) {
        if (!isVis(el) || el.closest('nav, header, aside, .sidebar, .navbar')) continue;
        const t = normAr(el.textContent);
        const hint = `${el.id} ${el.className} ${el.getAttribute('onclick') || ''} ${el.getAttribute('data-type') || ''} ${el.getAttribute('data-target') || ''}`;
        const hasJqClick = Boolean($ && $._data && $._data(el, 'events')?.click);
        if (/posting|recorded/i.test(hint)) {
          addCand(el, hasJqClick ? 0 : 1);
        } else if (hasJqClick && t.length < 140 && !t.includes(normAr('رجوع'))) {
          addCand(el, t.includes(normAr('مسجل')) ? 1 : 2);
        } else if (t && t.length < 75 && (t.includes(normAr('إهلاك مسجل')) || t.includes(normAr('اهلاك مسجل')) || t.includes('recorded'))) {
          const card = el.closest('a, button, [onclick], [data-type], .card, [class*="box"], [class*="option"]') || el;
          addCand(card, 2);
        }
      }
      for (const m of document.querySelectorAll('img, svg')) {
        if (!isVis(m) || m.closest('nav, header, aside, .sidebar, .navbar')) continue;
        const card = m.closest('a, button, [onclick], [data-type], .card, [class*="box"], div') || m;
        const hint = `${card.textContent} ${card.className} ${m.getAttribute('src') || ''}`;
        addCand(card, /record|car|vehicle|posting|مسجل/i.test(hint) ? 3 : 4);
      }

      candidates.sort((a, b) => a.prio - b.prio);
      for (const c of candidates.slice(0, 8)) {
        try {
          c.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
          c.el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
          c.el.click();
        } catch {}
        if ($) { try { $(c.el).trigger('click'); } catch {} }
        for (let i = 0; i < 6; i += 1) {
          await sleep(220);
          if (isVis(form)) break;
        }
        if (isVis(form)) break;
        // If we accidentally opened the OTHER Step-2 form, return to Step 1 and try next candidate
        const step1Tab = Array.from(document.querySelectorAll('a, button, div, span, li')).find(
          (e) => e.children.length <= 2 && normAr(e.textContent).includes(normAr('الخطوة الاولى')) && isVis(e)
        );
        if (step1Tab) {
          try { step1Tab.click(); } catch {}
          await sleep(250);
        }
      }
    }

    const catSel = form.querySelector('select[name="depreciation[asset_classifications][]"]') || form.querySelectorAll('select')[0];
    const assetSel = form.querySelector('select[name="depreciation[fixed_assets][]"]') || form.querySelectorAll('select')[1];
    const periodSel = form.querySelector('select[name="depreciation[depreciation_run]"]') || form.querySelectorAll('select')[2];
    const fromInp = form.querySelector('input[name="depreciation[from_date]"]');
    const toInp = form.querySelector('input[name="depreciation[to_date]"]');
    const refInp = form.querySelector('input[name="depreciation[reference]"]');

    // Prefer a VISIBLE "حفظ" button (even if <button type="button"> or <a>!) before falling back to hidden submit inputs
    const allFormBtns = Array.from(form.querySelectorAll('button, input[type="submit"], input[type="button"], a.btn'));
    const saveBtn =
      allFormBtns.find((b) => isVis(b) && /^(?:حفظ|save)/i.test(normAr(b.tagName === 'INPUT' ? b.value : b.textContent))) ||
      allFormBtns.find((b) => /^(?:حفظ|save)/i.test(normAr(b.tagName === 'INPUT' ? b.value : b.textContent))) ||
      form.querySelector('input[type="submit"][name="commit"]') ||
      form.querySelector('button[type="submit"], input[type="submit"]');

    if (!catSel || !assetSel || !periodSel || !fromInp || !toInp || !saveBtn) {
      return {
        ok: false,
        error: `حقل مفقود في نموذج قيود (cat=${!!catSel}, asset=${!!assetSel}, period=${!!periodSel}, from=${!!fromInp}, to=${!!toInp}, save=${!!saveBtn})`,
      };
    }

    // Real Select2 v4 (single, multiple, & remote AJAX search) + Bootstrap Multiselect / Selectpicker helper!
    // NOTE: Select2 v4 binds selection to `mouseup` (with `which: 1`) on `.select2-results__option[aria-selected]`!
    const rebuildWidgetIfNeeded = (sel) => {
      if (!$) return;
      const $s = $(sel);
      try { if (typeof $s.multiselect === 'function') $s.multiselect('rebuild'); } catch {}
      try { if (typeof $s.selectpicker === 'function') $s.selectpicker('refresh'); } catch {}
      try { if ($s.data('chosen')) $s.trigger('chosen:updated'); } catch {}
    };

    const waitSelect2LoadingDone = async (s2, maxMs = 3200) => {
      const steps = Math.ceil(maxMs / 160);
      for (let i = 0; i < steps; i += 1) {
        const container = s2?.$results?.[0] || document.querySelector('.select2-container--open .select2-results__options');
        const loading = container?.querySelector('.loading-results, .select2-results__option--load-more');
        const txt = normAr(container?.textContent || '');
        if (!loading && !txt.includes(normAr('جاري البحث')) && !txt.includes('searching')) break;
        await sleep(160);
      }
    };

    const selectViaRealWidgetSearch = async (sel, { wantedCandidates = [], searchQueries = [], excludePatterns = [] }) => {
      const s2 = $ ? $(sel).data('select2') : null;

      // Step A: Clear all pre-selected values (e.g. "جميع التصنيفات" / "All") cleanly first!
      for (const opt of sel.options) opt.selected = false;
      if ($) {
        try {
          $(sel).val(sel.multiple ? [] : '').trigger('change');
        } catch {}
      }
      await sleep(180);

      // Step B: Real Select2 open + search + `mouseup (which: 1)` on `.select2-results__option`!
      if (s2) {
        const queriesToTry = searchQueries.length ? searchQueries : [''];
        for (const q of queriesToTry) {
          try {
            $(sel).select2('open');
            await sleep(220);

            const searchField =
              s2.$dropdown?.find('input.select2-search__field')?.[0] ||
              s2.$selection?.find('input.select2-search__field')?.[0] ||
              s2.$container?.find('input.select2-search__field')?.[0] ||
              sel.parentElement?.querySelector('input.select2-search__field') ||
              document.querySelector('.select2-container--open input.select2-search__field');

            if (searchField && q !== '') {
              searchField.focus();
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
              if (setter) setter.call(searchField, q);
              else searchField.value = q;
              searchField.dispatchEvent(new Event('input', { bubbles: true }));
              searchField.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
              if ($) { try { $(searchField).trigger('input').trigger('keyup'); } catch {} }
              await sleep(350);
            }

            await waitSelect2LoadingDone(s2, 3200);

            const resultsRoot = s2.$results?.[0] || document.querySelector('.select2-container--open .select2-results__options');
            const liList = resultsRoot
              ? Array.from(resultsRoot.querySelectorAll('.select2-results__option'))
              : [];

            let bestLi = null;
            let bestSc = 0;
            for (const li of liList) {
              if (li.getAttribute('aria-disabled') === 'true' || li.classList.contains('loading-results') || li.classList.contains('select2-results__message')) {
                continue;
              }
              const liTxt = (li.textContent || '').trim();
              const nTxt = normAr(liTxt);
              if (!nTxt || nTxt === normAr('يرجى الاختيار') || nTxt.includes(normAr('لا توجد نتائج')) || nTxt.includes('no results')) {
                continue;
              }
              if (excludePatterns.some((ex) => nTxt === normAr(ex) || nTxt.includes(normAr(ex)))) {
                continue;
              }
              const sc = scoreMatch(liTxt, wantedCandidates);
              if (sc > bestSc) {
                bestSc = sc;
                bestLi = li;
              }
            }

            if (bestLi && bestSc >= 60) {
              if (bestLi.getAttribute('aria-selected') !== 'true') {
                bestLi.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
                bestLi.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
                bestLi.click();
                if ($) {
                  try {
                    $(bestLi).trigger($.Event('mousedown', { which: 1 })).trigger($.Event('mouseup', { which: 1 }));
                  } catch {}
                }
                await sleep(280);
              }
              try { $(sel).select2('close'); } catch {}
              const hasSelection = Array.from(sel.selectedOptions || []).some(
                (o) => o.value && !/^all$/i.test(o.value) && normAr(o.textContent) !== normAr('يرجى الاختيار')
              ) || (excludePatterns.length === 0 && sel.selectedOptions?.length > 0);
              if (hasSelection) {
                return { ok: true, via: 'select2_ui', value: sel.value, text: (bestLi.textContent || '').trim() };
              }
            }
          } catch {}
        }
        try { $(sel).select2('close'); } catch {}
      }

      // Step C: Check Bootstrap Multiselect / custom checkbox dropdowns
      const wrap = sel.closest('.form-group, .col-sm-8, .col-md-8, .col-lg-8, .input-group') || sel.parentElement;
      const menuCheckboxes = wrap
        ? Array.from(
            wrap.querySelectorAll(
              '.multiselect-container input[type="checkbox"], .multiselect-container input[type="radio"], .ms-drop input[type="checkbox"]'
            )
          )
        : [];
      if (menuCheckboxes.length > 0) {
        for (const cb of menuCheckboxes) {
          if (cb.checked) { try { cb.click(); } catch {} }
        }
        await sleep(80);
        let bestCb = null;
        let bestCbSc = 0;
        for (const cb of menuCheckboxes) {
          const lblTxt = (cb.closest('label')?.textContent || '').trim();
          if (excludePatterns.some((ex) => normAr(lblTxt).includes(normAr(ex)))) continue;
          const sc = scoreMatch(lblTxt, wantedCandidates);
          if (sc > bestCbSc) {
            bestCbSc = sc;
            bestCb = cb;
          }
        }
        if (bestCb && bestCbSc >= 60) {
          if (!bestCb.checked) { try { bestCb.click(); } catch {} }
          await sleep(150);
          return { ok: true, via: 'checkbox_ui', value: bestCb.value };
        }
      }

      // Step D: Match existing <option> on underlying <select>
      let bestOpt = null;
      let bestOptSc = 0;
      for (const o of sel.options) {
        const oTxt = (o.textContent || '').trim();
        if (excludePatterns.some((ex) => normAr(oTxt).includes(normAr(ex)) || normAr(o.value) === normAr(ex))) continue;
        const sc = scoreMatch(oTxt, wantedCandidates);
        if (sc > bestOptSc) {
          bestOptSc = sc;
          bestOpt = o;
        }
      }
      if (bestOpt && bestOptSc >= 60) {
        const strVal = String(bestOpt.value);
        for (const opt of sel.options) opt.selected = String(opt.value) === strVal;
        if (!sel.multiple) sel.value = strVal;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        if ($) {
          const $s = $(sel);
          try { if (typeof $s.multiselect === 'function') { $s.multiselect('deselectAll', false); $s.multiselect('select', strVal, true); } } catch {}
          try { if (typeof $s.selectpicker === 'function') { $s.selectpicker('deselectAll'); $s.selectpicker('val', sel.multiple ? [strVal] : strVal); $s.selectpicker('refresh'); } } catch {}
          try { $s.val(sel.multiple ? [strVal] : strVal).trigger('change'); } catch {}
          if (s2) {
            try {
              const dataPayload = { id: strVal, text: bestOpt.textContent.trim(), element: bestOpt, selected: true };
              if (typeof s2.trigger === 'function') s2.trigger('select', { data: dataPayload });
              else $s.trigger($.Event('select2:select', { params: { data: dataPayload } }));
            } catch {}
          }
        }
        return { ok: true, via: 'native_option', value: strVal, text: bestOpt.textContent.trim() };
      }

      return { ok: false };
    };

    // Exact Bootstrap-Select (`selectpicker` + `liveSearch` + `all`) exclusive selector!
    // Qoyod uses `<select class="selectpicker filter-select-list" multiple="multiple">` with a fake `<option value="All">`.
    // Passing `All` to Qoyod fails with "Entry must have at least one credit amount" — we MUST select real numeric ID(s) only!
    const setSelectpickerExclusively = async (sel, valuesArr) => {
      const vals = (Array.isArray(valuesArr) ? valuesArr : [valuesArr]).map(String).filter(Boolean);
      for (const opt of sel.options) {
        opt.selected = vals.includes(String(opt.value));
      }
      if (!sel.multiple && vals.length) sel.value = vals[0];

      if ($) {
        const $s = $(sel);
        if (typeof $s.selectpicker === 'function') {
          try { $s.selectpicker('refresh'); } catch {}
          try { $s.selectpicker('deselectAll'); } catch {}
          try { $s.selectpicker('val', sel.multiple ? vals : vals[0]); } catch {}
          try { $s.selectpicker('render'); } catch {}
          // Enforce again in case Qoyod's custom `all` plugin auto-toggled "All" on!
          for (const opt of sel.options) {
            if (/^all$/i.test(opt.value) && !vals.includes(opt.value)) opt.selected = false;
            else if (vals.includes(String(opt.value))) opt.selected = true;
          }
          try { $s.trigger('changed.bs.select'); } catch {}
        } else {
          try { $s.val(sel.multiple ? vals : vals[0]); } catch {}
        }
        try { $s.trigger('change'); } catch {}
      }
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(180);
    };

    // STEP 2: Pick Classification ("السيارات") using exact numeric ID via `selectpicker` (NEVER "All"!)
    let bestCatOpt = null;
    let bestCatSc = 0;
    for (const o of catSel.options) {
      if (!o.value || /^all$/i.test(o.value) || normAr(o.textContent).includes(normAr('جميع التصنيفات'))) continue;
      const sc = scoreMatch(o.textContent, [cfg.classification || 'سيارات', 'السيارات', 'سيارات', 'Fleet', 'Vehicles']);
      if (sc > bestCatSc) {
        bestCatSc = sc;
        bestCatOpt = o;
      }
    }
    if (!bestCatOpt || bestCatSc < 60) {
      return { ok: false, error: 'تعذر إيجاد تصنيف الأصل (السيارات) داخل قيود.' };
    }
    const chosenCatId = String(bestCatOpt.value);
    await setSelectpickerExclusively(catSel, [chosenCatId]);

    // Wait up to 4s for Qoyod's `changed.bs.select` / `change` handler to load the 28 real cars into `#depreciation_fixed_assets_`
    for (let w = 0; w < 16; w += 1) {
      await sleep(250);
      const freshAsset = form.querySelector('select[name="depreciation[fixed_assets][]"]');
      const realOptCount = freshAsset
        ? Array.from(freshAsset.options).filter((o) => /^\d+$/.test(String(o.value))).length
        : 0;
      if (realOptCount > 0) break;
    }

    const liveAssetSel = form.querySelector('select[name="depreciation[fixed_assets][]"]') || assetSel;

    // Universal visible dropdown widget clicker (works for ANY JS dropdown: multipleSelect, SumoSelect, fSelect, Bootstrap-Select, Bootstrap Multiselect, Chosen, Selectize, custom divs!)
    const clickVisibleDropdownBoxAndPick = async (sel, wantedList, searchTokens = [], targetVal = '') => {
      const row = sel.closest('.form-group, .row, .col-sm-8, .col-md-8, .col-lg-8, .input-group') || sel.parentElement;
      if (!row) return false;

      // Find the visible clickable trigger box next to `sel` (e.g. button/div showing "يرجى الاختيار" or sibling widget)
      const sibling = sel.nextElementSibling;
      const triggerEl =
        (sibling && isVis(sibling) && (sibling.querySelector('button, .ms-choice, .fs-label-wrap, .CaptionCont, .selectize-input, .select2-selection, .chosen-single, .chosen-choices') || sibling)) ||
        Array.from(row.querySelectorAll('button, .ms-choice, .fs-label-wrap, .CaptionCont, .selectize-input, .select2-selection, [role="combobox"], [data-toggle="dropdown"], [data-bs-toggle="dropdown"]')).find(
          (e) => isVis(e) && !e.closest('label')
        );

      if (!triggerEl) return false;

      try {
        triggerEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
        triggerEl.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
        triggerEl.click();
      } catch {}
      await sleep(350);

      // Look for any visible search input inside the opened dropdown (row OR body-attached portal)
      const searchInp =
        Array.from(row.querySelectorAll('input[type="text"], input[type="search"], .ms-search input, .fs-search input, .bs-searchbox input, .search-txt')).find(isVis) ||
        Array.from(document.querySelectorAll('.dropdown-menu.show input, .dropdown-menu.open input, .ms-drop input[type="text"], .fs-dropdown:not(.hidden) input, .select2-container--open input.select2-search__field')).find(isVis);

      const tokensToTry = searchTokens.length ? ['', ...searchTokens] : [''];
      for (const tok of tokensToTry) {
        if (searchInp && tok) {
          searchInp.focus();
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(searchInp, tok);
          else searchInp.value = tok;
          searchInp.dispatchEvent(new Event('input', { bubbles: true }));
          searchInp.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
          if ($) { try { $(searchInp).trigger('input').trigger('keyup'); } catch {} }
          await sleep(550);
        }

        const itemSelectors = [
          '.ms-drop li',
          '.fs-option',
          '.optWrapper li.opt',
          '.multiselect-container li',
          '.dropdown-menu li',
          '.dropdown-menu a',
          '.selectize-dropdown-content .option',
          '.select2-results__option',
          '.chosen-results li',
          '[role="option"]',
        ].join(', ');

        const candidates = Array.from(row.querySelectorAll(itemSelectors))
          .concat(Array.from(document.querySelectorAll(itemSelectors)))
          .filter((el, idx, arr) => arr.indexOf(el) === idx && isVis(el));

        let bestItem = null;
        let bestSc = 0;
        for (const el of candidates) {
          const t = (el.textContent || '').trim();
          const nt = normAr(t);
          if (!nt || nt === normAr('يرجى الاختيار') || nt.includes(normAr('جميع الاصول')) || nt.includes(normAr('جميع التصنيفات')) || nt.includes(normAr('لا توجد'))) continue;
          const inp = el.querySelector?.('input[type="checkbox"], input[type="radio"]');
          let sc = scoreMatch(t, wantedList);
          if (targetVal && inp && String(inp.value) === String(targetVal)) sc = Math.max(sc, 1100);
          if (targetVal && el.getAttribute?.('data-value') === String(targetVal)) sc = Math.max(sc, 1100);
          if (sc > bestSc) {
            bestSc = sc;
            bestItem = el;
          }
        }

        if (bestItem && bestSc >= 60) {
          const cb = bestItem.querySelector?.('input[type="checkbox"], input[type="radio"]');
          if (cb) {
            // For checkboxes/radios, click ONCE only so we never toggle checked -> unchecked!
            if (!cb.checked) {
              try { cb.click(); } catch {}
            }
          } else {
            const clickTarget = bestItem.querySelector?.('label, a') || bestItem;
            try {
              clickTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
              clickTarget.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
              clickTarget.click();
            } catch {}
            if ($) {
              try { $(clickTarget).trigger($.Event('mouseup', { which: 1 })); } catch {}
            }
          }
          await sleep(300);
          // Close dropdown
          try { document.body.click(); } catch {}
          await sleep(150);
          const afterTxt = normAr(triggerEl.textContent || '');
          if (afterTxt && !afterTxt.includes(normAr('يرجى الاختيار'))) {
            return true;
          }
        }
      }
      try { document.body.click(); } catch {}
      return false;
    };

    // Helper: First-party AJAX lookup of assets right inside Qoyod's origin if Select2 uses remote AJAX!
    const discoverAssetViaFirstPartyAjax = async (catId, wantedCandidates) => {
      const csrf = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const urls = new Set();
      const addU = (raw) => {
        if (!raw) return;
        const u = String(raw).trim().replace(/^['"`]|['"`]$/g, '').replace(/\{[^}]+\}/g, encodeURIComponent(catId));
        if (u.startsWith('/') || u.startsWith(window.location.origin)) {
          try { urls.add(new URL(u, window.location.origin).href); } catch {}
        }
      };

      for (const el of [catSel, assetSel, form]) {
        for (const attr of Array.from(el.attributes || [])) {
          if (attr.name.startsWith('data-') && (/url|href|path|ajax|source/i.test(attr.name) || /^\/tenant\//.test(attr.value))) {
            addU(attr.value);
          }
        }
      }
      for (const sc of document.querySelectorAll('script:not([src])')) {
        const txt = sc.textContent || '';
        for (const m of txt.match(/['"`](\/tenant\/[a-zA-Z0-9_\/\-\.?=&%{}]+)['"`]/g) || []) {
          if (/asset|depreciat|classif/i.test(m)) addU(m);
        }
      }
      if (!urls.size) {
        const scriptSrcs = Array.from(document.querySelectorAll('script[src]'))
          .map((s) => s.src)
          .filter((s) => /qoyod|\/assets\/|\/packs\//i.test(s) && !/google|gtm|intercom|crisp|hotjar|clarity|zendesk|sentry/i.test(s))
          .slice(0, 3);
        for (const src of scriptSrcs) {
          try {
            const r = await window.fetch(src, { credentials: 'same-origin' });
            if (!r.ok) continue;
            const js = await r.text();
            for (const anc of [catSel.id, assetSel.id, 'asset_classifications', 'fixed_assets'].filter(Boolean)) {
              const idx = js.indexOf(anc);
              if (idx === -1) continue;
              const sn = js.slice(Math.max(0, idx - 400), Math.min(js.length, idx + 800));
              for (const m of sn.match(/['"`](\/tenant\/[a-zA-Z0-9_\/\-\.?=&%{}]+)['"`]/g) || []) {
                let u = m.slice(1, -1);
                if (u.endsWith('=')) u += encodeURIComponent(catId);
                addU(u);
              }
            }
          } catch {}
        }
      }

      const parseList = (txt) => {
        const list = [];
        const tr = String(txt || '').trim();
        if (!tr) return list;
        if (tr.startsWith('[') || tr.startsWith('{')) {
          try {
            const d = JSON.parse(tr);
            const arr = Array.isArray(d) ? d : d.assets || d.fixed_assets || d.products || d.results || d.items || d.data || [];
            for (const it of Array.isArray(arr) ? arr : []) {
              if (Array.isArray(it) && it.length >= 2) list.push({ value: String(it[0]), text: String(it[1]), raw: { id: String(it[0]), text: String(it[1]) } });
              else if (it && typeof it === 'object') {
                const v = it.id ?? it.value ?? it.asset_id ?? it.product_id;
                const t = it.name || it.text || it.name_ar || it.label || '';
                if (v !== undefined && t) list.push({ value: String(v), text: String(t), raw: { ...it, id: String(v), text: String(t) } });
              }
            }
            if (list.length) return list;
          } catch {}
        }
        const tmp = document.createElement('select');
        tmp.innerHTML = tr;
        for (const o of tmp.querySelectorAll('option')) {
          if (o.textContent.trim()) list.push({ value: o.value, text: o.textContent.trim() });
        }
        return list;
      };

      for (const rawUrl of urls) {
        const variants = [rawUrl];
        if (!rawUrl.includes('?')) {
          variants.push(`${rawUrl}?classification_id=${encodeURIComponent(catId)}`);
          variants.push(`${rawUrl}?asset_classification_id=${encodeURIComponent(catId)}`);
          variants.push(`${rawUrl}?id=${encodeURIComponent(catId)}`);
        }
        for (const u of variants) {
          try {
            const r = await window.fetch(u, {
              credentials: 'same-origin',
              headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token': csrf, Accept: 'application/json, text/javascript, text/html, */*' },
            });
            if (!r.ok) continue;
            const items = parseList(await r.text());
            let best = null;
            let bestSc = 0;
            for (const it of items) {
              const sc = scoreMatch(it.text, wantedCandidates);
              if (sc > bestSc) {
                bestSc = sc;
                best = it;
              }
            }
            if (best && bestSc >= 60) return { ...best, allItems: items };
            if (items.length && !wantedCandidates.length) return { ...items[0], allItems: items };
          } catch {}
        }
      }
      return null;
    };

    // STEP 3: Select Fixed Asset(s) using REAL numeric ID(s) via Bootstrap-Select `selectpicker` (NEVER value="All"!)
    let assetPickVia = 'none';
    if (cfg.runMode === 'single') {
      const digits = (String(cfg.assetName || '').match(/\d{3,4}/g) || []).filter((d) => !/^202\d$/.test(d));
      const wanted = [cfg.assetName, cfg.assetNameEn, cfg.sku, ...digits].filter(Boolean);

      // 1) Look for the car directly inside `liveAssetSel.options` (strictly numeric IDs, skipping "All" and empty!)
      let matchedOpt = null;
      let bestSc = 0;
      for (const o of liveAssetSel.options) {
        if (!o.value || /^all$/i.test(o.value) || normAr(o.textContent).includes(normAr('جميع الاصول')) || normAr(o.textContent).includes(normAr('يرجى الاختيار'))) {
          continue;
        }
        const sc = scoreMatch(o.textContent, wanted);
        if (sc > bestSc) {
          bestSc = sc;
          matchedOpt = o;
        }
      }

      // 2) If Qoyod's AJAX didn't pre-populate `liveAssetSel.options`, fetch via first-party AJAX and append the real numeric option!
      if (!matchedOpt || bestSc < 60) {
        const fetched = await discoverAssetViaFirstPartyAjax(chosenCatId, wanted);
        if (fetched && fetched.value && !/^all$/i.test(String(fetched.value))) {
          const fVal = String(fetched.value);
          matchedOpt = Array.from(liveAssetSel.options).find((o) => String(o.value) === fVal);
          if (!matchedOpt) {
            matchedOpt = new Option(fetched.text, fVal, false, false);
            liveAssetSel.appendChild(matchedOpt);
          }
          assetPickVia = 'selectpicker_ajax';
        }
      } else {
        assetPickVia = 'selectpicker_opt';
      }

      if (!matchedOpt || /^all$/i.test(String(matchedOpt.value))) {
        return {
          ok: false,
          error: `تعذر إيجاد المعرّف الرقمي للسيارة (${cfg.assetName}) داخل قائمة الأصول بقيود.`,
        };
      }

      const targetAssetId = String(matchedOpt.value);
      await setSelectpickerExclusively(liveAssetSel, [targetAssetId]);
      await sleep(1200);

      // Double-check `All` wasn't re-added by Qoyod's `all` plugin, and set hidden `asset_ids` to the real numeric ID!
      for (const o of liveAssetSel.options) {
        o.selected = String(o.value) === targetAssetId;
      }
      const assetIdsHidden = form.querySelector('input[name="asset_ids"]');
      if (assetIdsHidden) {
        assetIdsHidden.value = targetAssetId;
      }
    } else {
      // Batch mode ("جميع الأصول"): select ALL real numeric car IDs (never bare "All" alone which causes 0 credit lines!)
      let realOpts = Array.from(liveAssetSel.options).filter(
        (o) => /^\d+$/.test(String(o.value)) && !normAr(o.textContent).includes(normAr('جميع الاصول'))
      );
      if (!realOpts.length) {
        const fetchedBatch = await discoverAssetViaFirstPartyAjax(chosenCatId, []);
        for (const it of fetchedBatch?.allItems || []) {
          if (!/^\d+$/.test(String(it.value))) continue;
          if (!Array.from(liveAssetSel.options).some((o) => String(o.value) === String(it.value))) {
            liveAssetSel.appendChild(new Option(it.text, String(it.value), false, false));
          }
        }
        realOpts = Array.from(liveAssetSel.options).filter(
          (o) => /^\d+$/.test(String(o.value)) && !normAr(o.textContent).includes(normAr('جميع الاصول'))
        );
      }
      if (realOpts.length > 0) {
        const allNumericIds = realOpts.map((o) => String(o.value));
        await setSelectpickerExclusively(liveAssetSel, allNumericIds);
        const assetIdsHidden = form.querySelector('input[name="asset_ids"]');
        if (assetIdsHidden) assetIdsHidden.value = allNumericIds.join(',');
        assetPickVia = `selectpicker_batch_${allNumericIds.length}`;
      } else {
        const allOpt =
          Array.from(liveAssetSel.options).find((o) => normAr(o.textContent).includes(normAr('جميع الاصول')) || /^all$/i.test(o.value)) ||
          liveAssetSel.options[0];
        if (allOpt) await setSelectpickerExclusively(liveAssetSel, [String(allOpt.value)]);
        assetPickVia = 'selectpicker_batch_all';
      }
      await sleep(1200);
    }

    // Helper to set date inputs via Qoyod's own Datepicker API
    const setDate = (inp, iso) => {
      if (!inp || !iso) return;
      const [y, m, d] = String(iso).split('-').map(Number);
      const jsDate = new Date(y, (m || 1) - 1, d || 1);
      if ($) {
        const $i = $(inp);
        try {
          if (typeof $i.datepicker === 'function') {
            $i.datepicker('setDate', jsDate);
            $i.datepicker('update', jsDate);
          }
        } catch {}
        try {
          if (inp._flatpickr) inp._flatpickr.setDate(iso, true);
        } catch {}
      }
      if (!inp.value || !inp.value.trim()) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(inp, iso);
        else inp.value = iso;
      }
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
      if ($) { try { $(inp).trigger('input').trigger('change').trigger('changeDate'); } catch {} }
    };

    // STEP 4 & 5 (Exact Qoyod Order): Period Type ("شهري") -> Year ("2026") -> Month ("سبتمبر"), falling back to Daily only for mid-month partial assets!
    const [fY, fM, fD] = String(cfg.fromDate || '2026-09-01').split('-').map(Number);
    const [tY, tM, tD] = String(cfg.toDate || '2026-09-30').split('-').map(Number);
    const lastDayInFromMonth = fY && fM ? new Date(fY, fM, 0).getDate() : 30;
    const isFullMonthRange = fD === 1 && tY === fY && tM === fM && tD === lastDayInFromMonth;
    const preferMonthly = isFullMonthRange || normAr(cfg.periodTypeLabel || '').includes(normAr('شهري'));

    const yrStr = String(fY || '2026');
    const moStr = String(fM || 9).padStart(2, '0');
    const moNum = fM || 9;
    const arMonths = ['', 'يناير', 'فبراير', 'مارس', 'ابريل', 'مايو', 'يونيو', 'يوليو', 'اغسطس', 'سبتمبر', 'اكتوبر', 'نوفمبر', 'ديسمبر'];
    const enMonths = ['', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    const enShort = ['', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

    let usedMonthly = false;
    if (preferMonthly) {
      const mPerRes = await selectViaRealWidgetSearch(periodSel, {
        wantedCandidates: ['شهرى', 'شهري', 'Monthly', 'monthly'],
        searchQueries: [''],
      });
      if (mPerRes.ok) {
        await sleep(450);

        const monthEl = form.querySelector('[name="depreciation[month]"]');
        const yearEl = form.querySelector('select[name*="year"], input[name*="year"]');
        if (yearEl) {
          if (yearEl.tagName === 'SELECT') {
            await selectViaRealWidgetSearch(yearEl, { wantedCandidates: [yrStr], searchQueries: ['', yrStr] });
          } else {
            yearEl.value = yrStr;
            yearEl.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }

        if (monthEl) {
          if (monthEl.tagName === 'SELECT') {
            const monthCandidates = [
              `${yrStr}-${moStr}`,
              `${moStr}-${yrStr}`,
              `${moStr}/${yrStr}`,
              `${yrStr}/${moStr}`,
              `${arMonths[moNum]} ${yrStr}`,
              `${enMonths[moNum]} ${yrStr}`,
              `${enShort[moNum]} ${yrStr}`,
              arMonths[moNum],
              enMonths[moNum],
              enShort[moNum],
              moStr,
              String(moNum),
            ];
            const mPick = await selectViaRealWidgetSearch(monthEl, {
              wantedCandidates: monthCandidates,
              searchQueries: ['', arMonths[moNum], `${yrStr}-${moStr}`, enShort[moNum]],
            });
            if (mPick.ok) usedMonthly = true;
          } else {
            const jsMonthDate = new Date(fY, moNum - 1, 1);
            if ($) {
              const $m = $(monthEl);
              try {
                if (typeof $m.datepicker === 'function') {
                  $m.datepicker('setDate', jsMonthDate);
                  $m.datepicker('update', jsMonthDate);
                }
              } catch {}
            }
            if (!monthEl.value || !monthEl.value.trim()) {
              const hint = `${monthEl.placeholder || ''} ${monthEl.getAttribute('data-date-format') || ''}`;
              let mVal = `${yrStr}-${moStr}`;
              if (/mm-yyyy/i.test(hint)) mVal = `${moStr}-${yrStr}`;
              else if (/mm\/yyyy/i.test(hint)) mVal = `${moStr}/${yrStr}`;
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
              if (setter) setter.call(monthEl, mVal);
              else monthEl.value = mVal;
            }
            monthEl.dispatchEvent(new Event('input', { bubbles: true }));
            monthEl.dispatchEvent(new Event('change', { bubbles: true }));
            monthEl.dispatchEvent(new Event('blur', { bubbles: true }));
            if ($) { try { $(monthEl).trigger('input').trigger('change').trigger('changeDate'); } catch {} }
            await sleep(250);
            if (monthEl.value && !monthEl.matches(':invalid')) {
              usedMonthly = true;
            }
          }
        }
      }
    }

    if (!preferMonthly && !usedMonthly) {
      await selectViaRealWidgetSearch(periodSel, {
        wantedCandidates: ['يومى', 'يومي', 'Daily', 'daily'],
        searchQueries: [''],
      });
      await sleep(250);
      setDate(fromInp, cfg.fromDate);
      setDate(toInp, cfg.toDate);
      await sleep(300);
    }

    // Right before clicking Save, ensure neither `catSel` nor `liveAssetSel` has fake "All" selected alongside real numeric IDs!
    if (Array.from(catSel.selectedOptions || []).some((o) => /^\d+$/.test(o.value))) {
      for (const o of catSel.options) {
        if (/^all$/i.test(o.value)) o.selected = false;
      }
    }
    if (Array.from(liveAssetSel.selectedOptions || []).some((o) => /^\d+$/.test(o.value))) {
      for (const o of liveAssetSel.options) {
        if (/^all$/i.test(o.value)) o.selected = false;
      }
    }

    const monthField = form.querySelector('[name="depreciation[month]"]');
    const refVal = (refInp?.value || '').trim() || null;
    const selectedCats = Array.from(catSel.selectedOptions || []).map((o) => o.value).join(',');
    const selectedAssets = Array.from(liveAssetSel.selectedOptions || []).map((o) => o.value).join(',');
    const visibleInvalidEls = Array.from(form.querySelectorAll(':invalid'))
      .filter((e) => isVis(e))
      .map((e) => e.name || e.id || e.tagName);
    const assetWidgetText = (
      ($ && $(assetSel).data('select2')?.$container?.[0]?.textContent) ||
      assetSel.nextElementSibling?.textContent ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 50);

    const assetPlugins = $ ? Object.keys($.data(liveAssetSel) || {}).join(',') : 'no_jq';
    const assetSibCls = liveAssetSel.nextElementSibling?.className || '';
    const assetWrapDiag = `plugins=[${assetPlugins}] sib=[${assetSibCls}] html=${((liveAssetSel.closest('.form-group, .col-sm-8, .col-md-8') || liveAssetSel.parentElement)?.innerHTML || '').replace(/\s+/g, ' ').slice(0, 140)}`;
    const snapshotBeforeSave = {
      formVis: isVis(form),
      catVal: selectedCats || catSel.value,
      assetVal: `${selectedAssets || assetSel.value}(${assetPickVia}:${assetWidgetText})`,
      assetOpts: assetSel.options.length,
      periodVal: `${periodSel.value}(m=${monthField?.value || ''})`,
      fromVal: fromInp.value,
      toVal: toInp.value,
      isCompleted: form.querySelector('#depreciation_is_completed_posting, input[name="is_completed"]')?.value || '',
      assetIdsHidden: form.querySelector('input[name="asset_ids"]')?.value || '',
      classInfo: (document.querySelector('#classification_info_posting')?.textContent || '').trim().slice(0, 140),
      saveTag: `${saveBtn.tagName}#${saveBtn.id || ''}.${saveBtn.type || ''}`,
      invalid: visibleInvalidEls.join(','),
      assetDom: assetWrapDiag,
    };

    // STEP 6: Click Qoyod's REAL "#product_submit" ("حفظ") button natively!
    saveBtn.disabled = false;
    try {
      saveBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      saveBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      saveBtn.click();
    } catch {}

    return { ok: true, qoyodRef: refVal, snapshotBeforeSave };
  })();
}

// Polls the minimized window after clicking Save: clicks any confirmation modal OR reads visible error/success
function qoyodMainWorldPollOutcome() {
  const isVis = (el) => {
    if (!el || el.nodeType !== 1) return false;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return false;
      const st = window.getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      cur = cur.parentElement;
    }
    return true;
  };

  // 1. Distinguish SweetAlert ERROR dialogs vs CONFIRM dialogs
  const swalPopup = document.querySelector('.swal2-popup, .sweet-alert');
  if (swalPopup && isVis(swalPopup)) {
    const errIcon = swalPopup.querySelector('.swal2-error, .swal2-icon-error, .sa-error');
    const isErrIcon = Boolean(errIcon && isVis(errIcon));
    const cancelBtn = swalPopup.querySelector('.swal2-cancel, button.cancel');
    const hasCancel = Boolean(cancelBtn && isVis(cancelBtn));
    const swalText = [
      swalPopup.querySelector('.swal2-title, h2')?.textContent || '',
      swalPopup.querySelector('.swal2-html-container, .swal2-content, p')?.textContent || '',
    ]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' — ');
    if (isErrIcon && !hasCancel) {
      return { state: 'error', url: window.location.href, message: swalText || 'تنبيه خطأ من قيود.' };
    }
    const confirmBtn = swalPopup.querySelector('button.swal2-confirm, button.confirm');
    if (confirmBtn && isVis(confirmBtn) && !confirmBtn.disabled && hasCancel) {
      confirmBtn.click();
      return { state: 'clicked_confirm', confirmText: (confirmBtn.textContent || '').trim(), url: window.location.href };
    }
  }

  for (const sel of ['.modal.show .btn-primary', '.modal.in .btn-primary', '.bootbox .btn-primary']) {
    const btn = document.querySelector(sel);
    if (btn && isVis(btn) && !btn.disabled) {
      btn.click();
      return { state: 'clicked_confirm', confirmText: (btn.textContent || '').trim(), url: window.location.href };
    }
  }

  // 2. Check if redirected away from /depreciations/new (e.g. /tenant/depreciations or /tenant/depreciations/85)
  const path = window.location.pathname;
  if (!/\/depreciations\/new/i.test(path) && /\/depreciations/i.test(path)) {
    const alertErr = Array.from(document.querySelectorAll('.alert-danger, .toast-error, .flash-error'))
      .filter(isVis)
      .map((e) => (e.textContent || '').replace(/^[×x]\s*/, '').trim())
      .filter(Boolean)
      .join(' — ');
    const alertOk = Array.from(document.querySelectorAll('.alert-success, .toast-success, .alert-info'))
      .filter(isVis)
      .map((e) => (e.textContent || '').replace(/^[×x]\s*/, '').trim())
      .filter(Boolean)
      .join(' — ');
    const stillHasPostingForm = Boolean(
      document.querySelector('input[name="depreciation[depreciation_type]"][value="posting"]')
    );
    if (!stillHasPostingForm) {
      return { state: alertErr ? 'error' : 'saved', url: window.location.href, message: alertErr || alertOk };
    }
  }

  // 3. Check for visible validation errors on the form / toastr (including custom red labels like "هذا الحقل مطلوب")
  const errEls = Array.from(
    document.querySelectorAll(
      '.alert-danger, .toast-error, .toast-warning, .parsley-errors-list li, .field_with_errors .help-block, .invalid-feedback, #error_explanation li, .error-message, .text-danger, label.error, span.error, div.error'
    )
  ).filter((el) => isVis(el) && (el.textContent || '').trim().length > 2);

  const errTexts = Array.from(
    new Set(errEls.map((e) => (e.textContent || '').replace(/^[×x]\s*/, '').trim()).filter((t) => t && t !== '*'))
  );
  if (errTexts.length) {
    return { state: 'error', url: window.location.href, message: errTexts.join(' — ').slice(0, 280) };
  }

  return { state: 'waiting', url: window.location.href };
}

async function getSavedDeUrl() {
  const { qoyodDeUrl } = await chrome.storage.local.get('qoyodDeUrl');
  if (qoyodDeUrl && /app\.qoyod\.com.*depreciat/i.test(qoyodDeUrl)) return qoyodDeUrl;
  return DEFAULT_DE_URL;
}

async function notifyAppTab(appTabId, message) {
  if (!appTabId) return;
  try {
    await chrome.tabs.sendMessage(appTabId, message);
  } catch {}
}

async function injectBridgeIntoOpenAppTabs() {
  try {
    const appTabs = await chrome.tabs.query({
      url: ['https://ofoq-qoyod-assets.vercel.app/*', 'http://localhost:3001/*', 'http://127.0.0.1:3001/*'],
    });
    for (const t of appTabs) {
      if (!t.id) continue;
      try {
        await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['bridge-app.js'] });
      } catch {}
    }
  } catch {}
}

chrome.runtime.onInstalled.addListener(() => {
  injectBridgeIntoOpenAppTabs();
});

chrome.runtime.onStartup.addListener(() => {
  injectBridgeIntoOpenAppTabs();
});

async function ensureQoyodAuthenticated(tabId, minWinId, targetUrl, progress) {
  const { qoyodAuth = null } = await chrome.storage.local.get('qoyodAuth');

  const [{ result: loginCheck } = {}] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: qoyodMainWorldCheckOrAutoLogin,
    args: [qoyodAuth],
  });

  if (loginCheck?.state === 'authenticated') {
    return { ok: true };
  }

  // If silent auto-login clicked submit, wait up to 25s for sign-in redirect so slow connections NEVER un-minimize!
  if (loginCheck?.state === 'submitted_login') {
    await progress('auto_login', '🔐 جاري تسجيل الدخول التلقائي في قيود في الخلفية...');
    for (let i = 0; i < 32; i += 1) {
      await sleep(800);
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t) return { ok: false, error: 'أُغلقت نافذة الخلفية.' };
      if (!isLoginUrl(t.url) && /qoyod\.com/i.test(t.url) && t.status === 'complete') {
        if (!/\/depreciations\/new/i.test(t.url)) {
          await chrome.tabs.update(tabId, { url: targetUrl });
          await waitForTabComplete(tabId, 16000);
          await sleep(500);
        }
        return { ok: true };
      }
    }
  }

  // Fallback (first time without saved credentials, wrong password, or CAPTCHA):
  // Show the sign-in box right in front of the user once, wait for login, then IMMEDIATELY re-minimize & continue!
  try {
    await chrome.windows.update(minWinId, { state: 'normal', focused: true });
  } catch {}
  await progress(
    'interactive_login',
    '🔐 ظهرت نافذة دخول قيود أمامك — سجّل دخولك مرة واحدة فقط وسيُخفي التطبيق النافذة ويُكمل الترحيل فوراً!'
  );

  for (let w = 0; w < 120; w += 1) {
    await sleep(1000);
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) {
      return { ok: false, error: 'تم إغلاق نافذة تسجيل الدخول قبل إتمام الدخول.' };
    }
    if (t.status === 'complete' && t.url && !isLoginUrl(t.url) && /qoyod\.com/i.test(t.url)) {
      // Immediately hide/minimize Qoyod again so the user stays in Ofoq App!
      try {
        await chrome.windows.update(minWinId, { state: 'minimized' });
      } catch {}
      await progress('login_done', '✅ تم الدخول! جاري إخفاء قيود وإتمام الترحيل التلقائي الآن...');
      if (!/\/depreciations\/new/i.test(t.url)) {
        await chrome.tabs.update(tabId, { url: targetUrl });
        await waitForTabComplete(tabId, 16000);
        await sleep(500);
      }
      return { ok: true };
    }
  }

  return { ok: false, error: 'انتهت مهلة انتظار تسجيل الدخول في قيود.' };
}

async function runFirstPartyDepreciationJob(job, appTabId) {
  const progress = (step, message) => notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_PROGRESS', step, message });
  const finish = async (result) => {
    const full = { jobId: job.id, finishedAt: Date.now(), ...result };
    await chrome.storage.local.set({ pendingJob: null, lastResult: full });
    await notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_DONE', result: full });
  };

  let minWinId = null;
  try {
    const targetUrl = await getSavedDeUrl();
    await progress('open_min', '1/4 تشغيل الترحيل الصامت في الخلفية...');

    const win = await chrome.windows.create({
      url: targetUrl,
      type: 'popup',
      state: 'minimized',
    });
    minWinId = win?.id || null;
    const tabId = win?.tabs?.[0]?.id;
    if (!tabId) {
      await finish({ ok: false, message: 'تعذر تشغيل محرك الخلفية.' });
      return;
    }

    await waitForTabComplete(tabId, 18000);
    await sleep(450);

    // Ensure logged in (100% automatic if session/cookie valid or credentials saved; seamless auto-resume otherwise!)
    const authRes = await ensureQoyodAuthenticated(tabId, minWinId, targetUrl, progress);
    if (!authRes.ok) {
      await finish({ ok: false, message: authRes.error || 'تعذر تسجيل الدخول في قيود.' });
      return;
    }

    await progress('fill', `2/4 اختيار الأصل (${job.assetName}) والفترة (${job.fromDate} ← ${job.toDate})...`);
    const [{ result: fillRes } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: qoyodMainWorldFillAndSubmit,
      args: [
        {
          runMode: job.runMode,
          calcMethod: job.calcMethod,
          classification: job.classification || 'سيارات',
          assetName: job.assetName || 'جميع الأصول',
          assetNameEn: job.assetNameEn || '',
          sku: job.sku || '',
          periodTypeLabel: job.periodTypeLabel || 'شهري',
          fromDate: job.fromDate,
          toDate: job.toDate,
        },
      ],
    });

    if (!fillRes || !fillRes.ok) {
      await finish({ ok: false, message: fillRes?.error || 'تعذر تعبئة نموذج الإهلاك.' });
      return;
    }

    const qoyodRef = fillRes.qoyodRef || null;
    await progress('saving', `3/4 جاري حفظ وترحيل ${qoyodRef || 'DE'} في قيود...`);

    let outcome = { state: 'waiting' };
    for (let i = 0; i < 24; i += 1) {
      await sleep(700);
      try {
        const curTab = await chrome.tabs.get(tabId);
        if (!curTab) break;
        if (curTab.status === 'loading') continue;

        const [{ result: pollRes } = {}] = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: qoyodMainWorldPollOutcome,
        });
        if (!pollRes) continue;
        outcome = pollRes;

        if (pollRes.state === 'clicked_confirm') {
          await progress('confirming', `3/4 تأكيد الترحيل (${pollRes.confirmText || 'موافق'})...`);
          continue;
        }
        if (pollRes.state === 'saved' || pollRes.state === 'error') {
          break;
        }
      } catch {
        // Tab mid-navigation
      }
    }

    if (outcome.state === 'saved') {
      await finish({
        ok: true,
        autoSaved: true,
        qoyodRef,
        message: `✅ تم ترحيل وحفظ الإهلاك الرسمي (${qoyodRef || 'DE'}) بنجاح! جاري تأكيد زيادة مجمع الإهلاك والمصروف...`,
      });
      return;
    }

    const snap = fillRes.snapshotBeforeSave || {};
    await finish({
      ok: false,
      message:
        outcome.state === 'error'
          ? `رسالة من قيود: ${outcome.message} [cat=${snap.catVal}, asset=${snap.assetVal}, period=${snap.periodVal}, dom=${snap.assetDom || ''}]`
          : `لم يكتمل الحفظ خلال المهلة (formVis=${snap.formVis} | cat=${snap.catVal} | asset=${snap.assetVal}/${snap.assetOpts} | period=${snap.periodVal} | isCompleted=${snap.isCompleted} | inv=${snap.invalid || 'none'} | dom=${snap.assetDom || ''}).`,
    });
  } catch (err) {
    await finish({
      ok: false,
      message: `حدث خطأ أثناء تنفيذ الإهلاك: ${err?.message || String(err)}`,
    });
  } finally {
    if (minWinId) {
      try {
        await chrome.windows.remove(minWinId);
      } catch {}
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'OFOQ_GET_CONFIG') {
        const qoyodDeUrl = await getSavedDeUrl();
        const { pendingJob = null, lastResult = null, qoyodAuth = null } = await chrome.storage.local.get([
          'pendingJob',
          'lastResult',
          'qoyodAuth',
        ]);
        sendResponse({
          ok: true,
          version: EXT_VERSION,
          qoyodDeUrl,
          pendingJob,
          lastResult,
          hasSavedAuth: Boolean(qoyodAuth?.email && qoyodAuth?.password),
          savedEmail: qoyodAuth?.email || '',
        });
        return;
      }

      if (msg.type === 'OFOQ_SAVE_QOYOD_AUTH') {
        const email = String(msg.email || '').trim();
        const password = String(msg.password || '');
        if (!email || !password) {
          await chrome.storage.local.remove('qoyodAuth');
          sendResponse({ ok: true, cleared: true, hasSavedAuth: false, savedEmail: '' });
        } else {
          await chrome.storage.local.set({ qoyodAuth: { email, password, updatedAt: Date.now() } });
          sendResponse({ ok: true, hasSavedAuth: true, savedEmail: email });
        }
        return;
      }

      if (msg.type === 'OFOQ_SET_DE_URL' && msg.url) {
        const clean = String(msg.url).trim();
        await chrome.storage.local.set({ qoyodDeUrl: clean });
        sendResponse({ ok: true, qoyodDeUrl: clean });
        return;
      }

      if (msg.type === 'OFOQ_START_JOB') {
        const appTabId = sender.tab?.id || null;
        const job = {
          ...(msg.job || {}),
          id: `job-${Date.now()}`,
          createdAt: Date.now(),
          status: 'running',
          appTabId,
        };
        await chrome.storage.local.set({ pendingJob: job, lastResult: null });
        sendResponse({ ok: true, jobId: job.id, silent: true });

        runFirstPartyDepreciationJob(job, appTabId);
        return;
      }

      if (msg.type === 'OFOQ_CANCEL_JOB') {
        const { pendingJob } = await chrome.storage.local.get('pendingJob');
        await chrome.storage.local.set({ pendingJob: null });
        await notifyAppTab(pendingJob?.appTabId, {
          type: 'OFOQ_EXT_JOB_DONE',
          result: { ok: false, cancelled: true, message: 'تم إلغاء التنفيذ.' },
        });
        sendResponse({ ok: true });
        return;
      }

      sendResponse({ ok: false, error: 'Unknown message type' });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});
