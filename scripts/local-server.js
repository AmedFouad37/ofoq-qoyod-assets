import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { handleApi, sendJson } from '../lib/apiHandler.js';
import { getApiConfig } from '../lib/qoyodClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.apk': 'application/vnd.android.package-archive',
};

function getNetworkUrls(port) {
  const urls = [];
  for (const iface of Object.values(os.networkInterfaces())) {
    if (!iface) continue;
    for (const addr of iface) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return urls;
}

function serveStatic(req, res, pathname) {
  let targetPath = pathname === '/' ? '/index.html' : pathname;
  try {
    targetPath = decodeURIComponent(targetPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const resolved = path.resolve(PUBLIC_DIR, `.${targetPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  let fileToRead = resolved;
  if (!fs.existsSync(fileToRead) || !fs.statSync(fileToRead).isFile()) {
    fileToRead = path.join(PUBLIC_DIR, 'index.html');
  }

  try {
    const content = fs.readFileSync(fileToRead);
    const ext = path.extname(fileToRead).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl =
      ext === '.html' || ext === '.js' || ext === '.css' || path.basename(fileToRead) === 'sw.js'
        ? 'no-cache, no-store, must-revalidate'
        : 'public, max-age=3600';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (err) {
    console.error('Server error:', err);
    if (!res.headersSent) {
      sendJson(res, err.status || 500, { error: err.message || 'حدث خطأ غير متوقع في الخادم.' });
    }
  }
});

server.listen(PORT, HOST, () => {
  const { isLive } = getApiConfig();
  console.log('======================================================');
  console.log('  شركة أفق البناء والأعمار — الأصول الثابتة والإهلاك');
  console.log('======================================================');
  console.log(`  الوضع الحالي : ${isLive ? 'متصل بحساب قيود (LIVE API)' : 'الوضع التجريبي (DEMO)'}`);
  console.log(`  على هذا الجهاز: http://localhost:${PORT}`);
  const lanUrls = getNetworkUrls(PORT);
  if (lanUrls.length) {
    console.log('  للموبايل (على نفس شبكة Wi-Fi):');
    lanUrls.forEach((u) => console.log(`    -> ${u}`));
  }
  console.log('======================================================');
});
