import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
  ? '/tmp/ofoq-qoyod-data'
  : path.join(ROOT_DIR, 'data');

const ENV_PATH = path.join(ROOT_DIR, '.env');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const CONNECTION_PATH = path.join(DATA_DIR, 'qoyod-connection.json');
const USERS_PATH = path.join(DATA_DIR, 'users.json');
const REVOKED_PATH = path.join(DATA_DIR, 'revoked-phones.json');
const ASSET_PROFILES_PATH = path.join(DATA_DIR, 'asset-profiles.json');
const DEPRECIATION_RUNS_PATH = path.join(DATA_DIR, 'depreciation-runs.json');

let lastEnvMtimeMs = -1;

function kvPrefix() {
  return String(process.env.KV_PREFIX || 'ofoq').trim() || 'ofoq';
}

function getKvConfig() {
  const url = String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const token = String(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}

export function isCloudKvConfigured() {
  return Boolean(getKvConfig());
}

async function kvGetJson(key) {
  const kv = getKvConfig();
  if (!kv) return null;
  try {
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!data || data.result === null || data.result === undefined) return null;
    return typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
  } catch {
    return null;
  }
}

async function kvSetJson(key, value) {
  const kv = getKvConfig();
  if (!kv) return false;
  try {
    const resp = await fetch(`${kv.url}/set/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(value),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export const DEFAULT_SETTINGS = {
  companyName: 'شركة أفق البناء والأعمار',
  companyNameEn: 'Ofoq Al-Binaa & Al-Emar Co.',
  currency: 'ر.س',
  defaultAnnualRate: 25,
  defaultPeriodType: 'monthly',
  qoyodDepreciationUrl: 'https://app.qoyod.com/tenant/depreciations/new',
};

export const DEMO_ACCOUNTS = [
  {
    id: 1,
    code: '120101',
    name_ar: 'سيارات',
    name_en: 'Fleet',
    type: 'Asset',
    group_type: 'Property, plant, and equipment',
    parent_type: 'Asset',
    type_of_account: 'Debit',
    balance: 600869.46,
    status: 'Active',
  },
  {
    id: 160,
    code: '12010901',
    name_ar: 'داش كام - كاميرات للسيارات',
    name_en: 'Dash Cam - Car Cameras',
    type: 'Asset',
    group_type: 'Property, plant, and equipment',
    parent_type: 'Asset',
    type_of_account: 'Debit',
    balance: 3840.0,
    status: 'Active',
  },
  {
    id: 3,
    code: '120103',
    name_ar: 'المعدات',
    name_en: 'Equipment',
    type: 'Asset',
    group_type: 'Property, plant, and equipment',
    parent_type: 'Asset',
    type_of_account: 'Debit',
    balance: 0,
    status: 'Active',
  },
  {
    id: 34,
    code: '210901',
    name_ar: 'مجمع استهلاك السيارات',
    name_en: 'Cars accumulated depreciation',
    type: 'Liability',
    group_type: 'Accumulated Depreciation',
    parent_type: 'Liability',
    type_of_account: 'Credit',
    balance: 37862.86,
    status: 'Active',
  },
  {
    id: 35,
    code: '210902',
    name_ar: 'مجمع استهلاك المعدات',
    name_en: 'Equipment accumulated depreciation',
    type: 'Liability',
    group_type: 'Accumulated Depreciation',
    parent_type: 'Liability',
    type_of_account: 'Credit',
    balance: 0,
    status: 'Active',
  },
  {
    id: 76,
    code: '521501',
    name_ar: 'مصروف إهلاك السيارات',
    name_en: 'Cars depreciation expense',
    type: 'Expense',
    group_type: 'Depreciation',
    parent_type: 'Expense',
    type_of_account: 'Debit',
    balance: 37862.86,
    status: 'Active',
  },
  {
    id: 77,
    code: '521502',
    name_ar: 'مصروف إهلاك المعدات',
    name_en: 'Equipment depreciation expense',
    type: 'Expense',
    group_type: 'Depreciation',
    parent_type: 'Expense',
    type_of_account: 'Debit',
    balance: 0,
    status: 'Active',
  },
];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadEnvFile(forceReload = false) {
  if (fs.existsSync(ENV_PATH)) {
    const stat = fs.statSync(ENV_PATH);
    if (forceReload || stat.mtimeMs !== lastEnvMtimeMs) {
      lastEnvMtimeMs = stat.mtimeMs;
      const content = fs.readFileSync(ENV_PATH, 'utf8').replace(/^\uFEFF/, '');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIndex = line.indexOf('=');
        if (eqIndex === -1) continue;
        const key = line.slice(0, eqIndex).trim();
        let value = line.slice(eqIndex + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        const isHotReloadKey = key === 'QOYOD_API_KEY' || key === 'QOYOD_API_BASE';
        if (key && (isHotReloadKey || forceReload || !(key in process.env) || !String(process.env[key] || '').trim())) {
          process.env[key] = value;
        }
      }
      if (String(process.env.QOYOD_API_KEY || '').trim()) {
        saveConnectionBackup(
          process.env.QOYOD_API_KEY,
          process.env.QOYOD_API_BASE || 'https://api.qoyod.com/2.0'
        );
      }
    }
  }

  if (!String(process.env.QOYOD_API_KEY || '').trim() && fs.existsSync(CONNECTION_PATH)) {
    try {
      const saved = JSON.parse(fs.readFileSync(CONNECTION_PATH, 'utf8'));
      if (saved?.apiKey && String(saved.apiKey).trim()) {
        process.env.QOYOD_API_KEY = String(saved.apiKey).trim();
      }
      if (saved?.apiBase && String(saved.apiBase).trim()) {
        process.env.QOYOD_API_BASE = String(saved.apiBase).trim().replace(/\/+$/, '');
      }
    } catch {}
  }
}

export function saveConnectionBackup(apiKey, apiBase) {
  ensureDataDir();
  const payload = {
    apiKey: String(apiKey || '').trim(),
    apiBase: String(apiBase || 'https://api.qoyod.com/2.0').trim().replace(/\/+$/, ''),
    updatedAt: new Date().toISOString(),
  };
  try {
    fs.writeFileSync(CONNECTION_PATH, JSON.stringify(payload, null, 2), 'utf8');
  } catch {}
}

export function saveEnvKey(key, value) {
  let lines = [];
  if (fs.existsSync(ENV_PATH)) {
    lines = fs.readFileSync(ENV_PATH, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  } else if (fs.existsSync(path.join(ROOT_DIR, '.env.example'))) {
    lines = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  }

  let updated = false;
  const sanitized = String(value ?? '').replace(/[\r\n]/g, '').trim();
  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#') && trimmed.startsWith(`${key}=`)) {
      updated = true;
      return `${key}=${sanitized}`;
    }
    return line;
  });

  if (!updated) {
    nextLines.push(`${key}=${sanitized}`);
  }

  try {
    fs.writeFileSync(ENV_PATH, nextLines.join('\n').replace(/\n*$/, '\n'), 'utf8');
    lastEnvMtimeMs = fs.statSync(ENV_PATH).mtimeMs;
  } catch {
    // Read-only filesystem on serverless
  }
  process.env[key] = sanitized;

  if (key === 'QOYOD_API_KEY' || key === 'QOYOD_API_BASE') {
    saveConnectionBackup(
      process.env.QOYOD_API_KEY || '',
      process.env.QOYOD_API_BASE || 'https://api.qoyod.com/2.0'
    );
  }
}

export function getSettings() {
  ensureDataDir();
  if (!fs.existsSync(CONFIG_PATH)) {
    try {
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_SETTINGS, null, 2), 'utf8');
    } catch {}
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  ensureDataDir();
  const current = getSettings();
  const next = {
    ...current,
    companyName:
      typeof partial.companyName === 'string' && partial.companyName.trim()
        ? partial.companyName.trim()
        : current.companyName,
    companyNameEn:
      typeof partial.companyNameEn === 'string' && partial.companyNameEn.trim()
        ? partial.companyNameEn.trim()
        : current.companyNameEn,
    currency:
      typeof partial.currency === 'string' && partial.currency.trim()
        ? partial.currency.trim()
        : current.currency,
    defaultAnnualRate:
      partial.defaultAnnualRate !== undefined && !Number.isNaN(Number(partial.defaultAnnualRate))
        ? Math.max(0, Math.min(100, Number(partial.defaultAnnualRate)))
        : current.defaultAnnualRate,
    defaultPeriodType:
      ['monthly', 'quarterly', 'semiannual', 'annual', 'days'].includes(partial.defaultPeriodType)
        ? partial.defaultPeriodType
        : current.defaultPeriodType,
    qoyodDepreciationUrl:
      typeof partial.qoyodDepreciationUrl === 'string' && partial.qoyodDepreciationUrl.trim()
        ? partial.qoyodDepreciationUrl.trim()
        : current.qoyodDepreciationUrl || 'https://www.qoyod.com/tenant/depreciations/new',
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export async function getSettingsAsync() {
  const remote = await kvGetJson(`${kvPrefix()}:settings`);
  if (remote && typeof remote === 'object' && !Array.isArray(remote)) {
    const merged = { ...DEFAULT_SETTINGS, ...remote };
    try {
      ensureDataDir();
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
    } catch {}
    return merged;
  }
  return getSettings();
}

export async function saveSettingsAsync(partial) {
  const next = saveSettings(partial);
  await kvSetJson(`${kvPrefix()}:settings`, next);
  return next;
}

export function maskApiKey(key) {
  if (!key) return '';
  const trimmed = String(key).trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••••••${trimmed.slice(-4)}`;
}

// --- Users & Revoked Phones ---
export function getUsersStore() {
  ensureDataDir();
  if (!fs.existsSync(USERS_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveUsersStore(users) {
  ensureDataDir();
  const safe = Array.isArray(users) ? users : [];
  fs.writeFileSync(USERS_PATH, JSON.stringify(safe, null, 2), 'utf8');
  return safe;
}

export async function getUsersAsync() {
  const remote = await kvGetJson(`${kvPrefix()}:users`);
  if (Array.isArray(remote)) {
    saveUsersStore(remote);
    return remote;
  }
  return getUsersStore();
}

export async function saveUsersAsync(list) {
  const safe = saveUsersStore(list);
  await kvSetJson(`${kvPrefix()}:users`, safe);
  return safe;
}

export function getRevokedPhonesStore() {
  ensureDataDir();
  if (!fs.existsSync(REVOKED_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(REVOKED_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveRevokedPhonesStore(phones) {
  ensureDataDir();
  const safe = Array.from(
    new Set((Array.isArray(phones) ? phones : []).map((p) => String(p || '').replace(/\D/g, '')).filter(Boolean))
  );
  fs.writeFileSync(REVOKED_PATH, JSON.stringify(safe, null, 2), 'utf8');
  return safe;
}

export async function getRevokedPhonesAsync() {
  const remote = await kvGetJson(`${kvPrefix()}:revoked`);
  if (Array.isArray(remote)) {
    saveRevokedPhonesStore(remote);
    return remote;
  }
  return getRevokedPhonesStore();
}

export async function saveRevokedPhonesAsync(phones) {
  const safe = saveRevokedPhonesStore(phones);
  await kvSetJson(`${kvPrefix()}:revoked`, safe);
  return safe;
}

// --- Asset Depreciation Profiles ---
export function getAssetProfilesStore() {
  ensureDataDir();
  if (!fs.existsSync(ASSET_PROFILES_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(ASSET_PROFILES_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveAssetProfilesStore(map) {
  ensureDataDir();
  const safe = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  fs.writeFileSync(ASSET_PROFILES_PATH, JSON.stringify(safe, null, 2), 'utf8');
  return safe;
}

export async function getAssetProfilesAsync() {
  const remote = await kvGetJson(`${kvPrefix()}:asset-profiles`);
  if (remote && typeof remote === 'object' && !Array.isArray(remote)) {
    saveAssetProfilesStore(remote);
    return remote;
  }
  return getAssetProfilesStore();
}

export async function saveAssetProfilesAsync(map) {
  const safe = saveAssetProfilesStore(map);
  await kvSetJson(`${kvPrefix()}:asset-profiles`, safe);
  return safe;
}

// --- Depreciation Runs History ---
export function getDepreciationRunsStore() {
  ensureDataDir();
  if (!fs.existsSync(DEPRECIATION_RUNS_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(DEPRECIATION_RUNS_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveDepreciationRunsStore(list) {
  ensureDataDir();
  const safe = Array.isArray(list) ? list : [];
  fs.writeFileSync(DEPRECIATION_RUNS_PATH, JSON.stringify(safe, null, 2), 'utf8');
  return safe;
}

export async function getDepreciationRunsAsync() {
  const remote = await kvGetJson(`${kvPrefix()}:depreciation-runs`);
  if (Array.isArray(remote)) {
    saveDepreciationRunsStore(remote);
    return remote;
  }
  return getDepreciationRunsStore();
}

export async function saveDepreciationRunsAsync(list) {
  const safe = saveDepreciationRunsStore(list);
  await kvSetJson(`${kvPrefix()}:depreciation-runs`, safe);
  return safe;
}

export async function addDepreciationRunAsync(record) {
  const list = await getDepreciationRunsAsync();
  const item = {
    id: record.id || `dep-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    createdAt: new Date().toISOString(),
    ...record,
  };
  list.unshift(item);
  await saveDepreciationRunsAsync(list.slice(0, 300));
  return item;
}
