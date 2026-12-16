// Ofoq Al-Binaa — Manifest V3 Background Service Worker v1.2.0
// Auto-injects bridge into already-open app tabs on install/reload and orchestrates Qoyod DE screen automation

const DEFAULT_DE_URL = 'https://www.qoyod.com/tenant/fixed_assets';

async function getSavedDeUrl() {
  const { qoyodDeUrl } = await chrome.storage.local.get('qoyodDeUrl');
  return qoyodDeUrl || '';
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'OFOQ_GET_CONFIG') {
        const qoyodDeUrl = (await getSavedDeUrl()) || DEFAULT_DE_URL;
        const { pendingJob = null, lastResult = null } = await chrome.storage.local.get(['pendingJob', 'lastResult']);
        sendResponse({ ok: true, version: '1.3.1', qoyodDeUrl, pendingJob, lastResult });
        return;
      }

      if (msg.type === 'OFOQ_SET_DE_URL' && msg.url) {
        const clean = String(msg.url).trim();
        await chrome.storage.local.set({ qoyodDeUrl: clean });
        sendResponse({ ok: true, qoyodDeUrl: clean });
        return;
      }

      if (msg.type === 'OFOQ_START_JOB') {
        const job = {
          ...(msg.job || {}),
          id: `job-${Date.now()}`,
          createdAt: Date.now(),
          status: 'pending',
          appTabId: sender.tab?.id || null,
        };

        const savedUrl = await getSavedDeUrl();
        const qoyodTabs = await chrome.tabs.query({ url: ['https://www.qoyod.com/*', 'https://*.qoyod.com/*'] });

        // Prefer an already-open Qoyod tab that is on a depreciation/new page!
        const deTab = qoyodTabs.find((t) => /depreciat/i.test(t.url || ''));
        const existingQoyodTab = deTab || qoyodTabs[0] || null;

        await chrome.storage.local.set({ pendingJob: job, lastResult: null });

        let targetTab;
        if (deTab && /new/i.test(deTab.url || '')) {
          // Already on Qoyod "إهلاك جديد" screen -> focus and run immediately without reloading away!
          targetTab = await chrome.tabs.update(deTab.id, { active: true });
          job.qoyodTabId = targetTab.id;
          await chrome.storage.local.set({ pendingJob: job });
          try {
            await chrome.scripting.executeScript({ target: { tabId: targetTab.id }, files: ['qoyod-autofill.js'] });
          } catch {}
        } else if (existingQoyodTab) {
          // If we already learned the exact DE URL, jump there; otherwise focus existing Qoyod tab & let content script navigate via sidebar!
          if (savedUrl && /depreciat/i.test(savedUrl)) {
            targetTab = await chrome.tabs.update(existingQoyodTab.id, { url: savedUrl, active: true });
          } else {
            targetTab = await chrome.tabs.update(existingQoyodTab.id, { active: true });
            job.qoyodTabId = targetTab.id;
            await chrome.storage.local.set({ pendingJob: job });
            try {
              await chrome.scripting.executeScript({ target: { tabId: targetTab.id }, files: ['qoyod-autofill.js'] });
            } catch {}
          }
        } else {
          const openUrl = savedUrl || (job.qoyodUrl && job.qoyodUrl.startsWith('https://') ? job.qoyodUrl : DEFAULT_DE_URL);
          targetTab = await chrome.tabs.create({ url: openUrl, active: true });
        }

        job.qoyodTabId = targetTab.id;
        await chrome.storage.local.set({ pendingJob: job });
        if (targetTab.windowId) {
          try {
            await chrome.windows.update(targetTab.windowId, { focused: true });
          } catch {}
        }
        sendResponse({ ok: true, jobId: job.id, qoyodTabId: targetTab.id, targetUrl: targetTab.url || savedUrl || DEFAULT_DE_URL });
        return;
      }

      if (msg.type === 'OFOQ_JOB_STATUS') {
        const { pendingJob } = await chrome.storage.local.get('pendingJob');
        const appTabId = pendingJob?.appTabId || null;

        if (msg.done) {
          const result = {
            jobId: pendingJob?.id || null,
            ok: Boolean(msg.ok),
            qoyodRef: msg.qoyodRef || null,
            message: msg.message || '',
            autoSaved: Boolean(msg.autoSaved),
            finishedAt: Date.now(),
          };
          await chrome.storage.local.set({ pendingJob: null, lastResult: result });
          await notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_DONE', result });

          if (msg.ok && msg.returnToApp && appTabId) {
            try {
              const appTab = await chrome.tabs.update(appTabId, { active: true });
              if (appTab?.windowId) {
                await chrome.windows.update(appTab.windowId, { focused: true });
              }
            } catch {}
          }
        } else {
          await notifyAppTab(appTabId, {
            type: 'OFOQ_EXT_JOB_PROGRESS',
            step: msg.step || '',
            message: msg.message || '',
          });
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'OFOQ_MAIN_TRIGGER' && sender.tab?.id && msg.fid) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: sender.tab.id },
            world: 'MAIN',
            args: [msg.fid, msg.value, Boolean(msg.isDate)],
            func: (fid, val, isDate) => {
              const el = document.querySelector(`[data-ofoq-fid="${fid}"]`);
              if (!el) return;
              try {
                if (window.jQuery) {
                  const $el = window.jQuery(el);
                  $el.val(val);
                  if (isDate && typeof $el.datepicker === 'function') {
                    try { $el.datepicker('update', val); } catch {}
                  }
                  $el.trigger('input').trigger('change').trigger('select2:select');
                  if (typeof $el.selectpicker === 'function') {
                    try { $el.selectpicker('refresh'); } catch {}
                  }
                }
              } catch {}
            },
          });
        } catch {}
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'OFOQ_CANCEL_JOB') {
        const { pendingJob } = await chrome.storage.local.get('pendingJob');
        const appTabId = pendingJob?.appTabId || null;
        await chrome.storage.local.set({ pendingJob: null });
        await notifyAppTab(appTabId, {
          type: 'OFOQ_EXT_JOB_DONE',
          result: { ok: false, cancelled: true, message: 'تم إلغاء التنفيذ التلقائي.' },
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
