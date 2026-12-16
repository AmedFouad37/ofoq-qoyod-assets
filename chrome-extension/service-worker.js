// Ofoq Al-Binaa — Manifest V3 Background Service Worker
// Stateless: all job & URL state persists in chrome.storage.local

const DEFAULT_DE_URL = 'https://www.qoyod.com/tenant/depreciations/new';

async function getSavedDeUrl() {
  const { qoyodDeUrl } = await chrome.storage.local.get('qoyodDeUrl');
  return qoyodDeUrl || DEFAULT_DE_URL;
}

async function notifyAppTab(appTabId, message) {
  if (!appTabId) return;
  try {
    await chrome.tabs.sendMessage(appTabId, message);
  } catch {
    // App tab may have been closed or reloaded
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'OFOQ_GET_CONFIG') {
        const qoyodDeUrl = await getSavedDeUrl();
        const { pendingJob = null, lastResult = null } = await chrome.storage.local.get(['pendingJob', 'lastResult']);
        sendResponse({ ok: true, version: '1.0.0', qoyodDeUrl, pendingJob, lastResult });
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
        const targetUrl = (job.qoyodUrl && job.qoyodUrl.startsWith('https://')) ? job.qoyodUrl : await getSavedDeUrl();
        await chrome.storage.local.set({ pendingJob: job, lastResult: null });

        // Reuse an existing Qoyod tab if open, otherwise create a new tab
        const qoyodTabs = await chrome.tabs.query({ url: ['https://www.qoyod.com/*', 'https://*.qoyod.com/*'] });
        let targetTab;
        if (qoyodTabs.length) {
          targetTab = await chrome.tabs.update(qoyodTabs[0].id, { url: targetUrl, active: true });
        } else {
          targetTab = await chrome.tabs.create({ url: targetUrl, active: true });
        }
        job.qoyodTabId = targetTab.id;
        await chrome.storage.local.set({ pendingJob: job });
        sendResponse({ ok: true, jobId: job.id, qoyodTabId: targetTab.id, targetUrl });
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
              await chrome.tabs.update(appTabId, { active: true });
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
