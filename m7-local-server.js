// m7-local-server.js — M7 v18 Full Local Runtime Server (Zero External Server)
// รองรับทั้งหน้าเว็บ M7, /api/* (CRUD จริงลง m7-mock-db.json), /api/links/open, และ /api/js/* (JS Vault)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Default stays private to this device. Set M7_HOST=0.0.0.0 explicitly for trusted LAN access.
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const ROOT = __dirname;
const DB_FILE = path.join(ROOT, 'm7-mock-db.json');
const SHARE_DIR = path.join(ROOT, 'm7-shares');
const OWNER_KEY = process.env.M7_KEY || crypto.randomBytes(24).toString('hex');
if (!fs.existsSync(SHARE_DIR)) fs.mkdirSync(SHARE_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function readDb() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch (e) { return { collections: { items: [], link_opens: [] }, jsVault: {}, routes: [], logs: [] }; }
}
function writeDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  const u = new URL(rawUrl, `http://${HOST}:${PORT}`);
  const urlPath = u.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Allow': 'GET,POST,PUT,PATCH,DELETE,OPTIONS'
    });
    return res.end();
  }

  if (urlPath === '/api/health') {
    return sendJson(res, 200, { ok: true, runtime: 'node-local-v18', host: HOST, port: PORT, time: new Date().toISOString() });
  }

  if (urlPath.startsWith('/api/')) {
    // Reject cross-origin browser writes (basic CSRF / DNS-rebinding hardening).
    const origin = req.headers.origin;
    if (origin) {
      try {
        const parsedOrigin = new URL(origin);
        const hostHeader = String(req.headers.host || '').toLowerCase();
        if (parsedOrigin.host.toLowerCase() !== hostHeader || !['http:', 'https:'].includes(parsedOrigin.protocol)) {
          return sendJson(res, 403, { ok: false, error: 'Cross-origin API access denied' });
        }
      } catch (_) { return sendJson(res, 403, { ok: false, error: 'Invalid Origin' }); }
    }
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) {
        sendJson(res, 413, { ok: false, error: 'Request body too large (5 MB limit)' });
        req.destroy();
      }
    });
    req.on('end', () => {
      const db = readDb();
      db.collections = db.collections || {};
      db.jsVault = db.jsVault || {};
      let body = {};
      if (raw) { try { body = JSON.parse(raw); } catch (e) { body = { value: raw }; } }

      // M7 public-share storage: server-side persistence; only owner can create/delete.
      if (urlPath === '/api/share' && method === 'POST') {
        if (!req.headers['x-m7-key'] || req.headers['x-m7-key'] !== OWNER_KEY) return sendJson(res, 401, { ok: false, error: 'Owner key is incorrect' });
        if (!body || typeof body.payload !== 'object' || !body.payload) return sendJson(res, 400, { ok: false, error: 'Missing payload' });
        const id = crypto.randomBytes(12).toString('base64url');
        const record = { id, name: String(body.name || 'M7 project').slice(0, 120), payload: body.payload, expiryMode: String(body.expiryMode || 'perm'), expiresAt: Number(body.expiresAt || 0), createdAt: new Date().toISOString(), enabled: true };
        fs.writeFileSync(path.join(SHARE_DIR, id + '.json'), JSON.stringify(record), { flag: 'wx' });
        return sendJson(res, 201, { ok: true, id, createdAt: record.createdAt });
      }
      if (urlPath.startsWith('/api/share/') && method === 'GET') {
        const id = urlPath.slice('/api/share/'.length);
        if (!/^[A-Za-z0-9_-]{12,64}$/.test(id)) return sendJson(res, 400, { ok: false, error: 'Invalid share id' });
        const file = path.join(SHARE_DIR, id + '.json');
        if (!fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: 'Share not found' });
        let record; try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return sendJson(res, 500, { ok: false, error: 'Share data is damaged' }); }
        if (!record.enabled || (record.expiresAt && Date.now() > record.expiresAt)) return sendJson(res, 410, { ok: false, error: 'Share expired or disabled' });
        return sendJson(res, 200, { ok: true, record });
      }
      if (urlPath.startsWith('/api/share/') && method === 'DELETE') {
        if (!req.headers['x-m7-key'] || req.headers['x-m7-key'] !== OWNER_KEY) return sendJson(res, 401, { ok: false, error: 'Owner key is incorrect' });
        const id = urlPath.slice('/api/share/'.length);
        if (!/^[A-Za-z0-9_-]{12,64}$/.test(id)) return sendJson(res, 400, { ok: false, error: 'Invalid share id' });
        const file = path.join(SHARE_DIR, id + '.json');
        if (fs.existsSync(file)) fs.unlinkSync(file);
        return sendJson(res, 200, { ok: true, deleted: id });
      }

      // Link open sync API
      if (urlPath === '/api/links/open' && method === 'POST') {
        db.collections.link_opens = db.collections.link_opens || [];
        const rec = Object.assign({ id: 'open_' + Date.now(), at: new Date().toISOString() }, body);
        db.collections.link_opens.unshift(rec);
        if (db.collections.link_opens.length > 200) db.collections.link_opens.length = 200;
        writeDb(db);
        return sendJson(res, 200, { ok: true, data: rec });
      }

      // JS Vault API (/api/js/list, /api/js/toggle, /api/js/file, /api/js/save)
      if (urlPath.startsWith('/api/js/')) {
        const pid = u.searchParams.get('pid') || body.pid || 'default';
        const name = u.searchParams.get('name') || body.name || '';
        db.jsVault[pid] = db.jsVault[pid] || { jsEnabled: true, disabledFiles: {}, files: {} };
        const vault = db.jsVault[pid];

        if (urlPath === '/api/js/list') {
          return sendJson(res, 200, {
            ok: true, pid,
            jsEnabled: vault.jsEnabled !== false,
            disabledFiles: vault.disabledFiles || {},
            jsFiles: Object.keys(vault.files || {})
          });
        }
        if (urlPath === '/api/js/toggle' && method === 'POST') {
          if (name) {
            vault.disabledFiles = vault.disabledFiles || {};
            if (body.enabled) delete vault.disabledFiles[name];
            else vault.disabledFiles[name] = true;
          } else {
            vault.jsEnabled = !!body.enabled;
          }
          writeDb(db);
          return sendJson(res, 200, { ok: true, vault: { jsEnabled: vault.jsEnabled, disabledFiles: vault.disabledFiles } });
        }
        if (urlPath === '/api/js/save' && method === 'POST') {
          if (name) {
            vault.files = vault.files || {};
            vault.files[name] = String(body.code || '');
            writeDb(db);
            return sendJson(res, 200, { ok: true, saved: name });
          }
          return sendJson(res, 400, { ok: false, error: 'Missing file name' });
        }
        if (urlPath === '/api/js/file') {
          if (vault.jsEnabled === false || (vault.disabledFiles && vault.disabledFiles[name])) {
            res.writeHead(423, { 'Content-Type': 'application/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
            return res.end(`console.warn('[M7 JS Vault] ${name} ถูกปิดใช้งาน');`);
          }
          const code = vault.files && vault.files[name];
          if (code === undefined) {
            res.writeHead(404, { 'Content-Type': 'application/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
            return res.end(`/* [M7 JS Vault] ไม่พบไฟล์ ${name} */`);
          }
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
          return res.end(String(code));
        }
      }

      // Generic CRUD /api/:collection/:id?
      const parts = urlPath.replace(/^\/api\//, '').split('/').filter(Boolean);
      const colName = parts[0] || 'items';
      const recId = parts[1] || null;
      db.collections[colName] = db.collections[colName] || [];
      const col = db.collections[colName];

      if (method === 'GET') {
        if (recId) {
          const found = col.find(x => String(x.id) === String(recId));
          return sendJson(res, found ? 200 : 404, found ? { ok: true, data: found } : { ok: false, error: 'Not found' });
        }
        return sendJson(res, 200, { ok: true, collection: colName, data: col });
      }
      if (method === 'POST') {
        const rec = Object.assign({ id: 'rec_' + Date.now(), createdAt: new Date().toISOString() }, body);
        col.push(rec);
        writeDb(db);
        return sendJson(res, 201, { ok: true, data: rec });
      }
      if (method === 'PUT' || method === 'PATCH') {
        const idx = col.findIndex(x => String(x.id) === String(recId));
        if (idx < 0) return sendJson(res, 404, { ok: false, error: 'Not found' });
        col[idx] = Object.assign({}, col[idx], body, { updatedAt: new Date().toISOString() });
        writeDb(db);
        return sendJson(res, 200, { ok: true, data: col[idx] });
      }
      if (method === 'DELETE') {
        if (recId) db.collections[colName] = col.filter(x => String(x.id) !== String(recId));
        else db.collections[colName] = [];
        writeDb(db);
        return sendJson(res, 200, { ok: true, deleted: true });
      }
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    });
    return;
  }

  let rel;
  try { rel = decodeURIComponent(urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')); }
  catch (_) { res.writeHead(400); return res.end('Bad Request'); }
  const fullPath = path.resolve(ROOT, rel);
  if (fullPath.startsWith(ROOT + path.sep) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    return fs.createReadStream(fullPath).pipe(res);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
});

server.listen(PORT, HOST, () => {
  console.log(`M7 Local Server running on ${HOST}:${PORT}`);
  console.log(`M7 OWNER KEY (keep private): ${OWNER_KEY}`);
  console.log(HOST === '127.0.0.1' ? 'Private mode: this device only.' : 'LAN mode: accessible to trusted devices on your network.');
});
