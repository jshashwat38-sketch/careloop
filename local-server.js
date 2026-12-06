'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const HOST = '127.0.0.1';
const PORT = 3000;
const MAX_BODY_BYTES = 4.5 * 1024 * 1024;
const ROOT_DIR = __dirname;

const shellEnvKeys = new Set(Object.keys(process.env));
let fileEnvKeys = new Set();

function loadDotEnv(filePath, overrideFileKeys) {
  try {
    if (!fs.existsSync(filePath)) return;
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!shellEnvKeys.has(key) && (overrideFileKeys || !process.env[key])) {
        process.env[key] = val;
        fileEnvKeys.add(key);
      }
    }
  } catch (e) {}
}

function reloadEnvFiles() {
  for (const k of fileEnvKeys) {
    if (!shellEnvKeys.has(k)) delete process.env[k];
  }
  fileEnvKeys = new Set();
  loadDotEnv(path.join(ROOT_DIR, '.env'), true);
  loadDotEnv(path.join(ROOT_DIR, '.env.local'), true);
}

reloadEnvFiles();

if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'your_key_here') {
  console.warn('[CareLoop] GEMINI_API_KEY is not set in .env. AI endpoints (/api/scan-prescription, /api/find-1mg) will return 500 { ok:false, error:"AI key not configured on server" }.');
}

const { getHealth } = require('./api/_gemini');
const scanPrescriptionHandler = require('./api/scan-prescription');
const find1mgHandler = require('./api/find-1mg');
const deleteAccountHandler = require('./api/delete-account');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        const err = new Error('Request too large (max 4.5 MB). Please use a smaller image.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', () => {
      if (!aborted) reject(Object.assign(new Error('Request read error'), { statusCode: 400 }));
    });
  });
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try { relPath = decodeURIComponent(relPath); } catch (e) { res.writeHead(400); return res.end('Bad Request'); }
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  if (path.basename(safePath).startsWith('.env') || safePath.startsWith('api' + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  const fullPath = path.join(ROOT_DIR, safePath);
  if (!fullPath.startsWith(ROOT_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(fullPath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = parsedUrl.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      reloadEnvFiles();
      return sendJson(res, 200, getHealth());
    }
    if (req.method === 'POST' && (pathname === '/api/scan-prescription' || pathname === '/api/find-1mg' || pathname === '/api/delete-account')) {
      reloadEnvFiles();
      let body;
      try { body = await readJsonBody(req); } catch (err) { return sendJson(res, err.statusCode || 400, { ok: false, error: err.message }); }
      const resShim = {
        status(code) {
          return {
            json(payload) {
              sendJson(res, code, payload);
            }
          };
        }
      };
      const handlerMap = {
        '/api/delete-account': deleteAccountHandler,
        '/api/scan-prescription': scanPrescriptionHandler,
        '/api/find-1mg': find1mgHandler
      };
      return await handlerMap[pathname]({ method: req.method, headers: req.headers, body }, resShim);
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: 'Server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CareLoop running at http://localhost:${PORT}`);
});
