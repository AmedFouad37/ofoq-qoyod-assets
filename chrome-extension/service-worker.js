// Ofoq Al-Binaa — Manifest V3 Background Service Worker v1.6.0
// Hybrid Engine:
// 1) Pre-resolves exact Qoyod Classification & Fixed Asset IDs silently via HTTP (credentials: 'include')
// 2) Runs Qoyod's REAL native JS/jQuery/Select2/Datepicker form inside a MINIMIZED background popup window
//    (state: 'minimized' -> never pops up on screen, auto-closes immediately after saving!)

const DEFAULT_DE_URL = 'https://app.qoyod.com/tenant/depreciations/new';
const EXT_VERSION = '1.6.0';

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

function decodeHtml(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function stripTags(html) {
  return decodeHtml(String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
}

function parseAttrs(tagStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:\-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(tagStr)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
    attrs[key] = decodeHtml(val);
  }
  return attrs;
}

function resolveUrl(href, baseUrl = DEFAULT_DE_URL) {
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return baseUrl;
  }
}

function scoreOptionMatch(optText, wantedTokens, exactWanted) {
  const normOpt = normAr(optText);
  const normWanted = normAr(exactWanted);
  if (!normOpt) return 0;
  if (normOpt === normWanted) return 1000;
  if (normWanted && (normOpt.includes(normWanted) || normWanted.includes(normOpt))) return 650;
  let score = 0;
  for (const tok of wantedTokens) {
    if (tok.length >= 2 && normOpt.includes(tok)) {
      score += /^\d{3,4}$/.test(tok) ? 400 : 75;
    }
  }
  return score;
}

function pickBestOption(options, wantedCandidates) {
  const validOpts = (options || []).filter((o) => {
    const t = normAr(o.text);
    return t && t !== normAr('يرجى الاختيار') && t !== 'please select' && t !== 'select';
  });
  let best = null;
  let bestScore = 0;
  for (const wanted of wantedCandidates) {
    if (!wanted) continue;
    const tokens = normAr(wanted).split(' ').filter(Boolean);
    for (const opt of validOpts) {
      const sc = scoreOptionMatch(opt.text, tokens, wanted);
      if (sc > bestScore) {
        bestScore = sc;
        best = opt;
      }
    }
  }
  return bestScore >= 60 ? best : null;
}

function parseQoyodHtml(html, pageUrl) {
  let csrfToken = '';
  const metaMatches = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaMatches) {
    const a = parseAttrs(tag);
    if (a.name === 'csrf-token' && a.content) {
      csrfToken = a.content;
      break;
    }
  }

  const forms = [];
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let fm;
  while ((fm = formRe.exec(html)) !== null) {
    const attrs = parseAttrs(fm[1]);
    const inner = fm[2];

    const inputs = [];
    const inputRe = /<input\b([^>]*)>/gi;
    let im;
    while ((im = inputRe.exec(inner)) !== null) {
      const ia = parseAttrs(im[1]);
      inputs.push({ type: (ia.type || 'text').toLowerCase(), name: ia.name || '', id: ia.id || '', value: ia.value || '', attrs: ia });
    }

    const selects = [];
    const selectRe = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
    let sm;
    while ((sm = selectRe.exec(inner)) !== null) {
      const sa = parseAttrs(sm[1]);
      const options = [];
      const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
      let om;
      while ((om = optRe.exec(sm[2])) !== null) {
        const oa = parseAttrs(om[1]);
        options.push({ value: oa.value !== undefined ? oa.value : stripTags(om[2]), text: stripTags(om[2]) });
      }
      selects.push({ name: sa.name || '', id: sa.id || '', attrs: sa, options });
    }

    forms.push({ action: resolveUrl(attrs.action || pageUrl, pageUrl), inputs, selects, text: stripTags(inner) });
  }

  const inlineScripts = [];
  const scriptSrcs = [];
  const scRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let scm;
  while ((scm = scRe.exec(html)) !== null) {
    const sa = parseAttrs(scm[1]);
    if (sa.src) scriptSrcs.push(resolveUrl(sa.src, pageUrl));
    else if (scm[2] && scm[2].trim()) inlineScripts.push(scm[2]);
  }

  return { csrfToken, forms, inlineScripts, scriptSrcs };
}

function parseAssetsFromAjaxResponse(text) {
  const options = [];
  const trimmed = String(text || '').trim();
  if (!trimmed) return options;
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed);
      const arr = Array.isArray(data)
        ? data
        : data.assets || data.fixed_assets || data.products || data.results || data.items || data.data || [];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (Array.isArray(item) && item.length >= 2) {
            options.push({ value: String(item[0]), text: String(item[1]) });
          } else if (item && typeof item === 'object') {
            const val = item.id ?? item.value ?? item.asset_id ?? item.product_id;
            const txt = item.name || item.text || item.name_ar || item.label || item.title || '';
            if (val !== undefined && txt) options.push({ value: String(val), text: String(txt) });
          }
        }
      }
      if (options.length) return options;
    } catch {}
  }
  const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
  let om;
  while ((om = optRe.exec(trimmed)) !== null) {
    const oa = parseAttrs(om[1]);
    const txt = stripTags(om[2]);
    if (txt) options.push({ value: oa.value !== undefined ? oa.value : txt, text: txt });
  }
  return options;
}

async function preResolveQoyodIds(job, targetUrl) {
  const res = await fetch(targetUrl, {
    method: 'GET',
    credentials: 'include',
    redirect: 'follow',
    headers: { Accept: 'text/html,application/xhtml+xml,*/*' },
  });
  const finalUrl = res.url || targetUrl;
  if (res.status === 401 || res.status === 403 || /login|sign_in|users\/sign_in/i.test(finalUrl)) {
    return { needsLogin: true };
  }
  if (!res.ok) return { error: `تعذر الوصول لشاشة قيود (${res.status})` };

  const html = await res.text();
  if (/name="user\[password\]"|users\/sign_in/i.test(html) && !/depreciat/i.test(html)) {
    return { needsLogin: true };
  }

  const parsed = parseQoyodHtml(html, finalUrl);
  const postingForm =
    parsed.forms.find((f) => f.inputs.some((i) => i.name.includes('depreciation_type') && i.value === 'posting')) ||
    parsed.forms.find((f) => f.selects.some((s) => s.name.includes('asset_classifications'))) ||
    parsed.forms[0];

  if (!postingForm) return { error: 'لم يتم العثور على نموذج الإهلاك في قيود.' };

  const refInput = postingForm.inputs.find((i) => i.name.includes('reference') || /^DE\d+$/i.test(i.value));
  const qoyodRef = refInput?.value?.trim() || null;

  const catSelect = postingForm.selects.find((s) => s.name.includes('asset_classifications')) || postingForm.selects[0];
  const assetSelect = postingForm.selects.find((s) => s !== catSelect && s.name.includes('fixed_assets')) || postingForm.selects[1];
  const periodSelect = postingForm.selects.find((s) => s !== catSelect && s !== assetSelect && s.name.includes('depreciation_run')) || postingForm.selects[2];

  const pickedCat = catSelect ? pickBestOption(catSelect.options, [job.classification || 'سيارات', 'سيارات', 'Fleet', 'Vehicles']) : null;
  const pickedPeriod = periodSelect
    ? pickBestOption(periodSelect.options, [job.periodTypeLabel || 'يومي', 'يومى', job.calcMethod === 'equal_12' ? 'شهري' : 'يومي', 'Daily'])
    : { value: job.calcMethod === 'equal_12' ? 'monthly' : 'daily', text: 'يومى' };

  let pickedAsset = null;
  if (job.runMode === 'single' && pickedCat) {
    const plateDigits = (String(job.assetName || '').match(/\d{3,4}/g) || []).filter((d) => !/^202\d$/.test(d));
    const wanted = [job.assetName, job.assetNameEn, job.sku, ...plateDigits].filter(Boolean);

    if (assetSelect?.options?.length > 1) {
      pickedAsset = pickBestOption(assetSelect.options, wanted);
    }

    if (!pickedAsset) {
      const urls = new Set();
      const addUrl = (u) => {
        if (!u) return;
        const clean = u.trim().replace(/^['"`]|['"`]$/g, '');
        if (clean.startsWith('/') || /^https?:\/\/app\.qoyod\.com/i.test(clean)) {
          urls.add(resolveUrl(clean.replace(/\{[^}]+\}/g, encodeURIComponent(pickedCat.value)), DEFAULT_DE_URL));
        }
      };
      for (const el of [catSelect, assetSelect]) {
        for (const [k, v] of Object.entries(el?.attrs || {})) {
          if (k.startsWith('data-') && (/url|href|path|ajax|source/i.test(k) || /^\/tenant\//.test(v))) addUrl(v);
        }
      }
      const allInline = parsed.inlineScripts.join('\n');
      for (const m of allInline.match(/['"`](\/tenant\/[a-zA-Z0-9_\/\-\.?=&%{}]+)['"`]/g) || []) {
        if (/asset|depreciat|classif/i.test(m)) addUrl(m);
      }
      const bundles = parsed.scriptSrcs
        .filter((s) => /qoyod|\/assets\/|\/packs\//i.test(s) && !/google|gtm|intercom|crisp|hotjar|clarity|zendesk|sentry|facebook/i.test(s))
        .slice(0, 3);
      for (const src of bundles) {
        try {
          const bRes = await fetch(src, { credentials: 'include' });
          if (!bRes.ok) continue;
          const js = await bRes.text();
          for (const anc of [catSelect?.id, assetSelect?.id, 'asset_classifications', 'fixed_assets'].filter(Boolean)) {
            const idx = js.indexOf(anc);
            if (idx === -1) continue;
            const sn = js.slice(Math.max(0, idx - 400), Math.min(js.length, idx + 800));
            for (const m of sn.match(/['"`](\/tenant\/[a-zA-Z0-9_\/\-\.?=&%{}]+)['"`]/g) || []) {
              let u = m.slice(1, -1);
              if (u.endsWith('=')) u += encodeURIComponent(pickedCat.value);
              addUrl(u);
            }
          }
        } catch {}
      }
      for (const rawUrl of urls) {
        const variants = [rawUrl];
        if (!rawUrl.includes('?')) {
          variants.push(`${rawUrl}?classification_id=${encodeURIComponent(pickedCat.value)}`);
          variants.push(`${rawUrl}?asset_classification_id=${encodeURIComponent(pickedCat.value)}`);
          variants.push(`${rawUrl}?id=${encodeURIComponent(pickedCat.value)}`);
        }
        for (const u of variants) {
          try {
            const aRes = await fetch(u, {
              credentials: 'include',
              headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token': parsed.csrfToken || '', Accept: 'application/json, text/javascript, */*' },
            });
            if (!aRes.ok) continue;
            const opts = parseAssetsFromAjaxResponse(await aRes.text());
            if (opts.length) {
              pickedAsset = pickBestOption(opts, wanted);
              if (pickedAsset) break;
            }
          } catch {}
        }
        if (pickedAsset) break;
      }
    }
  }

  return {
    finalUrl,
    qoyodRef,
    catVal: pickedCat?.value || '',
    catText: pickedCat?.text || job.classification || 'سيارات',
    assetVal: pickedAsset?.value || '',
    assetText: pickedAsset?.text || job.assetName || '',
    periodVal: pickedPeriod?.value || (job.calcMethod === 'equal_12' ? 'monthly' : 'daily'),
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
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
    chrome.tabs.get(tabId).then((t) => {
      if (t && t.status === 'complete' && t.url && !t.url.startsWith('about:')) finish(t);
    }).catch(() => {});
  });
}

// Executed DIRECTLY inside Qoyod's MAIN world inside the minimized popup window!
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
        .replace(/\s+/g, ' ');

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

    const $ = window.jQuery || window.$ || null;

    // Locate the exact "posting" ("إهلاك مسجل") form
    const postingTypeInp = document.querySelector('input[name="depreciation[depreciation_type]"][value="posting"]');
    const form =
      postingTypeInp?.closest('form') ||
      document.querySelector('select[name="depreciation[asset_classifications][]"]')?.closest('form') ||
      null;

    if (!form) {
      return { ok: false, error: 'لم يتم العثور على نموذج إهلاك مسجل (posting) في صفحة قيود.' };
    }

    // STEP 1: If the posting form is hidden behind Step 1 ("اختر نوع الإهلاك"), click the "إهلاك مسجل" card natively!
    if (!isVis(form)) {
      const clickCandidates = [];
      for (const el of document.querySelectorAll('a, button, div, label, li, img, svg')) {
        if (!isVis(el) || el.closest('nav, header, aside, .sidebar')) continue;
        const t = normAr(el.textContent);
        const hint = `${el.id} ${el.className} ${el.getAttribute('onclick') || ''} ${el.getAttribute('data-type') || ''}`;
        if (/posting|recorded/i.test(hint) || (t.includes(normAr('إهلاك مسجل')) && t.length < 120)) {
          const card = el.closest('[onclick], a, button, .card, [data-type], [class*="depreciat"], [class*="step"], div') || el;
          if (!clickCandidates.includes(card)) clickCandidates.push(card);
        }
      }
      for (const card of clickCandidates.slice(0, 4)) {
        try { card.click(); } catch {}
        if ($) { try { $(card).trigger('click'); } catch {} }
        for (let i = 0; i < 6; i += 1) {
          await sleep(200);
          if (isVis(form)) break;
        }
        if (isVis(form)) break;
      }
    }

    const catSel = form.querySelector('select[name="depreciation[asset_classifications][]"]');
    const assetSel = form.querySelector('select[name="depreciation[fixed_assets][]"]');
    const periodSel = form.querySelector('select[name="depreciation[depreciation_run]"]');
    const fromInp = form.querySelector('input[name="depreciation[from_date]"]');
    const toInp = form.querySelector('input[name="depreciation[to_date]"]');
    const refInp = form.querySelector('input[name="depreciation[reference]"]');
    const saveBtn =
      form.querySelector('input[type="submit"][name="commit"]') ||
      form.querySelector('button[type="submit"]') ||
      form.querySelector('input[type="submit"]');

    if (!catSel || !assetSel || !periodSel || !fromInp || !toInp || !saveBtn) {
      return {
        ok: false,
        error: `حقل مفقود في نموذج قيود (cat=${!!catSel}, asset=${!!assetSel}, period=${!!periodSel}, from=${!!fromInp}, to=${!!toInp}, save=${!!saveBtn})`,
      };
    }

    const setSelect = (sel, val) => {
      if (!sel || val === undefined || val === null) return;
      const strVal = String(val);
      for (const opt of sel.options) {
        opt.selected = opt.value === strVal;
      }
      sel.value = strVal;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      if ($) {
        const $s = $(sel);
        try { $s.val(sel.multiple ? [strVal] : strVal); } catch {}
        try { $s.trigger('change').trigger('select2:select'); } catch {}
        try { if (typeof $s.selectpicker === 'function') $s.selectpicker('refresh'); } catch {}
      }
    };

    // STEP 2: Select Classification ("سيارات") and let Qoyod's own AJAX populate Fixed Assets & classification_info_posting
    const catTargetVal =
      cfg.catVal ||
      Array.from(catSel.options).find((o) => normAr(o.textContent).includes(normAr(cfg.catText || 'سيارات')))?.value ||
      '';
    if (!catTargetVal) return { ok: false, error: 'تعذر إيجاد تصنيف الأصل (سيارات).' };
    setSelect(catSel, catTargetVal);

    // Wait up to 4 seconds for Qoyod's real AJAX handler to populate assetSel options
    for (let w = 0; w < 16; w += 1) {
      await sleep(250);
      if (assetSel.options.length > 2) break;
    }

    // STEP 3: Select Fixed Asset (Single car OR All Assets)
    if (cfg.runMode === 'single') {
      let matchedOpt = null;
      if (cfg.assetVal) {
        matchedOpt = Array.from(assetSel.options).find((o) => o.value === String(cfg.assetVal));
      }
      if (!matchedOpt && cfg.assetText) {
        const normWanted = normAr(cfg.assetText);
        const digits = (cfg.assetText.match(/\d{3,4}/g) || []).filter((d) => !/^202\d$/.test(d));
        matchedOpt = Array.from(assetSel.options).find((o) => {
          const t = normAr(o.textContent);
          return (t && (t === normWanted || t.includes(normWanted))) || (digits.length && digits.every((d) => t.includes(d)));
        });
      }
      // If Qoyod uses remote Select2 (options stay empty until selected), append the verified Option cleanly!
      if (!matchedOpt && cfg.assetVal) {
        matchedOpt = new Option(cfg.assetText || cfg.assetVal, String(cfg.assetVal), true, true);
        assetSel.appendChild(matchedOpt);
      }
      if (!matchedOpt) {
        return {
          ok: false,
          error: `تعذر تحديد السيارة (${cfg.assetText}) في قائمة قيود (عدد الخيارات: ${assetSel.options.length}).`,
        };
      }
      setSelect(assetSel, matchedOpt.value);
    } else {
      const allOpt =
        Array.from(assetSel.options).find((o) => normAr(o.textContent).includes(normAr('جميع الاصول')) || /all/i.test(o.textContent)) ||
        assetSel.options[0];
      if (allOpt) setSelect(assetSel, allOpt.value);
    }

    // Let Qoyod's own JS run #classification_info_posting and set #depreciation_is_completed_posting!
    await sleep(1400);

    // STEP 4: Select Period Type ("daily" / "monthly")
    setSelect(periodSel, cfg.periodVal || 'daily');
    await sleep(300);

    // STEP 5: Set From Date & To Date using Qoyod's own Datepicker API (auto-formats to Qoyod's exact format!)
    const setDate = (inp, iso) => {
      const [y, m, d] = String(iso).split('-').map(Number);
      const jsDate = new Date(y, m - 1, d);
      if ($) {
        const $i = $(inp);
        try {
          if (typeof $i.datepicker === 'function') {
            $i.datepicker('setDate', jsDate);
            $i.datepicker('update', jsDate);
          }
        } catch {}
        try {
          if (typeof $i.flatpickr === 'function' || inp._flatpickr) {
            inp._flatpickr?.setDate(iso, true);
          }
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

    setDate(fromInp, cfg.fromDate);
    await sleep(250);
    setDate(toInp, cfg.toDate);
    await sleep(600);

    const refVal = (refInp?.value || '').trim() || cfg.qoyodRef || null;
    const snapshotBeforeSave = {
      catVal: catSel.value,
      assetVal: assetSel.value,
      periodVal: periodSel.value,
      fromVal: fromInp.value,
      toVal: toInp.value,
      isCompleted: form.querySelector('#depreciation_is_completed_posting, input[name="is_completed"]')?.value || '',
      assetIdsHidden: form.querySelector('input[name="asset_ids"]')?.value || '',
      classInfo: (document.querySelector('#classification_info_posting')?.textContent || '').trim().slice(0, 140),
    };

    // STEP 6: Click Qoyod's REAL "حفظ" button natively in MAIN world!
    saveBtn.disabled = false;
    saveBtn.click();

    return { ok: true, qoyodRef: refVal, snapshotBeforeSave };
  })();
}

// Polls the minimized window after clicking Save: clicks any confirmation modal (Swal/Bootstrap) OR reads visible error/success!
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

  // 1. Check SweetAlert / modal dialogs: distinguish ERROR dialogs from CONFIRM dialogs
  const swalPopup = document.querySelector('.swal2-popup, .sweet-alert');
  if (swalPopup && isVis(swalPopup)) {
    const isErrIcon = Boolean(
      swalPopup.querySelector('.swal2-error, .swal2-icon-error, .sa-error') &&
        isVis(swalPopup.querySelector('.swal2-error, .swal2-icon-error, .sa-error'))
    );
    const hasCancel = Boolean(
      swalPopup.querySelector('.swal2-cancel, button.cancel') &&
        isVis(swalPopup.querySelector('.swal2-cancel, button.cancel'))
    );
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

  // 2. Check if already redirected away from /depreciations/new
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

  // 3. Check for visible validation errors on the form / toastr / SweetAlert
  const errEls = Array.from(
    document.querySelectorAll(
      '.alert-danger, .toast-error, .toast-warning, .parsley-errors-list li, .field_with_errors .help-block, .invalid-feedback, .swal2-html-container, .sweet-alert p, #error_explanation li, .error-message, .text-danger'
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

async function runHybridDepreciationJob(job, appTabId) {
  const progress = (step, message) => notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_PROGRESS', step, message });
  const finish = async (result) => {
    const full = { jobId: job.id, finishedAt: Date.now(), ...result };
    await chrome.storage.local.set({ pendingJob: null, lastResult: full });
    await notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_DONE', result: full });
  };

  let minWinId = null;
  try {
    const targetUrl = await getSavedDeUrl();
    await progress('resolve', '1/4 تجهيز معرّف الأصل والتصنيف في الخلفية...');

    const resolved = await preResolveQoyodIds(job, targetUrl);
    if (resolved.needsLogin) {
      await finish({
        ok: false,
        needsLogin: true,
        message: 'حساب قيود يحتاج تسجيل الدخول أولاً في Chrome. سجّل الدخول في قيود ثم أعد الضغط هنا.',
      });
      return;
    }
    if (resolved.error) {
      await finish({ ok: false, message: resolved.error });
      return;
    }

    await progress('open_min', '2/4 تشغيل محرك شاشة قيود مصغّراً في الخلفية (بدون إظهار قيود)...');
    const win = await chrome.windows.create({
      url: targetUrl,
      type: 'popup',
      state: 'minimized',
    });
    minWinId = win?.id || null;
    const tabId = win?.tabs?.[0]?.id;
    if (!tabId) {
      await finish({ ok: false, message: 'تعذر إنشاء نافذة الخلفية المصغّرة.' });
      return;
    }

    const loadedTab = await waitForTabComplete(tabId, 16000);
    if (loadedTab?.url && /login|sign_in|users\/sign_in/i.test(loadedTab.url)) {
      await finish({
        ok: false,
        needsLogin: true,
        message: 'حساب قيود يحتاج تسجيل الدخول أولاً في Chrome.',
      });
      return;
    }

    await sleep(600);
    await progress('fill', `3/4 تعبئة ${resolved.qoyodRef || 'DE'} (${job.assetName}) وتشغيل الحفظ...`);

    const [{ result: fillRes } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: qoyodMainWorldFillAndSubmit,
      args: [
        {
          runMode: job.runMode,
          catVal: resolved.catVal,
          catText: resolved.catText,
          assetVal: resolved.assetVal,
          assetText: resolved.assetText,
          periodVal: resolved.periodVal,
          fromDate: job.fromDate,
          toDate: job.toDate,
          qoyodRef: resolved.qoyodRef,
        },
      ],
    });

    if (!fillRes || !fillRes.ok) {
      await finish({ ok: false, message: fillRes?.error || 'تعذر تعبئة نموذج قيود.' });
      return;
    }

    const qoyodRef = fillRes.qoyodRef || resolved.qoyodRef;
    await progress('saving', `4/4 جاري اعتماد وحفظ ${qoyodRef || 'DE'} داخل قيود...`);

    // Poll up to 16 seconds for navigation, confirm modal, or error toast
    let outcome = { state: 'waiting' };
    for (let i = 0; i < 22; i += 1) {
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
          await progress('confirming', `4/4 تم الضغط على تأكيد (${pollRes.confirmText || 'نعم'}) وجاري إتمام الحفظ...`);
          continue;
        }
        if (pollRes.state === 'saved' || pollRes.state === 'error') {
          break;
        }
      } catch {
        // Tab is mid-navigation; wait for next poll tick
      }
    }

    if (outcome.state === 'saved') {
      await finish({
        ok: true,
        autoSaved: true,
        qoyodRef,
        message: `✅ تم ترحيل وحفظ الإهلاك الرسمي (${qoyodRef || 'DE'}) في قيود بنجاح! جاري مزامنة الأرصدة...`,
      });
      return;
    }

    const snap = fillRes.snapshotBeforeSave || {};
    await finish({
      ok: false,
      message:
        outcome.state === 'error'
          ? `رسالة من قيود: ${outcome.message} [from=${snap.fromVal}, to=${snap.toVal}, isCompleted=${snap.isCompleted}, info=${snap.classInfo}]`
          : `لم يكتمل الحفظ في قيود خلال المهلة (url=${outcome.url || '?'} | from=${snap.fromVal} | to=${snap.toVal} | isCompleted=${snap.isCompleted} | info=${snap.classInfo}).`,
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
        const { pendingJob = null, lastResult = null } = await chrome.storage.local.get(['pendingJob', 'lastResult']);
        sendResponse({ ok: true, version: EXT_VERSION, qoyodDeUrl, pendingJob, lastResult });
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

        runHybridDepreciationJob(job, appTabId);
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
