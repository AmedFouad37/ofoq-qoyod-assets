import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from '../lib/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'public');
const DEST = path.join(ROOT, 'mobile-www');

loadEnvFile(true);
const skipKey = process.env.SKIP_BUNDLED_KEY === '1';
const apiKey = skipKey ? '' : String(process.env.QOYOD_API_KEY || '').trim();
const apiBase = String(process.env.QOYOD_API_BASE || 'https://api.qoyod.com/2.0').trim().replace(/\/+$/, '');

fs.rmSync(DEST, { recursive: true, force: true });
fs.cpSync(SRC, DEST, { recursive: true });

const configContent = `export const BUNDLED_MOBILE_CONFIG = ${JSON.stringify({ apiKey, apiBase }, null, 2)};\n`;
fs.writeFileSync(path.join(DEST, 'mobile-config.js'), configContent, 'utf8');

console.log('Prepared mobile-www/ (bundled API key present:', Boolean(apiKey), ')');
