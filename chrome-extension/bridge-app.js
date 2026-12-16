// Bridge injected into Ofoq Fixed Assets Web App (https://ofoq-qoyod-assets.vercel.app & localhost:3001)
// Allows the web app to detect the installed extension and trigger native Qoyod DE autofill/save

(async function initOfoqBridge() {
  async function announceReady() {
    try {
      const cfg = await chrome.runtime.sendMessage({ type: 'OFOQ_GET_CONFIG' });
      window.postMessage(
        {
          type: 'OFOQ_EXT_READY',
          version: cfg?.version || '1.0.0',
          qoyodDeUrl: cfg?.qoyodDeUrl || 'https://app.qoyod.com/tenant/depreciations/new',
        },
        window.location.origin
      );
    } catch {}
  }

  // Announce immediately and respond to pings from the web app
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
