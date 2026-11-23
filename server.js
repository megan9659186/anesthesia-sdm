// 麻醉科 SDM 平台 — 零相依套件伺服器（Node.js >= 22.5，內建 node:sqlite）
// 啟動：ADMIN_ACCOUNTS="帳號1:密碼1,帳號2:密碼2" npm start
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
// 後台帳號：ADMIN_ACCOUNTS="megan:密碼1,director:密碼2"（可設多組，逗號分隔）
// 舊寫法 ADMIN_USER / ADMIN_PASSWORD 仍可使用
const ADMIN_ACCOUNTS = (process.env.ADMIN_ACCOUNTS
  || `${process.env.ADMIN_USER || 'admin'}:${process.env.ADMIN_PASSWORD || 'changeme'}`)
  .split(',').map(s => s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf(':'); return { user: s.slice(0, i), pass: s.slice(i + 1) }; })
  .filter(a => a.user && a.pass);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const MODULES_DIR = path.join(ROOT, 'modules');
const DATA_DIR = path.join(ROOT, 'data');

if (ADMIN_ACCOUNTS.some(a => a.pass === 'changeme' || a.pass.length < 8)) {
  console.warn('⚠️  有後台帳號使用預設密碼或密碼少於 8 碼，正式上線前請設定環境變數 ADMIN_ACCOUNTS');
}

// ---------- 資料庫 ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'sdm.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS responses (
    id             TEXT PRIMARY KEY,
    receipt        TEXT NOT NULL,
    module_id      TEXT NOT NULL,
    module_version TEXT,
    created_at     TEXT NOT NULL,
    started_at     TEXT,
    duration_sec   INTEGER,
    source         TEXT,
    decision       TEXT,
    answers        TEXT NOT NULL,
    user_agent     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_resp_module ON responses(module_id, created_at);
  -- 後台操作紀錄：誰在什麼時候查看、匯出、刪除資料（個資稽核用）
  CREATE TABLE IF NOT EXISTS admin_log (
    at      TEXT NOT NULL,
    user    TEXT NOT NULL,
    action  TEXT NOT NULL,
    detail  TEXT,
    ip      TEXT
  );
`);

// ---------- SDM 模組 ----------
// 每個 modules/<id>/config.json 就是一個 SDM 主題；資料夾名稱開頭為 "_" 者不載入（範本用）
function loadModules() {
  const list = {};
  for (const dir of fs.readdirSync(MODULES_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith('_')) continue;
    const file = path.join(MODULES_DIR, dir.name, 'config.json');
    try {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      cfg.id = dir.name;
      list[dir.name] = cfg;
    } catch (e) {
      console.error(`模組 ${dir.name} 設定檔錯誤：`, e.message);
    }
  }
  return list;
}
// 每次請求都重新讀取，修改 config.json 後免重啟即生效
const getModules = () => loadModules();

// ---------- 工具 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.mp4': 'video/mp4', '.pdf': 'application/pdf',
  '.ico': 'image/x-icon'
};
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  // no-cache：瀏覽器每次都向伺服器確認是否有新版，修改內容後病人端重新整理即可看到
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function serveFile(res, base, rel) {
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base + path.sep) && file !== base) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'not found' });
    send(res, 200, buf, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
  });
}
function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
// 回傳登入的帳號名稱；帳密錯誤回傳 null
function adminUser(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return null;
  const given = Buffer.from(Buffer.from(h.slice(6), 'base64').toString('utf8'));
  let found = null;
  for (const a of ADMIN_ACCOUNTS) { // 逐一比對，不提早結束，避免時間差洩漏
    const want = Buffer.from(`${a.user}:${a.pass}`);
    if (given.length === want.length && crypto.timingSafeEqual(given, want)) found = a.user;
  }
  return found;
}
const isAdmin = req => !!adminUser(req);
function logAdmin(req, action, detail = '') {
  db.prepare('INSERT INTO admin_log (at, user, action, detail, ip) VALUES (?,?,?,?,?)')
    .run(new Date().toISOString(), adminUser(req) || '?', action, String(detail).slice(0, 500),
      String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 100));
}
function requireAdmin(req, res) {
  if (isAdmin(req)) return true;
  send(res, 401, { error: 'unauthorized' }, undefined, { 'WWW-Authenticate': 'Basic realm="SDM Admin", charset="UTF-8"' });
  return false;
}
function makeReceipt() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = ''; for (const b of crypto.randomBytes(4)) s += alphabet[b % alphabet.length];
  return `${ymd}-${s}`;
}

// ---------- CSV 匯出（欄位依模組設定自動產生，換 SDM 主題不用改程式）----------
const getPath = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const labelOf = (opts, v) => (opts || []).find(o => o.value === v)?.label ?? v;
function csvColumns(cfg) {
  const cols = [];
  const allOpts = step => [...(cfg.options || []), ...(step.extraChoices || [])];
  for (const step of cfg.steps || []) {
    const A = a => a?.[step.id] || {};
    if (step.type === 'form') for (const f of step.fields) {
      cols.push({ label: f.label, get: a => { const v = A(a)[f.id]; return Array.isArray(v) ? v.map(x => labelOf(f.options, x)).join('、') : (f.options ? labelOf(f.options, v) : v); } });
    }
    if (step.type === 'checklist') {
      for (const it of step.items) cols.push({ label: `[勾選] ${it.text}`, get: a => (A(a).checked || []).includes(it.id) ? 1 : 0 });
      cols.push({ label: `[勾選] 符合項數`, get: a => (A(a).checked || []).length });
      if (step.threshold) cols.push({ label: `[勾選] 達門檻(≥${step.threshold})`, get: a => (A(a).checked || []).length >= step.threshold ? 1 : 0 });
    }
    if (step.type === 'preference') for (const it of step.items)
      cols.push({ label: `[在意] ${it.text}`, get: a => labelOf(step.scale, A(a)[it.id]) });
    if (step.type === 'quiz') {
      for (const q of step.questions) {
        cols.push({ label: `[認知] ${q.text}`, get: a => labelOf(step.choices, A(a)[q.id]) });
        cols.push({ label: `[認知正確] ${q.id}`, get: a => A(a)[q.id] == null ? '' : (A(a)[q.id] === q.answer ? 1 : 0) });
      }
      cols.push({ label: '[認知] 答對題數', get: a => step.questions.filter(q => A(a)[q.id] === q.answer).length });
    }
    if (step.type === 'decision') {
      cols.push({ label: '[決定] 最後選擇', get: a => { const v = A(a).choice; return allOpts(step).find(o => o.id === v)?.name ?? v; } });
      for (const it of (step.readiness?.items || []))
        cols.push({ label: `[準備度] ${it.text}`, get: a => labelOf(step.readiness.choices, A(a).readiness?.[it.id]) });
    }
  }
  return cols;
}
const csvEsc = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function buildCsv(cfg, rows) {
  const cols = csvColumns(cfg);
  const head = ['回條編號', '填寫時間', '模組版本', '花費秒數', '來源', ...cols.map(c => c.label)];
  const lines = [head.map(csvEsc).join(',')];
  for (const r of rows) {
    const ans = JSON.parse(r.answers);
    const t = new Date(r.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
    lines.push([r.receipt, t, r.module_version, r.duration_sec, r.source, ...cols.map(c => c.get(ans))].map(csvEsc).join(','));
  }
  return '﻿' + lines.join('\r\n'); // BOM 讓 Excel 正確顯示中文
}

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    const mods = getModules();

    // 病人端頁面
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(res, PUBLIC_DIR, 'index.html');
    if (req.method === 'GET' && /^\/sdm\/[\w-]+\/?$/.test(p)) return serveFile(res, PUBLIC_DIR, 'sdm.html');
    if (req.method === 'GET' && (p === '/admin' || p === '/admin/')) {
      if (!requireAdmin(req, res)) return;
      return serveFile(res, PUBLIC_DIR, 'admin.html');
    }
    if (req.method === 'GET' && p.startsWith('/static/')) return serveFile(res, PUBLIC_DIR, p.slice(8));
    // 模組自己的圖片/影片：/modules/<id>/assets/...
    let m = p.match(/^\/modules\/([\w-]+)\/assets\/(.+)$/);
    if (req.method === 'GET' && m && mods[m[1]]) return serveFile(res, path.join(MODULES_DIR, m[1], 'assets'), m[2]);

    // 公開 API
    if (req.method === 'GET' && p === '/api/modules') {
      return send(res, 200, Object.values(mods).filter(c => c.enabled !== false)
        .map(c => ({ id: c.id, title: c.title, subtitle: c.subtitle, icon: c.icon, estimatedMinutes: c.estimatedMinutes, draft: !!c.draft })));
    }
    m = p.match(/^\/api\/modules\/([\w-]+)$/);
    if (req.method === 'GET' && m) {
      const cfg = mods[m[1]];
      if (!cfg || (cfg.enabled === false && !isAdmin(req))) return send(res, 404, { error: '找不到此 SDM' });
      return send(res, 200, cfg);
    }
    if (req.method === 'POST' && p === '/api/responses') {
      const body = JSON.parse(await readBody(req));
      const cfg = mods[body.moduleId];
      if (!cfg || cfg.enabled === false) return send(res, 400, { error: '模組不存在' });
      if (typeof body.answers !== 'object' || body.answers === null) return send(res, 400, { error: '資料格式錯誤' });
      const decisionStep = (cfg.steps || []).find(s => s.type === 'decision');
      const decision = decisionStep ? body.answers?.[decisionStep.id]?.choice ?? null : null;
      const id = crypto.randomUUID(), receipt = makeReceipt();
      const started = body.startedAt ? new Date(body.startedAt) : null;
      const duration = started && !isNaN(started) ? Math.round((Date.now() - started) / 1000) : null;
      db.prepare(`INSERT INTO responses (id, receipt, module_id, module_version, created_at, started_at, duration_sec, source, decision, answers, user_agent)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, receipt, cfg.id, cfg.version || '', new Date().toISOString(), started && !isNaN(started) ? started.toISOString() : null,
          duration, String(body.source || '').slice(0, 50), decision, JSON.stringify(body.answers), String(req.headers['user-agent'] || '').slice(0, 300));
      return send(res, 201, { ok: true, receipt });
    }

    // 後台 API（需帳密）
    if (p.startsWith('/api/admin/')) {
      if (!requireAdmin(req, res)) return;
      if (req.method === 'GET' && p === '/api/admin/modules') {
        return send(res, 200, Object.values(mods).map(c => ({
          id: c.id, title: c.title, version: c.version, enabled: c.enabled !== false, draft: !!c.draft,
          count: db.prepare('SELECT COUNT(*) n FROM responses WHERE module_id=?').get(c.id).n
        })));
      }
      if (req.method === 'GET' && p === '/api/admin/me') return send(res, 200, { user: adminUser(req) });
      if (req.method === 'GET' && p === '/api/admin/log') {
        return send(res, 200, db.prepare('SELECT * FROM admin_log ORDER BY at DESC LIMIT 500').all());
      }
      if (req.method === 'GET' && p === '/api/admin/responses') {
        const mod = url.searchParams.get('module');
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        let sql = 'SELECT * FROM responses WHERE module_id=?'; const args = [mod];
        if (from) { sql += ' AND created_at >= ?'; args.push(new Date(from).toISOString()); }
        if (to) { sql += ' AND created_at < ?'; args.push(new Date(new Date(to).getTime() + 86400000).toISOString()); }
        sql += ' ORDER BY created_at DESC';
        const rows = db.prepare(sql).all(...args).map(r => ({ ...r, answers: JSON.parse(r.answers) }));
        logAdmin(req, '查看資料', `${mod}，${rows.length} 筆`);
        return send(res, 200, rows);
      }
      if (req.method === 'GET' && p === '/api/admin/export.csv') {
        const cfg = mods[url.searchParams.get('module')];
        if (!cfg) return send(res, 404, { error: 'not found' });
        const rows = db.prepare('SELECT * FROM responses WHERE module_id=? ORDER BY created_at').all(cfg.id);
        logAdmin(req, '匯出 CSV', `${cfg.id}，${rows.length} 筆`);
        const fname = encodeURIComponent(`SDM_${cfg.id}_${new Date().toISOString().slice(0, 10)}.csv`);
        return send(res, 200, buildCsv(cfg, rows), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename*=UTF-8''${fname}` });
      }
      m = p.match(/^\/api\/admin\/responses\/([\w-]+)$/);
      if (req.method === 'DELETE' && m) {
        const gone = db.prepare('SELECT receipt FROM responses WHERE id=?').get(m[1]);
        db.prepare('DELETE FROM responses WHERE id=?').run(m[1]);
        logAdmin(req, '刪除資料', gone?.receipt || m[1]);
        return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: '伺服器錯誤' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`SDM 平台已啟動： http://localhost:${PORT}`);
  console.log(`後台：           http://localhost:${PORT}/admin  （帳號：${ADMIN_ACCOUNTS.map(a => a.user).join('、')}）`);
  console.log(`已載入模組：     ${Object.keys(getModules()).join(', ') || '（無）'}`);
});
