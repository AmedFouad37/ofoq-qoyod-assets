// Ofoq Al-Binaa — Manifest V3 Background Service Worker v1.4.0
// Runs Qoyod DE screen silently in a background tab (active: false) so the user never leaves Ofoq App!

const DEFAULT_DE_URL = 'https://app.qoyod.com/tenant/depreciations/new';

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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'OFOQ_GET_CONFIG') {
        const qoyodDeUrl = await getSavedDeUrl();
        const { pendingJob = null, lastResult = null } = await chrome.storage.local.get(['pendingJob', 'lastResult']);
        sendResponse({ ok: true, version: '1.4.3', qoyodDeUrl, pendingJob, lastResult });
        return;
      }

      if (msg.type === 'OFOQ_SET_DE_URL' && msg.url) {
        const clean = String(msg.url).trim();
        await chrome.storage.local.set({ qoyodDeUrl: clean });
        sendResponse({ ok: true, qoyodDeUrl: clean });
        return;
      }

      if (msg.type === 'OFOQ_START_JOB') {
        const targetUrl = await getSavedDeUrl();
        const appTabId = sender.tab?.id || null;
        const appWindowId = sender.tab?.windowId || null;

        // Open a fresh SILENT background tab (active: false) so Qoyod NEVER steals focus from Ofoq App!
        const createOpts = { url: targetUrl, active: false };
        if (appWindowId) createOpts.windowId = appWindowId;
        const bgTab = await chrome.tabs.create(createOpts);

        const job = {
          ...(msg.job || {}),
          id: `job-${Date.now()}`,
          createdAt: Date.now(),
          status: 'pending',
          appTabId,
          qoyodTabId: bgTab.id,
          createdBgTab: true,
        };
        await chrome.storage.local.set({ pendingJob: job, lastResult: null });

        sendResponse({ ok: true, jobId: job.id, qoyodTabId: bgTab.id, targetUrl, silent: true });
        return;
      }

      if (msg.type === 'OFOQ_SHOW_BG_TAB') {
        const { pendingJob } = await chrome.storage.local.get('pendingJob');
        const qTabId = pendingJob?.qoyodTabId;
        if (qTabId) {
          try {
            const t = await chrome.tabs.update(qTabId, { active: true });
            if (t?.windowId) await chrome.windows.update(t.windowId, { focused: true });
          } catch {}
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'OFOQ_JOB_STATUS') {
        const { pendingJob } = await chrome.storage.local.get('pendingJob');
        const appTabId = pendingJob?.appTabId || null;
        const qTabId = pendingJob?.qoyodTabId || sender.tab?.id || null;
        const createdBgTab = Boolean(pendingJob?.createdBgTab);

        if (msg.done) {
          const result = {
            jobId: pendingJob?.id || null,
            ok: Boolean(msg.ok),
            qoyodRef: msg.qoyodRef || null,
            message: msg.message || '',
            autoSaved: Boolean(msg.autoSaved),
            needsLogin: Boolean(msg.needsLogin),
            debugOptions: msg.debugOptions || null,
            finishedAt: Date.now(),
          };
          await chrome.storage.local.set({ pendingJob: null, lastResult: result });
          await notifyAppTab(appTabId, { type: 'OFOQ_EXT_JOB_DONE', result });

          // Close our silent background Qoyod tab automatically (unless user must log in)
          if (createdBgTab && qTabId && !msg.needsLogin) {
            setTimeout(async () => {
              try {
                await chrome.tabs.remove(qTabId);
              } catch {}
            }, 700);
          } else if (msg.needsLogin && qTabId) {
            // Only bring tab forward if user needs to sign into Qoyod
            try {
              const t = await chrome.tabs.update(qTabId, { active: true });
              if (t?.windowId) await chrome.windows.update(t.windowId, { focused: true });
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

      if (msg.type === 'OFOQ_MAIN_CLICK' && sender.tab?.id && msg.fid) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: sender.tab.id },
            world: 'MAIN',
            args: [msg.fid],
            func: (fid) => {
              const el = document.querySelector(`[data-ofoq-fid="${fid}"]`);
              if (!el) return;
              try {
                el.click();
              } catch {
                try {
                  if (window.jQuery) window.jQuery(el).trigger('click');
                } catch {}
              }
            },
          });
        } catch {}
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
                el.value = val;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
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
        const qTabId = pendingJob?.qoyodTabId || null;
        await chrome.storage.local.set({ pendingJob: null });
        if (pendingJob?.createdBgTab && qTabId) {
          try { await chrome.tabs.remove(qTabId); } catch {}
        }
        await notifyAppTab(appTabId, {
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
