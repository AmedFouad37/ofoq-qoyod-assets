const urlInput = document.getElementById('de-url');
const emailInput = document.getElementById('q-email');
const passInput = document.getElementById('q-pass');
const statusEl = document.getElementById('status');

function showStatus(msg) {
  statusEl.textContent = msg;
  statusEl.style.display = 'block';
}

(async function init() {
  const cfg = await chrome.runtime.sendMessage({ type: 'OFOQ_GET_CONFIG' });
  urlInput.value = cfg?.qoyodDeUrl || 'https://app.qoyod.com/tenant/depreciations/new';
  if (cfg?.savedEmail) {
    emailInput.value = cfg.savedEmail;
    passInput.placeholder = '•••••••• (محفوظة محلياً ✓)';
  }
})();

document.getElementById('btn-save-auth').addEventListener('click', async () => {
  const email = emailInput.value.trim();
  const password = passInput.value;
  if (!email || !password) {
    showStatus('أدخل البريد الإلكتروني وكلمة المرور في قيود للحفظ المحلي.');
    return;
  }
  await chrome.runtime.sendMessage({ type: 'OFOQ_SAVE_QOYOD_AUTH', email, password });
  passInput.value = '';
  passInput.placeholder = '•••••••• (محفوظة محلياً ✓)';
  showStatus('تم حفظ الدخول التلقائي لقيود محلياً بنجاح ✓');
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
