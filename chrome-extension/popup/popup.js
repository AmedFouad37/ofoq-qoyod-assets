const urlInput = document.getElementById('de-url');
const statusEl = document.getElementById('status');

function showStatus(msg) {
  statusEl.textContent = msg;
  statusEl.style.display = 'block';
}

(async function init() {
  const cfg = await chrome.runtime.sendMessage({ type: 'OFOQ_GET_CONFIG' });
  urlInput.value = cfg?.qoyodDeUrl || 'https://www.qoyod.com/tenant/depreciations/new';
})();

document.getElementById('btn-use-current').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !tab.url.includes('qoyod.com')) {
    showStatus('افتح شاشة «إهلاك جديد» في قيود أولاً ثم اضغط هذا الزر.');
    return;
  }
  urlInput.value = tab.url;
  await chrome.runtime.sendMessage({ type: 'OFOQ_SET_DE_URL', url: tab.url });
  showStatus('تم اعتماد رابط شاشة إهلاك قيود بنجاح ✓');
});

document.getElementById('btn-save-url').addEventListener('click', async () => {
  const val = urlInput.value.trim();
  if (!val) return;
  await chrome.runtime.sendMessage({ type: 'OFOQ_SET_DE_URL', url: val });
  showStatus('تم حفظ الرابط بنجاح ✓');
});

document.getElementById('btn-open-app').addEventListener('click', async () => {
  await chrome.tabs.create({ url: 'https://ofoq-qoyod-assets.vercel.app/' });
});
