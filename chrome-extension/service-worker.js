// Ofoq Al-Binaa — Manifest V3 Background Service Worker v1.5.0
// 100% Pure Silent HTTP execution against Qoyod's official Fixed Assets Depreciation screen (/tenant/depreciations/new).
// ZERO Qoyod tabs or windows are ever opened! Uses the user's own authenticated Chrome session via fetch(..., { credentials: 'include' }).

const DEFAULT_DE_URL = 'https://app.qoyod.com/tenant/depreciations/new';
const QOYOD_ORIGIN = 'https://app.qoyod.com';
const EXT_VERSION = '1.5.5';
const DNR_RULE_ID = 9001;

async function enableQoyodOriginHeaders(refererUrl) {
  if (!chrome.declarativeNetRequest?.updateSessionRules) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [DNR_RULE_ID],
      addRules: [
        {
          id: DNR_RULE_ID,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Origin', operation: 'set', value: QOYOD_ORIGIN },
              { header: 'Referer', operation: 'set', value: refererUrl || DEFAULT_DE_URL },
            ],
          },
          condition: {
            urlFilter: '||app.qoyod.com/tenant/depreciations',
            resourceTypes: ['xmlhttprequest', 'other'],
          },
        },
      ],
    });
  } catch {}
}

async function clearQoyodOriginHeaders() {
  if (!chrome.declarativeNetRequest?.updateSessionRules) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [DNR_RULE_ID] });
  } catch {}
}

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
  // 1. CSRF token
  let csrfToken = '';
  const metaMatches = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaMatches) {
    const a = parseAttrs(tag);
    if (a.name === 'csrf-token' && a.content) {
      csrfToken = a.content;
      break;
    }
  }

  // 2. Labels map by `for`
  const labelMap = {};
  const labelRe = /<label\b([^>]*)>([\s\S]*?)<\/label>/gi;
  let lm;
  while ((lm = labelRe.exec(html)) !== null) {
    const a = parseAttrs(lm[1]);
    if (a.for) labelMap[a.for] = stripTags(lm[2]);
  }

  // 3. Parse all forms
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
      const preChunk = inner.slice(Math.max(0, im.index - 220), im.index);
      const nearLabel = labelMap[ia.id] || stripTags(preChunk).slice(-45);
      inputs.push({
        type: (ia.type || 'text').toLowerCase(),
        name: ia.name || '',
        id: ia.id || '',
        value: ia.value || '',
        placeholder: ia.placeholder || '',
        className: ia.class || '',
        attrs: ia,
        label: nearLabel,
      });
    }

    const selects = [];
    const selectRe = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
    let sm;
    while ((sm = selectRe.exec(inner)) !== null) {
      const sa = parseAttrs(sm[1]);
      const optInner = sm[2];
      const options = [];
      const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
      let om;
      while ((om = optRe.exec(optInner)) !== null) {
        const oa = parseAttrs(om[1]);
        options.push({
          value: oa.value !== undefined ? oa.value : stripTags(om[2]),
          text: stripTags(om[2]),
          selected: 'selected' in oa,
          disabled: 'disabled' in oa,
        });
      }
      const preChunk = inner.slice(Math.max(0, sm.index - 220), sm.index);
      const nearLabel = labelMap[sa.id] || stripTags(preChunk).slice(-45);
      selects.push({
        name: sa.name || '',
        id: sa.id || '',
        className: sa.class || '',
        attrs: sa,
        label: nearLabel,
        options,
      });
    }

    const buttons = [];
    const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
    let bm;
    while ((bm = btnRe.exec(inner)) !== null) {
      const ba = parseAttrs(bm[1]);
      buttons.push({
        type: (ba.type || 'submit').toLowerCase(),
        name: ba.name || '',
        value: ba.value || '',
        text: stripTags(bm[2]),
      });
    }

    forms.push({
      action: resolveUrl(attrs.action || pageUrl, pageUrl),
      method: (attrs.method || 'post').toUpperCase(),
      enctype: attrs.enctype || 'application/x-www-form-urlencoded',
      id: attrs.id || '',
      className: attrs.class || '',
      attrs,
      inputs,
      selects,
      buttons,
      text: stripTags(inner),
    });
  }

  // 4. Scripts (inline + external)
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

function chooseDepreciationForm(forms) {
  if (!forms.length) return null;
  let best = null;
  let bestScore = -1;
  for (const f of forms) {
    let score = 0;
    const t = normAr(f.text);
    if (/depreciat/i.test(f.action)) score += 30;
    if (f.selects.length >= 2) score += 25;
    if (t.includes(normAr('تصنيف الاصل'))) score += 30;
    if (t.includes(normAr('اسم الاصل'))) score += 20;
    if (t.includes(normAr('فتره الاهلاك'))) score += 20;
    if (f.inputs.some((i) => /^DE\d+$/i.test(i.value))) score += 25;
    if (f.method === 'POST') score += 10;
    if (score > bestScore) {
      bestScore = score;
      best = f;
    }
  }
  return bestScore >= 20 ? best : forms[0];
}

function identifyFormFields(form) {
  const selects = form.selects || [];
  const visibleInputs = (form.inputs || []).filter(
    (i) => !['hidden', 'submit', 'button', 'checkbox', 'radio'].includes(i.type)
  );

  const findSel = (patterns, optionPatterns, fallbackIdx, exclude = []) => {
    const pool = selects.filter((s) => !exclude.includes(s));
    for (const s of pool) {
      const hay = normAr(`${s.label} ${s.name} ${s.id}`);
      if (patterns.some((p) => hay.includes(normAr(p)))) return s;
    }
    if (optionPatterns?.length) {
      for (const s of pool) {
        if (s.options.some((o) => optionPatterns.some((p) => normAr(o.text).includes(normAr(p))))) {
          return s;
        }
      }
    }
    return pool[0] || selects[fallbackIdx] || null;
  };

  const catSelect = findSel(['تصنيف الاصل', 'asset_classification', 'classification', 'category'], ['سيارات', 'يرجى الاختيار'], 0, []);
  const assetSelect = findSel(['اسم الاصل', 'asset_ids', 'asset_id', 'fixed_asset', 'product_id'], ['جميع الاصول'], 1, [catSelect]);
  const periodSelect = findSel(['فتره الاهلاك', 'depreciation_run', 'period', 'interval'], ['يومي', 'يومى', 'شهري', 'daily'], 2, [catSelect, assetSelect]);

  const refInput =
    visibleInputs.find((i) => /^DE\d+$/i.test(i.value)) ||
    visibleInputs.find((i) => /ref|reference|المرجعي/i.test(`${i.name} ${i.id} ${i.label}`)) ||
    null;

  const dateCandidates = visibleInputs.filter((i) => i !== refInput);
  const fromInput =
    dateCandidates.find((i) => /from|start/i.test(`${i.name} ${i.id}`) || normAr(i.label).endsWith('من')) ||
    dateCandidates[0] ||
    null;
  const toInput =
    dateCandidates.find((i) => i !== fromInput && (/to|end/i.test(`${i.name} ${i.id}`) || normAr(i.label).endsWith('الي'))) ||
    dateCandidates.find((i) => i !== fromInput) ||
    null;

  return { refInput, catSelect, assetSelect, periodSelect, fromInput, toInput };
}

function formatDateForInput(input, isoDate) {
  if (!input || !isoDate) return isoDate;
  const hint = `${input.placeholder || ''} ${input.value || ''} ${input.attrs['data-date-format'] || ''}`;
  if (input.type === 'date') return isoDate;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(hint.trim()) || /dd\/mm\/yyyy/i.test(hint)) {
    const [y, m, d] = isoDate.split('-');
    return `${d}/${m}/${y}`;
  }
  if (/^\d{2}-\d{2}-\d{4}$/.test(hint.trim()) || /dd-mm-yyyy/i.test(hint)) {
    const [y, m, d] = isoDate.split('-');
    return `${d}-${m}-${y}`;
  }
  return isoDate;
}

function extractAjaxUrlCandidates(parsed, form, catSelect, assetSelect, catVal) {
  const urls = new Set();
  const addCandidate = (raw) => {
    if (!raw || typeof raw !== 'string') return;
    let u = raw.trim().replace(/^['"`]|['"`]$/g, '');
    if (!u || u.length < 4 || u.startsWith('#') || /^javascript:/i.test(u)) return;
    u = u
      .replace(/\{(?:id|classification_id|category_id|asset_classification_id)\}/gi, encodeURIComponent(catVal))
      .replace(/\$\{[^}]+\}/g, encodeURIComponent(catVal));
    if (u.startsWith('/') || /^https?:\/\/app\.qoyod\.com/i.test(u)) {
      urls.add(resolveUrl(u, DEFAULT_DE_URL));
    }
  };

  // 1. Check data-* attributes on catSelect, assetSelect, form
  for (const el of [catSelect, assetSelect, form]) {
    if (!el?.attrs) continue;
    for (const [k, v] of Object.entries(el.attrs)) {
      if (k.startsWith('data-') && (/url|href|path|ajax|source|endpoint/i.test(k) || /^\/tenant\//.test(v))) {
        addCandidate(v);
      }
    }
  }

  // 2. Scan inline scripts for tenant URLs related to depreciations / assets / classifications
  const allInline = (parsed.inlineScripts || []).join('\n');
  const urlMatches = allInline.match(/['"`](\/tenant\/[a-zA-Z0-9_\/\-\.?=&%{}]+)['"`]/g) || [];
  for (const m of urlMatches) {
    if (/asset|depreciat|classif|product|categor/i.test(m)) {
      addCandidate(m);
    }
  }

  // Also detect template strings like `/tenant/.../${val}` or "/tenant/.../" + val
  const concatRe = /['"`](\/tenant\/[a-zA-Z0-9_\/\-\.?=&%]+)['"`]\s*\+/g;
  let cm;
  while ((cm = concatRe.exec(allInline)) !== null) {
    if (/asset|depreciat|classif|product|categor/i.test(cm[1])) {
      const base = cm[1];
      addCandidate(base.endsWith('=') || base.endsWith('/') ? `${base}${encodeURIComponent(catVal)}` : `${base}/${encodeURIComponent(catVal)}`);
    }
  }

  return Array.from(urls);
}

function parseAssetsFromAjaxResponse(text) {
  const options = [];
  const trimmed = String(text || '').trim();
  if (!trimmed) return options;

  // Try JSON first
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
            const txt =
              item.name ||
              item.text ||
              item.name_ar ||
              item.label ||
              item.title ||
              `${item.name_ar || ''} ${item.name_en || ''}`.trim();
            if (val !== undefined && txt) {
              options.push({ value: String(val), text: String(txt) });
            }
          }
        }
      }
      if (options.length) return options;
    } catch {}
  }

  // Try <option> HTML
  const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
  let om;
  while ((om = optRe.exec(trimmed)) !== null) {
    const oa = parseAttrs(om[1]);
    const txt = stripTags(om[2]);
    if (txt) options.push({ value: oa.value !== undefined ? oa.value : txt, text: txt });
  }
  return options;
}

async function fetchAssetsViaPageScripts(parsed, form, catSelect, assetSelect, catVal, csrfToken) {
  const candidates = extractAjaxUrlCandidates(parsed, form, catSelect, assetSelect, catVal);
  const triedUrls = [];

  // Also scan up to 3 Qoyod JS bundles linked on the page for asset URLs AND depreciation form rules
  const bundleHints = [];
  const bundleRules = { isCompletedSnippets: [], dateFormat: null };
  const relevantBundles = (parsed.scriptSrcs || [])
    .filter((s) => /qoyod|\/assets\/|\/packs\//i.test(s) && !/google|gtm|intercom|crisp|hotjar|clarity|zendesk|sentry|facebook|analytics/i.test(s))
    .slice(0, 3);

  for (const src of relevantBundles) {
    try {
      const res = await fetch(src, { credentials: 'include' });
      if (!res.ok) continue;
      const js = await res.text();
      const anchors = [catSelect?.id, assetSelect?.id, 'depreciation_asset', 'asset_classification', 'get_assets', 'depreciable_assets'].filter(Boolean);
      for (const anchor of anchors) {
        let idx = js.indexOf(anchor);
        if (idx === -1) continue;
        const snippet = js.slice(Math.max(0, idx - 400), Math.min(js.length, idx + 800));
        bundleHints.push(snippet.replace(/\s+/g, ' ').slice(0, 220));
        const urlMatches = snippet.match(/['"`](\/tenant\/[a-zA-Z0-9_\/\-\.?=&%{}]+)['"`]/g) || [];
        for (const m of urlMatches) {
          let u = m.slice(1, -1);
          if (u.endsWith('=')) u += encodeURIComponent(catVal);
          candidates.push(resolveUrl(u, DEFAULT_DE_URL));
        }
      }
      for (const ruleAnchor of ['depreciation_is_completed_posting', 'classification_info_posting', 'is_completed']) {
        const rIdx = js.indexOf(ruleAnchor);
        if (rIdx !== -1) {
          bundleRules.isCompletedSnippets.push(
            js.slice(Math.max(0, rIdx - 120), Math.min(js.length, rIdx + 280)).replace(/\s+/g, ' ')
          );
          break;
        }
      }
      const dfMatch = js.match(/depreciation_from_date[\s\S]{0,200}format\s*:\s*['"]([^'"]+)['"]/i);
      if (dfMatch && !bundleRules.dateFormat) bundleRules.dateFormat = dfMatch[1];
    } catch {}
  }

  const uniqueCandidates = Array.from(new Set(candidates));
  for (const rawUrl of uniqueCandidates) {
    const variants = [rawUrl];
    if (!rawUrl.includes(encodeURIComponent(catVal)) && !rawUrl.includes('?')) {
      variants.push(`${rawUrl}?classification_id=${encodeURIComponent(catVal)}`);
      variants.push(`${rawUrl}?asset_classification_id=${encodeURIComponent(catVal)}`);
      variants.push(`${rawUrl}?id=${encodeURIComponent(catVal)}`);
    }
    for (const u of variants) {
      triedUrls.push(u);
      try {
        const res = await fetch(u, {
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            'X-CSRF-Token': csrfToken || '',
            Accept: 'application/json, text/javascript, text/html, */*',
            Referer: DEFAULT_DE_URL,
          },
        });
        if (!res.ok) continue;
        const txt = await res.text();
        const opts = parseAssetsFromAjaxResponse(txt);
        if (opts.length > 0) {
          return { options: opts, matchedUrl: u, triedUrls, bundleHints, bundleRules };
        }
      } catch {}
    }
  }

  return { options: [], matchedUrl: null, triedUrls, bundleHints, bundleRules };
}

function diffHtmlErrors(getHtml, postHtml) {
  const toSegments = (h) => {
    const noScripts = String(h || '')
      .replace(/<script[\s\S]*?<\/script>/gi, '\n')
      .replace(/<style[\s\S]*?<\/style>/gi, '\n')
      .replace(/<!--[\s\S]*?-->/g, '\n')
      .replace(/<\/?(?:div|p|li|ul|ol|tr|td|th|h[1-6]|span|small|label|strong|em|br|section|article|header|footer|button)[^>]*>/gi, '\n');
    return noScripts
      .split('\n')
      .map((s) => decodeHtml(s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
      .filter((s) => s && s.length >= 3 && s !== '×' && s !== 'x');
  };
  const beforeSet = new Set(toSegments(getHtml));
  const afterSegs = toSegments(postHtml);
  const added = [];
  const seen = new Set();
  for (const seg of afterSegs) {
    if (!beforeSet.has(seg) && !seen.has(seg)) {
      seen.add(seg);
      added.push(seg);
    }
  }
  return added.join(' — ').slice(0, 320);
}

function extractErrorsFromResponse(bodyText) {
  const raw = String(bodyText || '').trim();
  if (!raw) return '';

  // 1. JSON response
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const data = JSON.parse(raw);
      if (typeof data === 'string') return data.slice(0, 300);
      if (data.error) return String(data.error).slice(0, 300);
      if (data.message) return String(data.message).slice(0, 300);
      if (data.errors) {
        return (typeof data.errors === 'string' ? data.errors : JSON.stringify(data.errors)).slice(0, 300);
      }
      return JSON.stringify(data).slice(0, 300);
    } catch {}
  }

  // 2. HTML error blocks (Rails / Bootstrap / Parsley / Flash)
  const errBlocks = [];
  const patterns = [
    /<div\b[^>]*class="[^"]*(?:alert-danger|alert-error|alert\b|error-explanation|error_explanation|field_with_errors|invalid-feedback|toast-error)[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
    /<ul\b[^>]*class="[^"]*(?:error|errors|parsley)[^"]*"[^>]*>([\s\S]*?)<\/ul>/gi,
    /<li\b[^>]*class="[^"]*(?:parsley-|error)[^"]*"[^>]*>([\s\S]*?)<\/li>/gi,
    /<(?:span|p|small)\b[^>]*class="[^"]*(?:error|invalid-feedback|field_with_errors|text-danger)[^"]*"[^>]*>([\s\S]*?)<\/(?:span|p|small)>/gi,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(raw)) !== null) {
      const t = stripTags(m[1]);
      if (t && t.length > 2 && !/^\s*×\s*$/.test(t)) errBlocks.push(t);
    }
  }
  if (errBlocks.length) {
    return Array.from(new Set(errBlocks)).join(' — ').slice(0, 320);
  }

  // 3. Check inside <script> blocks for Rails/Toastr/Swal/Bootstrap flash error calls
  const scriptErrors = [];
  const scRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let scm;
  while ((scm = scRe.exec(raw)) !== null) {
    const js = scm[1];
    if (!/(?:toastr|swal|error|danger|warning|flash|notify|alert|خطأ|لا يمكن|مطلوب|سابق|تاريخ|موجود)/i.test(js)) continue;
    const callRe = /(?:toastr\.(?:error|warning)|Swal\.fire|notify|showError|flash(?:Error|Message)?)\s*\(\s*([\s\S]{1,260}?)\)/gi;
    let cm;
    while ((cm = callRe.exec(js)) !== null) {
      const cleanedCall = cm[1].replace(/\s+/g, ' ').trim();
      if (cleanedCall) scriptErrors.push(cleanedCall);
    }
    const arStrRe = /["']([^"'\n]{4,180}[\u0600-\u06FF][^"'\n]{0,180})["']/g;
    let am;
    while ((am = arStrRe.exec(js)) !== null) {
      const s = am[1].trim();
      if (/(?:خطأ|لا يمكن|مطلوب|موجود|مكرر|تاريخ|فترة|أصل|اهلاك|إهلاك|غير|فشل|مسجل|مرحل|صالح|حقل)/i.test(s)) {
        scriptErrors.push(s);
      }
    }
  }
  if (scriptErrors.length) {
    return Array.from(new Set(scriptErrors)).join(' — ').slice(0, 340);
  }

  // 4. Check element immediately around close button "×" (flash/banner message)
  const xBannerRe = /<(?:div|p|section)\b[^>]*>[^<]{0,80}(?:&times;|×)[\s\S]{1,300}?<\/(?:div|p|section)>/gi;
  let xm;
  while ((xm = xBannerRe.exec(raw)) !== null) {
    const t = stripTags(xm[0]).replace(/^[×x]\s*/, '').trim();
    if (t && t.length > 4 && t.length < 240 && !/الأصول الثابتة الإهلاك إهلاك جديد/.test(t)) {
      errBlocks.push(t);
    }
  }
  if (errBlocks.length) {
    return Array.from(new Set(errBlocks)).join(' — ').slice(0, 320);
  }

  // 5. Fallback: strip scripts/styles and look for flash/error keywords or short body
  const cleaned = stripTags(raw.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));
  if (cleaned.length <= 260) return cleaned;
  const match = cleaned.match(/.{0,60}(?:خطأ|غير صالح|مطلوب|لا يمكن|موجود|مكرر|فشل|تاريخ|فترة|invalid|error|required|blank|cannot|must).{0,120}/i);
  return match ? match[0].trim() : '';
}

function resolveStep1HiddenOrRadioFields(form, html, params) {
  // Handle radio inputs (e.g. Step 1 depreciation type cards)
  const radiosByName = new Map();
  for (const inp of form.inputs || []) {
    if (inp.type === 'radio' && inp.name) {
      if (!radiosByName.has(inp.name)) radiosByName.set(inp.name, []);
      radiosByName.get(inp.name).push(inp);
    }
  }
  for (const [name, list] of radiosByName.entries()) {
    const preferred =
      list.find((r) => /record|depreciable|مسجل|asset/i.test(`${r.value} ${r.id} ${r.label} ${r.className}`)) ||
      list.find((r) => 'checked' in (r.attrs || {})) ||
      list[0];
    if (preferred) params.set(name, preferred.value);
  }

  // Check empty hidden inputs that represent Step-1 depreciation type (e.g. depreciation[depreciation_type])
  for (const inp of form.inputs || []) {
    if (inp.type !== 'hidden' || !inp.name || inp.value) continue;
    if (/type|kind|mode|entry/i.test(`${inp.name} ${inp.id}`)) {
      // Look in page HTML/JS for what value Step 1 sets for "إهلاك مسجل" / recorded
      const idPat = inp.id ? new RegExp(`${inp.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\)?\\.val\\(["']([^"']+)["']\\)`, 'gi') : null;
      const vals = [];
      if (idPat) {
        let m;
        while ((m = idPat.exec(html)) !== null) vals.push(m[1]);
      }
      const dataTypeMatches = html.match(/data-(?:depreciation-)?type=["']([^"']+)["']/gi) || [];
      for (const dm of dataTypeMatches) {
        const mv = dm.match(/=["']([^"']+)["']/);
        if (mv) vals.push(mv[1]);
      }
      const chosen = vals.find((v) => /record|depreciable|normal|asset|regular/i.test(v)) || vals[0];
      if (chosen) params.set(inp.name, chosen);
    }
  }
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

async function runSilentDepreciationJob(job, appTabId) {
  const progress = (step, message) => notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_PROGRESS', step, message });
  const finish = async (result) => {
    const full = { jobId: job.id, finishedAt: Date.now(), ...result };
    await chrome.storage.local.set({ pendingJob: null, lastResult: full });
    await notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_DONE', result: full });
  };

  try {
    const targetUrl = await getSavedDeUrl();
    await progress('fetch_form', '1/4 الاتصال الصامت بشاشة إهلاك قيود (بدون فتح أي تبويب)...');

    const getRes = await fetch(targetUrl, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      headers: { Accept: 'text/html,application/xhtml+xml,*/*' },
    });

    const finalGetUrl = getRes.url || targetUrl;
    if (getRes.status === 401 || getRes.status === 403 || /login|sign_in|users\/sign_in/i.test(finalGetUrl)) {
      await finish({
        ok: false,
        needsLogin: true,
        message: 'حساب قيود يحتاج تسجيل الدخول أولاً في Chrome. سجّل الدخول في قيود ثم أعد الضغط هنا.',
      });
      return;
    }

    if (!getRes.ok) {
      await finish({
        ok: false,
        message: `تعذر قراءة شاشة إهلاك قيود (رمز الاستجابة ${getRes.status}).`,
      });
      return;
    }

    const html = await getRes.text();
    if (/name="user\[password\]"|users\/sign_in/i.test(html) && !/depreciat/i.test(html)) {
      await finish({
        ok: false,
        needsLogin: true,
        message: 'جلسة قيود منتهية في Chrome. سجّل الدخول في قيود ثم أعد المحاولة.',
      });
      return;
    }

    await progress('parse_form', '2/4 تجهيز بيانات الإهلاك الرسمي (تصنيف الأصل + الفترة)...');
    const parsed = parseQoyodHtml(html, finalGetUrl);
    const form = chooseDepreciationForm(parsed.forms);

    if (!form) {
      await finish({
        ok: false,
        message: `لم يتم العثور على نموذج الإهلاك داخل استجابة قيود (url=${finalGetUrl}, forms=${parsed.forms.length}).`,
      });
      return;
    }

    const { refInput, catSelect, assetSelect, periodSelect, fromInput, toInput } = identifyFormFields(form);
    const qoyodRef = refInput?.value?.trim() || null;

    // Pick classification ("سيارات")
    const pickedCat = catSelect
      ? pickBestOption(catSelect.options, [job.classification || 'سيارات', 'سيارات', 'Fleet', 'Vehicles'])
      : null;

    if (!pickedCat) {
      const catOpts = (catSelect?.options || []).map((o) => o.text).filter(Boolean).slice(0, 6);
      await finish({
        ok: false,
        message: `تعذر إيجاد تصنيف الأصل (${job.classification || 'سيارات'}) في قيود. المتاح: [${catOpts.join(' | ') || 'فارغ'}] (form=${form.action})`,
      });
      return;
    }

    // Pick period type ("يومي" / "يومى")
    const pickedPeriod = periodSelect
      ? pickBestOption(periodSelect.options, [
          job.periodTypeLabel || 'يومي',
          'يومى',
          job.calcMethod === 'equal_12' ? 'شهري' : 'يومي',
          'Daily',
          'Monthly',
        ])
      : null;

    // Pick asset ("جميع الأصول" for batch, or specific car for single)
    let pickedAsset = null;
    let ajaxDiag = null;
    if (job.runMode !== 'single') {
      pickedAsset = assetSelect
        ? pickBestOption(assetSelect.options, ['جميع الأصول', 'جميع الاصول', 'All Assets', 'الكل']) ||
          assetSelect.options[0] || { value: '', text: 'جميع الأصول' }
        : { value: '', text: 'جميع الأصول' };
    } else {
      await progress('fetch_assets', `3/4 جلب معرّف السيارة (${job.assetName}) من قيود...`);
      const plateDigits = (String(job.assetName || '').match(/\d{3,4}/g) || []).filter((d) => !/^202\d$/.test(d));
      const wantedAssetCandidates = [job.assetName, job.assetNameEn, job.sku, ...plateDigits].filter(Boolean);

      // First check options already embedded in the HTML
      if (assetSelect?.options?.length > 1) {
        pickedAsset = pickBestOption(assetSelect.options, wantedAssetCandidates);
      }

      // If not embedded, query Qoyod's own AJAX endpoint discovered from the page HTML/JS
      if (!pickedAsset) {
        ajaxDiag = await fetchAssetsViaPageScripts(parsed, form, catSelect, assetSelect, pickedCat.value, parsed.csrfToken);
        if (ajaxDiag.options.length) {
          pickedAsset = pickBestOption(ajaxDiag.options, wantedAssetCandidates);
        }
      }

      if (!pickedAsset) {
        const diagParts = [
          `action=${form.action}`,
          `cat=${catSelect?.name || '?'}#${catSelect?.id || '?'}=${pickedCat.value}`,
          `asset=${assetSelect?.name || '?'}#${assetSelect?.id || '?'}`,
          `assetData=${JSON.stringify(Object.fromEntries(Object.entries(assetSelect?.attrs || {}).filter(([k]) => k.startsWith('data-'))))}`,
          `catData=${JSON.stringify(Object.fromEntries(Object.entries(catSelect?.attrs || {}).filter(([k]) => k.startsWith('data-'))))}`,
          `tried=${(ajaxDiag?.triedUrls || []).slice(0, 3).join(',') || 'none'}`,
          ajaxDiag?.bundleHints?.length ? `js=${ajaxDiag.bundleHints[0].slice(0, 140)}` : '',
        ].filter(Boolean);
        await finish({
          ok: false,
          message: `تعذر جلب قائمة السيارات من قيود تلقائياً لـ (${job.assetName}). التشخيص: ${diagParts.join(' | ')}`,
        });
        return;
      }
    }

    // Helper to build & submit the exact Rails POST payload
    const submitDepreciationForm = async (overrides = {}) => {
      const p = new URLSearchParams();
      for (const inp of form.inputs || []) {
        if (!inp.name) continue;
        if (inp.type === 'hidden') p.set(inp.name, inp.value);
      }
      resolveStep1HiddenOrRadioFields(form, html, p);
      if (parsed.csrfToken && !p.has('authenticity_token')) p.set('authenticity_token', parsed.csrfToken);
      if (refInput?.name && qoyodRef) p.set(refInput.name, qoyodRef);
      if (catSelect?.name) p.set(catSelect.name, pickedCat.value);
      if (assetSelect?.name && pickedAsset) p.set(assetSelect.name, pickedAsset.value);
      if (pickedAsset?.value && job.runMode === 'single' && p.has('asset_ids') && !p.get('asset_ids')) {
        p.set('asset_ids', pickedAsset.value);
      }
      if (periodSelect?.name && pickedPeriod) p.set(periodSelect.name, pickedPeriod.value);
      if (fromInput?.name) p.set(fromInput.name, overrides.fromDate || formatDateForInput(fromInput, job.fromDate));
      if (toInput?.name) p.set(toInput.name, overrides.toDate || formatDateForInput(toInput, job.toDate));
      if (overrides.isCompleted !== undefined && p.has('is_completed')) p.set('is_completed', overrides.isCompleted);
      if (overrides.dropAssetIds) p.delete('asset_ids');

      const submitInput = (form.inputs || []).find((i) => i.type === 'submit' && i.name);
      if (submitInput) p.set(submitInput.name, submitInput.value || 'حفظ');

      await enableQoyodOriginHeaders(finalGetUrl);
      let res;
      try {
        res = await fetch(form.action, {
          method: form.method === 'GET' ? 'GET' : 'POST',
          credentials: 'include',
          redirect: 'follow',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-CSRF-Token': parsed.csrfToken || '',
            Accept: 'text/html,application/xhtml+xml,application/json,*/*',
          },
          body: p.toString(),
        });
      } finally {
        await clearQoyodOriginHeaders();
      }
      const text = await res.text();
      const url = res.url || form.action;
      const redirected = Boolean(res.redirected);
      const hasForm = /<form\b[^>]*action="[^"]*\/depreciations(?:"|\?)/i.test(text);
      const diffErr = diffHtmlErrors(html, text);
      return { res, text, url, redirected, hasForm, diffErr, params: p };
    };

    const toDmyDash = (iso) => { const [y, m, d] = iso.split('-'); return `${d}-${m}-${y}`; };
    const toDmySlash = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };

    await progress('posting', `4/4 جاري ترحيل ${qoyodRef || 'إهلاك DE'} مباشرة في قيود (بدون فتح قيود)...`);
    let attempt = await submitDepreciationForm();
    const firstDiffErr = attempt.diffErr;

    // If Rails re-rendered :new (NOT redirected -> nothing saved!), smartly auto-retry common Qoyod form variations in one click!
    if (attempt.res.ok && !attempt.redirected && attempt.hasForm) {
      const retryPlans = [
        { isCompleted: 'false' },
        { isCompleted: 'true' },
        { fromDate: toDmyDash(job.fromDate), toDate: toDmyDash(job.toDate), isCompleted: 'false' },
        { fromDate: toDmySlash(job.fromDate), toDate: toDmySlash(job.toDate), isCompleted: 'false' },
      ];
      for (const plan of retryPlans) {
        const next = await submitDepreciationForm(plan);
        attempt = next;
        if (next.res.ok && next.redirected && !next.hasForm) break;
      }
    }

    const { res: postRes, text: postText, url: postFinalUrl, redirected: wasRedirected, hasForm: hasFormAgain, diffErr, params } = attempt;
    const sentSummary = Array.from(params.entries())
      .filter(([k]) => k !== 'authenticity_token' && k !== 'utf8')
      .map(([k, v]) => `${k}=${v}`)
      .join('&');

    if (!postRes.ok || !wasRedirected || hasFormAgain) {
      const bestErr = firstDiffErr || diffErr || 'لم يظهر نص خطأ جديد في HTML';
      const jsRule = (ajaxDiag?.bundleRules?.isCompletedSnippets || [])[0] || '';
      await finish({
        ok: false,
        message: `رد قيود (${postRes.status} | redirect=${wasRedirected}): ${bestErr}${jsRule ? ` | JS: ${jsRule.slice(0, 220)}` : ''} | المرسل: [${sentSummary}]`,
      });
      return;
    }

    // Check if the redirected page is a Preview/Confirm step with an Approve/Post button
    const confirmLinkMatch = postText.match(/<(?:a|form)\b[^>]*(?:href|action)="([^"]*(?:approve|confirm|post|complete|publish)[^"]*)"/i);
    if (confirmLinkMatch) {
      await finish({
        ok: false,
        message: `قيود أنشأ مسودة (${qoyodRef || 'DE'}) ويحتاج تأكيد خطوة إضافية: url=${postFinalUrl} | confirm=${confirmLinkMatch[1]} | [${sentSummary}]`,
      });
      return;
    }

    await finish({
      ok: true,
      autoSaved: true,
      qoyodRef,
      message: `✅ تم ترحيل الإهلاك الرسمي (${qoyodRef || 'DE'}) في قيود بنجاح (${postFinalUrl})! جاري التحقق من زيادة الأرصدة...`,
    });
  } catch (err) {
    await finish({
      ok: false,
      message: `حدث خطأ أثناء الاتصال الصامت بقيود: ${err?.message || String(err)}`,
    });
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
        sendResponse({ ok: true, jobId: job.id, silent: true, zeroTab: true });

        // Execute 100% silently via HTTP in the background — ZERO Qoyod tabs opened!
        runSilentDepreciationJob(job, appTabId);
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
