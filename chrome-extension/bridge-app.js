// Bridge injected into Ofoq Fixed Assets Web App (https://ofoq-qoyod-assets.vercel.app & localhost:3001)
// Connects the web app to the local Chrome Extension (v1.7.0)

(async function initOfoqBridge() {
  async function announceReady() {
    try {
      const cfg = await chrome.runtime.sendMessage({ type: 'OFOQ_GET_CONFIG' });
      window.postMessage(
        {
          type: 'OFOQ_EXT_READY',
          version: cfg?.version || '1.7.0',
          qoyodDeUrl: cfg?.qoyodDeUrl || 'https://app.qoyod.com/tenant/depreciations/new',
          hasSavedAuth: Boolean(cfg?.hasSavedAuth),
          savedEmail: cfg?.savedEmail || '',
        },
        window.location.origin
      );
    } catch {}
  }

  announceReady();
  setTimeout(announceReady, 800);

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'OFOQ_APP_PING') {
      await announceReady();
      return;
    }

    if (data.type === 'OFOQ_APP_SAVE_QOYOD_AUTH') {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'OFOQ_SAVE_QOYOD_AUTH',
          email: data.email || '',
          password: data.password || '',
        });
        window.postMessage({ type: 'OFOQ_EXT_AUTH_SAVED', ...res }, window.location.origin);
        await announceReady();
      } catch (err) {
        window.postMessage(
          { type: 'OFOQ_EXT_AUTH_SAVED', ok: false, error: err?.message || 'تعذر حفظ البيانات في الإضافة.' },
          window.location.origin
        );
      }
      return;
    }

    if (data.type === 'OFOQ_APP_START_DE_JOB' && data.job) {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'OFOQ_START_JOB', job: data.job });
        window.postMessage({ type: 'OFOQ_EXT_JOB_STARTED', ...res }, window.location.origin);
      } catch (err) {
        window.postMessage(
          { type: 'OFOQ_EXT_JOB_STARTED', ok: false, error: err?.message || 'تعذر التواصل مع الإضافة.' },
          window.location.origin
        );
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'OFOQ_EXT_JOB_PROGRESS' || msg?.type === 'OFOQ_EXT_JOB_DONE') {
      window.postMessage(msg, window.location.origin);
    }
  });
})();
