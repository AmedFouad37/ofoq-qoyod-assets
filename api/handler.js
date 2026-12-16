import { handleApi } from '../lib/apiHandler.js';

export default async function handler(req, res) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const rawUrl = req.url || '/api/health';
  const url = new URL(rawUrl, `${proto}://${host}`);
  const pathParam = url.searchParams.get('__path');
  if (pathParam !== null) {
    url.pathname = `/api/${pathParam}`;
    url.searchParams.delete('__path');
  }
  try {
    await handleApi(req, res, url);
  } catch (err) {
    console.error('Vercel API error:', err);
    if (!res.headersSent) {
      res.statusCode = err.status || 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: err.message || 'حدث خطأ غير متوقع في الخادم.' }));
    }
  }
}
