// Role-Based Access Control & Signed Phone Activation Codes
// Ofoq Al-Binaa & Al-Emar Co. — Fixed Assets & Depreciation App

export const SUPER_ADMIN = {
  name: 'احمد فؤاد',
  phone: '01128668075',
  defaultCode: '15091989',
  fallbackCodes: ['15091989', '202607'],
};

export const PERM_BITS = {
  assets: 1 << 0,     // 1  - عرض كشف الأصول القابلة للإهلاك والتقارير
  runBatch: 1 << 1,   // 2  - صلاحية ترحيل الإهلاك دفعة واحدة
  editRates: 1 << 2,  // 4  - تعديل نسب الإهلاك وربط الحسابات
  settings: 1 << 3,   // 8  - الإعدادات وربط قيود (API)
  admin: 1 << 4,      // 16 - صلاحية الأدمن وإدارة المستخدمين
  runSingle: 1 << 5,  // 32 - صلاحية ترحيل الإهلاك سيارة سيارة (أصل بأصل)
};

export const ALL_PERMS_MASK =
  PERM_BITS.assets |
  PERM_BITS.runBatch |
  PERM_BITS.runSingle |
  PERM_BITS.editRates |
  PERM_BITS.settings |
  PERM_BITS.admin;

export const PERM_LABELS = [
  { key: 'assets', bit: PERM_BITS.assets, label: 'عرض كشف الأصول القابلة للإهلاك والتقارير' },
  { key: 'runBatch', bit: PERM_BITS.runBatch, label: 'صلاحية ترحيل الإهلاك دفعة واحدة' },
  { key: 'runSingle', bit: PERM_BITS.runSingle, label: 'صلاحية ترحيل الإهلاك سيارة سيارة (أصل بأصل)' },
  { key: 'editRates', bit: PERM_BITS.editRates, label: 'تعديل نسب الإهلاك وربط الحسابات' },
  { key: 'settings', bit: PERM_BITS.settings, label: 'شاشة الإعدادات وربط قيود (API)' },
  { key: 'admin', bit: PERM_BITS.admin, label: 'صلاحية الأدمن (إدارة المستخدمين)' },
];

const STORAGE_SESSION = 'ofoq_auth_session_v1';
const STORAGE_USERS = 'ofoq_auth_users_v1';
const STORAGE_REVOKED = 'ofoq_auth_revoked_v1';
const STORAGE_ADMIN_CODE = 'ofoq_auth_admin_code_v1';
const SIGNING_PEPPER = 'OFOQ-ASSETS-APP-RBAC-2026-AF-01128668075-KEY';

function sha256Hex(asciiInput) {
  const bytes = new TextEncoder().encode(asciiInput);
  const words = [];
  for (let i = 0; i < bytes.length; i += 1) {
    words[i >> 2] = (words[i >> 2] || 0) | (bytes[i] << (24 - (i % 4) * 8));
  }
  const bitLen = bytes.length * 8;
  words[bytes.length >> 2] = (words[bytes.length >> 2] || 0) | (0x80 << (24 - (bytes.length % 4) * 8));
  const paddedLen = (((bytes.length + 8) >> 6) + 1) * 16;
  while (words.length < paddedLen) words.push(0);
  words[paddedLen - 2] = Math.floor(bitLen / 0x100000000);
  words[paddedLen - 1] = bitLen >>> 0;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  let H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));

  for (let i = 0; i < words.length; i += 16) {
    const W = words.slice(i, i + 16);
    for (let t = 16; t < 64; t += 1) {
      const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
      const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t += 1) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H = [
      (H[0] + a) >>> 0, (H[1] + b) >>> 0, (H[2] + c) >>> 0, (H[3] + d) >>> 0,
      (H[4] + e) >>> 0, (H[5] + f) >>> 0, (H[6] + g) >>> 0, (H[7] + h) >>> 0,
    ];
  }
  return H.map((v) => v.toString(16).padStart(8, '0')).join('').toUpperCase();
}

export function normalizeUserName(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

export function normalizePhone(raw) {
  let digits = String(raw ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\D/g, '');
  if (digits.startsWith('0020') && digits.length >= 14) {
    digits = '0' + digits.slice(4);
  } else if (digits.startsWith('20') && digits.length === 12 && digits[2] === '1') {
    digits = '0' + digits.slice(2);
  }
  if (digits.startsWith('00966') && digits.length >= 14) {
    digits = '0' + digits.slice(5);
  } else if (digits.startsWith('966') && digits.length === 12 && digits[3] === '5') {
    digits = '0' + digits.slice(3);
  }
  return digits;
}

export function toWhatsAppPhone(phone) {
  const norm = normalizePhone(phone);
  if (/^01[0125]\d{8}$/.test(norm)) return '2' + norm;
  if (/^05\d{8}$/.test(norm)) return '966' + norm.slice(1);
  return norm;
}

export function maskToPermissions(mask) {
  const m = Number(mask) || 0;
  return {
    assets: Boolean(m & PERM_BITS.assets),
    runBatch: Boolean(m & PERM_BITS.runBatch),
    runSingle: Boolean(m & PERM_BITS.runSingle),
    editRates: Boolean(m & PERM_BITS.editRates),
    settings: Boolean(m & PERM_BITS.settings),
    admin: Boolean(m & PERM_BITS.admin),
  };
}

export function permissionsToMask(perms) {
  let mask = 0;
  if (perms?.assets) mask |= PERM_BITS.assets;
  if (perms?.runBatch) mask |= PERM_BITS.runBatch;
  if (perms?.runSingle) mask |= PERM_BITS.runSingle;
  if (perms?.editRates) mask |= PERM_BITS.editRates;
  if (perms?.settings) mask |= PERM_BITS.settings;
  if (perms?.admin) mask |= PERM_BITS.admin;
  return mask;
}

export function generateActivationCode(phone, mask, name = '', customNonce = null) {
  const normPhone = normalizePhone(phone);
  const normName = normalizeUserName(name);
  const maskHex = (Number(mask) & 0x3f).toString(16).toUpperCase().padStart(2, '0');
  const nonce = (
    customNonce ||
    Math.floor(0x1000 + Math.random() * 0xefff)
      .toString(16)
      .toUpperCase()
  ).slice(0, 4);
  const sig = sha256Hex(`${SIGNING_PEPPER}|V2|${normPhone}|${normName}|${maskHex}|${nonce}`).slice(0, 8);
  return `OFQ2-${maskHex}-${nonce}-${sig}`;
}

export function verifyActivationCode(phone, codeInput, nameInput = '') {
  const normPhone = normalizePhone(phone);
  const normName = normalizeUserName(nameInput);
  if (!normName || normName.length < 2) {
    return { valid: false, error: 'يرجى إدخال اسم المستخدم الكامل المرتبط برقم التليفون.' };
  }

  const cleaned = String(codeInput ?? '')
    .trim()
    .toUpperCase()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, '');

  if (normPhone === SUPER_ADMIN.phone) {
    if (normName !== normalizeUserName(SUPER_ADMIN.name)) {
      return {
        valid: false,
        error: 'الاسم المدخل غير مطابق لرقم تليفون الأدمن المسجّل! يرجى إدخال الاسم المطابق بالضبط.',
      };
    }
    const savedAdminCode = getAdminCode();
    if (
      cleaned === savedAdminCode ||
      cleaned === SUPER_ADMIN.defaultCode ||
      (SUPER_ADMIN.fallbackCodes || []).includes(cleaned)
    ) {
      return {
        valid: true,
        isSuperAdmin: true,
        boundName: SUPER_ADMIN.name,
        mask: ALL_PERMS_MASK,
        permissions: maskToPermissions(ALL_PERMS_MASK),
      };
    }
  }

  const matchV2 = cleaned.match(/^OFQ2-([0-9A-F]{2})-([0-9A-F]{4})-([0-9A-F]{8})$/);
  if (!matchV2) {
    return { valid: false, error: 'صيغة الكود غير صحيحة. أدخل الكود المُرسل لك من الأدمن كما هو (مثال: OFQ2-07-4A9C-7F2B1E9A).' };
  }

  const [, maskHex, nonce, providedSig] = matchV2;
  const expectedSig = sha256Hex(`${SIGNING_PEPPER}|V2|${normPhone}|${normName}|${maskHex}|${nonce}`).slice(0, 8);
  if (providedSig !== expectedSig) {
    return {
      valid: false,
      error: 'الاسم أو رقم التليفون غير مطابق لكود التفعيل! تأكد من إدخال نفس البيانات المسجلة لدى الأدمن.',
    };
  }
  const mask = parseInt(maskHex, 16);
  if (mask === 0) {
    return { valid: false, error: 'هذا الكود لا يحتوي على صلاحيات مفعلة. تواصل مع الأدمن.' };
  }
  return {
    valid: true,
    isSuperAdmin: normPhone === SUPER_ADMIN.phone,
    mask,
    permissions: maskToPermissions(mask),
  };
}

export function getAdminCode() {
  try {
    const saved = localStorage.getItem(STORAGE_ADMIN_CODE);
    if (saved && saved.trim()) return saved.trim().toUpperCase();
  } catch {}
  return SUPER_ADMIN.defaultCode;
}

export function setAdminCode(newCode) {
  const cleaned = String(newCode || '')
    .trim()
    .toUpperCase()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  if (cleaned.length < 4) {
    throw new Error('كود الأدمن يجب أن لا يقل عن 4 أرقام أو أحرف.');
  }
  localStorage.setItem(STORAGE_ADMIN_CODE, cleaned);
  return cleaned;
}

export function getSession() {
  try {
    const raw = localStorage.getItem(STORAGE_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.phone || !parsed.mask) return null;
    return {
      ...parsed,
      permissions: maskToPermissions(parsed.mask),
    };
  } catch {
    return null;
  }
}

export function saveSession(session) {
  localStorage.setItem(STORAGE_SESSION, JSON.stringify(session));
}

export function clearSession() {
  localStorage.removeItem(STORAGE_SESSION);
}

export function getManagedUsers() {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_USERS) || '[]');
    if (!Array.isArray(list)) return [];
    return list.map((u) => ({
      ...u,
      active: u.active !== false,
      permissions: maskToPermissions(u.mask),
    }));
  } catch {
    return [];
  }
}

export function saveManagedUsers(list) {
  localStorage.setItem(STORAGE_USERS, JSON.stringify(list));
}

export function getRevokedPhonesLocally() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_REVOKED) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function addRevokedPhoneLocally(phone) {
  const norm = normalizePhone(phone);
  if (!norm || norm === SUPER_ADMIN.phone) return;
  const set = new Set(getRevokedPhonesLocally());
  set.add(norm);
  localStorage.setItem(STORAGE_REVOKED, JSON.stringify(Array.from(set)));
}

export function removeRevokedPhoneLocally(phone) {
  const norm = normalizePhone(phone);
  if (!norm) return;
  const next = getRevokedPhonesLocally().filter((p) => normalizePhone(p) !== norm);
  localStorage.setItem(STORAGE_REVOKED, JSON.stringify(next));
}

export function isUserDisabledLocally(phone) {
  const norm = normalizePhone(phone);
  if (norm === SUPER_ADMIN.phone) return false;
  if (getRevokedPhonesLocally().some((p) => normalizePhone(p) === norm)) return true;
  const found = getManagedUsers().find((u) => normalizePhone(u.phone) === norm);
  return Boolean(found && found.active === false);
}

export function upsertManagedUser({ name, phone, permissions, originalPhone = null, active = true }) {
  const normPhone = normalizePhone(phone);
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('يرجى إدخال اسم المستخدم.');
  if (normPhone.length < 9) throw new Error('يرجى إدخال رقم تليفون صحيح.');
  if (normPhone === SUPER_ADMIN.phone) {
    throw new Error('رقم الأدمن الرئيسي محمي ومُفعّل دائماً بجميع الصلاحيات.');
  }

  const mask = permissionsToMask(permissions);
  if (mask === 0) throw new Error('يرجى تفعيل صلاحية واحدة على الأقل للمستخدم.');

  const code = generateActivationCode(normPhone, mask, cleanName);
  const list = getManagedUsers();
  const lookupPhone = originalPhone ? normalizePhone(originalPhone) : normPhone;
  const idx = list.findIndex((u) => normalizePhone(u.phone) === lookupPhone);
  const existing = idx !== -1 ? list[idx] : null;

  if (originalPhone && normPhone !== lookupPhone) {
    const dupIdx = list.findIndex((u) => normalizePhone(u.phone) === normPhone);
    if (dupIdx !== -1) {
      throw new Error('رقم التليفون هذا مسجّل بالفعل لمستخدم آخر.');
    }
  }

  const record = {
    id: existing ? existing.id : `u-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    name: cleanName,
    phone: normPhone,
    mask,
    permissions: maskToPermissions(mask),
    code,
    active: existing ? existing.active !== false : active !== false,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  if (idx !== -1) {
    list[idx] = record;
  } else {
    list.unshift(record);
  }
  saveManagedUsers(list);
  if (record.active !== false) {
    removeRevokedPhoneLocally(normPhone);
  }
  return { record, isUpdate: idx !== -1, list };
}

export function toggleManagedUserActive(phone) {
  const norm = normalizePhone(phone);
  if (norm === SUPER_ADMIN.phone) {
    throw new Error('لا يمكن إيقاف حساب الأدمن الرئيسي.');
  }
  const list = getManagedUsers();
  const idx = list.findIndex((u) => normalizePhone(u.phone) === norm);
  if (idx === -1) throw new Error('المستخدم غير موجود.');
  list[idx] = {
    ...list[idx],
    active: list[idx].active === false ? true : false,
    updatedAt: new Date().toISOString(),
  };
  saveManagedUsers(list);
  if (list[idx].active) {
    removeRevokedPhoneLocally(norm);
  } else {
    addRevokedPhoneLocally(norm);
  }
  return { user: list[idx], list };
}

export function deleteManagedUser(phone) {
  const norm = normalizePhone(phone);
  const list = getManagedUsers().filter((u) => normalizePhone(u.phone) !== norm);
  saveManagedUsers(list);
  addRevokedPhoneLocally(norm);
  return list;
}

export function buildUserCodeWhatsAppUrl(user, companyName = 'شركة أفق البناء والأعمار') {
  const waPhone = toWhatsAppPhone(user.phone);
  const enabledNames = PERM_LABELS.filter((p) => user.mask & p.bit).map((p) => `• ${p.label}`);
  const origin =
    typeof window !== 'undefined' &&
    window.location?.origin?.startsWith('https://') &&
    !window.location.origin.includes('localhost')
      ? window.location.origin.replace(/\/+$/, '')
      : 'https://ofoq-qoyod-assets.vercel.app';
  const msg = [
    `*تفعيل تطبيق الأصول والإهلاك — ${companyName}*`,
    `مرحباً *${user.name}*،`,
    `تم تفعيل حسابك على التطبيق بالبيانات التالية:`,
    `• الاسم: ${user.name}`,
    `• رقم التليفون: ${user.phone}`,
    `• *كود التفعيل الخاص بك:*`,
    `*${user.code}*`,
    '',
    '*الصلاحيات المتاحة لك:*',
    ...enabledNames,
    '',
    '📲 *رابط تثبيت التطبيق (أندرويد / آيفون / كمبيوتر):*',
    `${origin}/install.html`,
    '',
    '📱 *تحميل ملف الأندرويد مباشرة (APK):*',
    `${origin}/download/ofoq-assets-qoyod.apk`,
    '',
    'افتح التطبيق وأدخل اسمك ورقم تليفونك وكود التفعيل للدخول مباشرة.',
  ].join('\n');

  return `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`;
}

export function buildRequestCodeWhatsAppUrl(name, phone) {
  const adminWa = toWhatsAppPhone(SUPER_ADMIN.phone);
  const msg = [
    `مرحباً أ/ ${SUPER_ADMIN.name}،`,
    'أرجو إرسال كود تفعيل لتطبيق *الأصول الثابتة والإهلاك — شركة أفق البناء والأعمار* بالبيانات التالية:',
    `• الاسم: ${String(name || '').trim() || '—'}`,
    `• رقم التليفون: ${normalizePhone(phone) || String(phone || '').trim() || '—'}`,
  ].join('\n');
  return `https://wa.me/${adminWa}?text=${encodeURIComponent(msg)}`;
}
