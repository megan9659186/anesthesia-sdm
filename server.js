// 麻醉科 SDM 平台 — 零相依套件伺服器（Node.js >= 22.5，內建 node:sqlite）
// 啟動：ADMIN_ACCOUNTS="帳號1:密碼1,帳號2:密碼2" npm start
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { buildXlsx } = require('./xlsx.js');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
// 帳號格式："帳號1:密碼1,帳號2:密碼2"
// ADMIN_ACCOUNTS：後台（統計、報表、個資）— 例如本人與主管
// 舊寫法 ADMIN_USER / ADMIN_PASSWORD 仍可使用
const parseAccounts = str => String(str || '').split(',').map(s => s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf(':'); return { user: s.slice(0, i), pass: s.slice(i + 1) }; })
  .filter(a => a.user && a.pass);
const ADMIN_ACCOUNTS = parseAccounts(process.env.ADMIN_ACCOUNTS
  || `${process.env.ADMIN_USER || 'admin'}:${process.env.ADMIN_PASSWORD || 'changeme'}`);
// 病人端對外的正式網址（印在 QR Code 上），例如 https://sdm.example.org.tw
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').replace(/\/+$/, '');
// QR Code 放置地點：網址加 ?src=代碼，報表會統計病人從哪裡掃碼進來
const SOURCES = { opd: '門診', ward: '病房', flyer: '衛教單', counter: '檢查室櫃台', '': '不標示地點' };
const sourceLabel = v => (v in SOURCES && v ? SOURCES[v] : v) || '直接開啟';

// ---------- 院內 IP 限制（後台）----------
// INTERNAL_IPS="10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"（逗號分隔，可寫單一 IP 或 CIDR）
// 沒設定時不限制（啟動時會提醒）。放在 nginx 等反向代理後面時，設 TRUST_PROXY=1 才會用 X-Forwarded-For 判斷真實來源
const INTERNAL_IPS = String(process.env.INTERNAL_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ipv4ToInt = ip => { const p = ip.split('.').map(Number); return p.length === 4 && p.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ? ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0 : null; };
const normIp = ip => String(ip || '').trim().replace(/^::ffff:/i, '');
function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) return normIp(String(req.headers['x-forwarded-for']).split(',')[0]);
  return normIp(req.socket.remoteAddress);
}
function ipAllowed(ip) {
  if (!INTERNAL_IPS.length) return true;
  const n = ipv4ToInt(ip);
  return INTERNAL_IPS.some(rule => {
    const [base, bits] = rule.split('/');
    if (bits === undefined) return normIp(base) === ip;
    const b = ipv4ToInt(base), k = Number(bits);
    if (n === null || b === null || !(k >= 0 && k <= 32)) return false;
    const mask = k === 0 ? 0 : (~0 << (32 - k)) >>> 0;
    return ((n & mask) >>> 0) === ((b & mask) >>> 0);
  });
}
const isInternalPath = p => /^\/admin(\/|$)/.test(p) || /^\/api\/admin\//.test(p);
if (!INTERNAL_IPS.length) console.warn('⚠️  未設定 INTERNAL_IPS：後台目前不限院內連線，正式上線前請設定');

// ---------- 姓名遮罩（後台、匯出用）----------
// config 欄位加 "mask": "name"：陳曉明 → 陳Ｏ明、王明 → 王Ｏ、歐陽小芬 → 歐ＯＯ芬
function maskName(v) {
  const c = [...String(v ?? '').trim()];
  if (c.length <= 1) return c.join('');
  if (c.length === 2) return c[0] + 'Ｏ';
  return c[0] + 'Ｏ'.repeat(c.length - 2) + c[c.length - 1];
}
function maskAnswers(cfg, answers) {
  const a = JSON.parse(JSON.stringify(answers || {}));
  for (const step of cfg?.steps || []) {
    if (step.type !== 'form') continue;
    for (const f of step.fields) if (f.mask === 'name' && a[step.id]?.[f.id]) a[step.id][f.id] = maskName(a[step.id][f.id]);
  }
  return a;
}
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
  CREATE INDEX IF NOT EXISTS idx_resp_receipt ON responses(receipt);
  -- 後台操作紀錄：誰在什麼時候查看、匯出、刪除資料（個資稽核用）
  CREATE TABLE IF NOT EXISTS admin_log (
    at      TEXT NOT NULL,
    user    TEXT NOT NULL,
    action  TEXT NOT NULL,
    detail  TEXT,
    ip      TEXT
  );
`);

// 舊資料庫補上醫護討論欄位
for (const col of ['discussed_at TEXT', 'discussed_by TEXT', 'survey_at TEXT']) {
  try { db.exec(`ALTER TABLE responses ADD COLUMN ${col}`); } catch (e) { /* 已存在 */ }
}
// 「已查看」：第一位醫護人員打開病人資料的時間與帳號（病人填完後提醒醫護端用）
for (const col of ['viewed_at TEXT', 'viewed_by TEXT']) {
  try {
    db.exec(`ALTER TABLE responses ADD COLUMN ${col}`);
    // 剛加上欄位時，舊資料一律視為已查看，避免升級後整批跳出「新填完」提醒
    if (col.startsWith('viewed_at')) db.exec('UPDATE responses SET viewed_at = COALESCE(discussed_at, created_at)');
  } catch (e) { /* 已存在 */ }
}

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
// 依帳號清單比對 Basic 驗證；回傳帳號名稱，帳密錯誤回傳 null
function matchUser(req, list) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return null;
  const given = Buffer.from(Buffer.from(h.slice(6), 'base64').toString('utf8'));
  let found = null;
  for (const a of list) { // 逐一比對，不提早結束，避免時間差洩漏
    const want = Buffer.from(`${a.user}:${a.pass}`);
    if (given.length === want.length && crypto.timingSafeEqual(given, want)) found = a.user;
  }
  return found;
}
const adminUser = req => matchUser(req, ADMIN_ACCOUNTS);
const isAdmin = req => !!adminUser(req);
function logAdmin(req, action, detail = '') {
  db.prepare('INSERT INTO admin_log (at, user, action, detail, ip) VALUES (?,?,?,?,?)')
    .run(new Date().toISOString(), adminUser(req) || '?', action, String(detail).slice(0, 500),
      clientIp(req).slice(0, 100));
}
function deny(res) {
  send(res, 401, { error: '請輸入帳號密碼' }, undefined, { 'WWW-Authenticate': 'Basic realm="SDM", charset="UTF-8"' });
  return false;
}
const requireAdmin = (req, res) => isAdmin(req) || deny(res);
const stepIdsOf = (cfg, aud) => new Set((cfg.steps || []).filter(s => s.audience === aud).map(s => s.id));
const surveyStepIds = cfg => stepIdsOf(cfg, 'survey');
// ---------- 隔天問卷期限（lost to follow-up）----------
// config 的 survey.followUpDays：檢查日（survey.dateField，例如 "basic.examDate"；沒填則用送出日）加幾天內要填完
// 過了期限還沒填 → lost to follow-up；期限內還沒填 → 待填
const TZ = process.env.SDM_TZ || 'Asia/Taipei';
const isoDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
function followUp(cfg, row, ans) {
  const days = cfg?.survey?.followUpDays; if (days == null) return null;
  const v = String(String(cfg.survey.dateField || '').split('.').reduce((o, k) => (o == null ? undefined : o[k]), ans) || '');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : isoDay(new Date(row.created_at));
  const deadline = addDays(date, days);
  return { date, deadline, status: row.survey_at ? 'done' : isoDay(new Date()) > deadline ? 'lost' : 'pending' };
}
const FU_LABEL = { done: '已填', pending: '待填', lost: 'lost to follow-up' };

// ---------- 病人端結果（result 頁）：伺服器重算一次再存，避免前端被竄改 ----------
// 與 public/sdm.js 的 computeResult 規則相同
const getPathOf = (o, k) => String(k).split('.').reduce((x, y) => (x == null ? undefined : x[y]), o);
// 篩選規則（public/sdm.js、server.js、tools/build-trial.py 三處相同）
// risk：身體狀況，weight 為分數（預設 1），合計達 result 的 riskAtLeast 才算符合
// exclude：true 表示回答「是」就排除；也可以是值的陣列，例如 ["ercp"]、["no"]
// onlyIf：{ none: [題號…] } 這些題都沒回答「是」才問；{ notMet: true } 身體狀況分數未達標才問；{ notExcluded: true } 沒有排除條件才問；{ when: 條件 } 條件成立才問
// 條件：{ 題號: 值 或 [值…] } 全部符合才成立；{ "any": [條件, 條件…] } 其中一個成立即可
const condMatch = (c, a) => Object.entries(c || {}).every(([k, v]) => k === 'any' ? v.some(x => condMatch(x, a)) : (Array.isArray(v) ? v : [v]).includes(a[k]));
// 規則表（result 有 rules 時）：由上往下比對，第一條成立的就是結果；規則裡可再放 rules 細分；why 為列出的原因題號（預設為 when 裡的題號）
function ruleEval(rs, a) {
  const whyOf = r => (r.why || Object.keys(r.when || {}).filter(k => k !== 'any'));
  const pick = rules => { for (const r of rules || []) if (condMatch(r.when, a)) { const sub = pick(r.rules); return sub ? { outcome: sub.outcome || r.outcome, why: [...whyOf(r), ...sub.why] } : { outcome: r.outcome, why: whyOf(r) }; } return null; };
  const hit = pick(rs.rules) || { outcome: rs.default, why: [] };
  return { outcome: hit.outcome, why: [...new Set(hit.why)].filter(id => a[id] != null) };
}
function screenEval(g, rs, a) {
  const yes = q => a[q.id] === 'yes' || (typeof a[q.id] === 'number' && a[q.id] >= 1);  // 拉條 +1、+2 視同「是」
  const exVals = q => q.exclude === true ? ['yes'] : Array.isArray(q.exclude) ? q.exclude : [];
  const base = g.questions.filter(q => !q.onlyIf);
  const scoreOf = qs => qs.filter(q => q.risk && yes(q)).reduce((n, q) => n + (q.weight ?? 1), 0);
  const need = rs?.riskAtLeast ?? 1;
  const baseMet = scoreOf(base) >= need, baseEx = base.some(q => exVals(q).includes(a[q.id]));
  const asked = q => { const o = q.onlyIf; if (!o) return true;
    if (o.none && o.none.some(id => a[id] === 'yes')) return false;
    if (o.notMet && baseMet) return false;
    if (o.notExcluded && baseEx) return false;
    if (o.when && !condMatch(o.when, a)) return false;
    return true; };
  const live = g.questions.filter(asked);
  const risk = live.filter(q => q.risk && yes(q)), prefer = live.filter(q => q.prefer && yes(q)), exclude = live.filter(q => exVals(q).includes(a[q.id]));
  return { asked, live, risk, prefer, exclude, score: scoreOf(live), need, exVals };
}
function computeResults(cfg, answers) {
  for (const rs of (cfg.steps || []).filter(s => s.type === 'result' && !s.audience)) {
    const g = cfg.steps.find(x => x.id === rs.from); if (!g) continue;
    const a = (answers[g.id] ??= {});
    for (const q of g.questions) if (q.auto) {  // auto：年齡等數字欄位，或 { bmi: [身高, 體重] } 算 BMI；填「不知道」→ unknown
      let v; if (q.auto.daysUntil) { const t = String(getPathOf(answers, q.auto.daysUntil) || ''); if (/^\d{4}-\d{2}-\d{2}$/.test(t)) { const [y, m, d] = t.split('-').map(Number); v = Math.round((Date.UTC(y, m - 1, d) - (() => { const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.SDM_TZ || 'Asia/Taipei' }).format(new Date()).split('-').map(Number); return Date.UTC(y, m - 1, d); })()) / 864e5); } }  // 距離該日期幾天
      else if (q.auto.bmi) { const [h, w] = q.auto.bmi.map(k => getPathOf(answers, k)); v = h === 'unknown' || w === 'unknown' ? 'unknown' : typeof h === 'number' && typeof w === 'number' && h > 0 ? w / (h / 100) ** 2 : undefined; }
      else { v = getPathOf(answers, q.auto.field); if (typeof v !== 'number') v = undefined; }
      if (v !== undefined) a[q.id] = v === 'unknown' ? 'unknown' : v >= q.auto.gte ? 'yes' : 'no';
    }
    const ev = screenEval(g, rs, a);
    for (const q of g.questions) if (!ev.asked(q)) delete a[q.id];  // 沒問到的題目不算，也清掉
    if (rs.rules) {  // 規則表：flag 為 true 的結果列為「需要討論」
      const { outcome, why } = ruleEval(rs, a), box = rs.outcomes?.[outcome] || {};
      answers[rs.id] = { outcome, suitable: !!box.flag, excluded: false, option: box.option || null, risk: [], prefer: [], exclude: [], reasons: why, costConcern: false };
      continue;
    }
    const risk = ev.risk.map(q => q.id), prefer = ev.prefer.map(q => q.id), exclude = ev.exclude.map(q => q.id), excluded = exclude.length > 0;
    const match = (v, c) => c && typeof c === 'object' ? typeof v === 'number' && (c.lte == null || v <= c.lte) && (c.gte == null || v >= c.gte) : v === c;
    const costConcern = Object.entries(rs.preferUnless || {}).some(([k, c]) => match(a[k], c));
    const suitable = !excluded && (ev.score >= (rs.riskAtLeast ?? 1) || (!costConcern && prefer.length >= (rs.preferAtLeast ?? 1)));
    answers[rs.id] = { suitable, excluded, option: (suitable ? rs.suitable : rs.other).option, risk, prefer, exclude, costConcern };
  }
  return answers;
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
const labelOf = (opts, v) => Array.isArray(v) ? v.map(x => labelOf(opts, x)).join('、') : (opts || []).find(o => o.value === v)?.label ?? v;
const picked = (v, c) => Array.isArray(v) ? v.includes(c) : v === c;  // 複選題答案是陣列
function csvColumns(cfg, { noSensitive = false } = {}) {
  const cols = [];
  const allOpts = step => [...(cfg.options || []), ...(step.extraChoices || [])];
  for (const step of cfg.steps || []) {
    const A = a => a?.[step.id] || {};
    if (step.type === 'form') for (const f of step.fields) {
      if (noSensitive && f.sensitive) continue;
      if (f.type === 'consent') { cols.push({ label: f.reportLabel || '同意個資蒐集', get: a => A(a)[f.id] === true ? '同意' : '' }); continue; }
      cols.push({ label: f.label, get: a => { const v = A(a)[f.id]; return Array.isArray(v) ? v.map(x => labelOf(f.options, x)).join('、') : (f.options ? labelOf(f.options, v) : v); } });
    }
    if (step.type === 'checklist') {
      for (const it of step.items) cols.push({ label: `[勾選] ${it.text}`, get: a => (A(a).checked || []).includes(it.id) ? 1 : 0 });
      cols.push({ label: `[勾選] 符合項數`, get: a => (A(a).checked || []).length });
      if (step.threshold) cols.push({ label: `[勾選] 達門檻(≥${step.threshold})`, get: a => (A(a).checked || []).length >= step.threshold ? 1 : 0 });
    }
    if (step.type === 'guide') for (const q of step.questions) {
      const tag = step.audience === 'survey' ? '滿意度' : '回答';
      cols.push({ label: `[${tag}] ${q.reportLabel || q.short || q.text.replace(/\*\*/g, '')}`, get: a => { const v = A(a)[q.id]; return typeof v === 'number' ? v : labelOf(q.choices || step.choices, v); } });
      if (q.answer) cols.push({ label: `[認知正確] ${q.id}`, get: a => A(a)[q.id] == null ? '' : (A(a)[q.id] === q.answer ? 1 : 0) });
    }
    if (step.type === 'result' && step.outcomes) {  // 規則表
      const g = (cfg.steps || []).find(x => x.id === step.from);
      cols.push({ label: '[結果] 分類', get: a => strip(step.outcomes[A(a).outcome]?.chip || step.outcomes[A(a).outcome]?.title || A(a).outcome || '') });
      cols.push({ label: '[結果] 需要討論', get: a => A(a).outcome == null ? '' : (A(a).suitable ? 1 : 0) });
      cols.push({ label: '[結果] 依據', get: a => (A(a).reasons || []).map(id => { const q = g?.questions.find(x => x.id === id); return strip(q?.reportLabel || q?.short || id); }).join('、') });
    } else if (step.type === 'result') {
      cols.push({ label: '[結果] 適合新選項', get: a => A(a).suitable == null ? '' : (A(a).suitable ? 1 : 0) });
      cols.push({ label: '[結果] 建議', get: a => (cfg.options || []).find(o => o.id === A(a).option)?.name ?? '' });
      cols.push({ label: '[結果] 符合身體狀況項數', get: a => (A(a).risk || []).length });
      cols.push({ label: '[結果] 有排除條件', get: a => A(a).suitable == null ? '' : (A(a).excluded ? 1 : 0) });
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
const strip = t => String(t ?? '').replace(/\*\*/g, '');
const csvEsc = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function buildCsv(cfg, rows) {
  const cols = csvColumns(cfg);
  const fuOn = cfg.survey?.followUpDays != null;
  const head = ['回條編號', '填寫時間', '模組版本', '花費秒數', '來源', '醫護討論時間', '討論帳號', '滿意度填寫時間', ...(fuOn ? ['問卷期限', '問卷狀態'] : []), ...cols.map(c => c.label)];
  const lines = [head.map(csvEsc).join(',')];
  for (const r of rows) {
    const ans = maskAnswers(cfg, JSON.parse(r.answers));
    const t = new Date(r.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
    const dt = r.discussed_at ? new Date(r.discussed_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '';
    const st = r.survey_at ? new Date(r.survey_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '';
    const fu = fuOn ? followUp(cfg, r, JSON.parse(r.answers)) : null;
    lines.push([r.receipt, t, r.module_version, r.duration_sec, sourceLabel(r.source), dt, r.discussed_by || '', st, ...(fu ? [fu.deadline, FU_LABEL[fu.status]] : []), ...cols.map(c => c.get(ans))].map(csvEsc).join(','));
  }
  return '﻿' + lines.join('\r\n'); // BOM 讓 Excel 正確顯示中文
}

// ---------- 每月報表（Excel）----------
// 指標依 config 自動產生：份數、填寫時間、各決定比例、高風險比例、認知答對、決策準備度、
// 成效評估各題平均（含焦慮前後），以及 config.report.compare 設定的前後差值
const monthOf = iso => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 7);
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const ratio = (n, d) => d ? n / d : null;
function reportMetrics(cfg) {
  const M = []; // { label, s(樣式), f(rows) }
  const A = (r, step) => r.ans[step.id] || {};
  // 醫護討論才填的項目（audience: staff），分母只算已完成醫護討論的份數
  // 滿意度（audience: survey）分母只算已填滿意度的份數
  const scope = step => step.audience === 'staff' ? rs => rs.filter(r => r.discussed_at) : step.audience === 'survey' ? rs => rs.filter(r => r.survey_at) : rs => rs;
  const push = (step, m) => { const sc = scope(step), f = m.f; M.push({ ...m, f: rs => f(sc(rs)) }); };
  M.push({ label: '填寫份數', f: rs => rs.length });
  if (cfg.survey?.followUpDays != null) {
    const st = (rs, k) => rs.filter(r => r.fu?.status === k).length;
    M.push({ label: '隔天問卷已填份數', f: rs => st(rs, 'done') });
    M.push({ label: '隔天問卷待填份數（尚在期限內）', f: rs => st(rs, 'pending') });
    M.push({ label: 'lost to follow-up 份數', f: rs => st(rs, 'lost') });
    M.push({ label: 'lost to follow-up 比例', s: 'pct', f: rs => ratio(st(rs, 'lost'), st(rs, 'done') + st(rs, 'lost')) });
  } else if ((cfg.steps || []).some(s => s.audience === 'survey')) {
    M.push({ label: '填寫滿意度份數', f: rs => rs.filter(r => r.survey_at).length });
    M.push({ label: '填寫滿意度比例', s: 'pct', f: rs => ratio(rs.filter(r => r.survey_at).length, rs.length) });
  }
  M.push({ label: '平均填寫時間（分）', s: 'num', f: rs => { const v = avg(rs.map(r => r.duration_sec).filter(x => x > 0 && x < 7200)); return v == null ? null : v / 60; } });
  for (const step of cfg.steps) {
    if (step.type === 'decision') for (const o of [...cfg.options, ...(step.extraChoices || [])]) {
      const nm = o.short || o.name;
      const verb = step.audience === 'staff' ? '共同決定' : '選擇';
      push(step, { label: `${verb}「${nm}」人數`, f: rs => rs.filter(r => A(r, step).choice === o.id).length });
      push(step, { label: `${verb}「${nm}」比例`, s: 'pct', f: rs => ratio(rs.filter(r => A(r, step).choice === o.id).length, rs.length) });
    }
  }
  for (const step of cfg.steps) {
    if (step.type === 'checklist' && step.threshold) {
      const hi = r => (A(r, step).checked || []).length >= step.threshold;
      push(step, { label: `高風險人數（勾選≥${step.threshold}項）`, f: rs => rs.filter(hi).length });
      push(step, { label: '高風險比例', s: 'pct', f: rs => ratio(rs.filter(hi).length, rs.length) });
    }
    if (step.type === 'result' && step.outcomes) for (const [k, o] of Object.entries(step.outcomes)) {  // 規則表：各結果人數
      push(step, { label: `結果「${strip(o.chip || o.title)}」人數`, f: rs => rs.filter(r => A(r, step).outcome === k).length });
      push(step, { label: `結果「${strip(o.chip || o.title)}」比例`, s: 'pct', f: rs => ratio(rs.filter(r => A(r, step).outcome === k).length, rs.length) });
    }
    else if (step.type === 'result') {
      const ok = r => A(r, step).suitable === true;
      const nm = (cfg.options || []).find(o => o.id === step.suitable?.option);
      push(step, { label: `結果適合「${nm?.short || nm?.name || '新選項'}」人數`, f: rs => rs.filter(ok).length });
      push(step, { label: `結果適合「${nm?.short || nm?.name || '新選項'}」比例`, s: 'pct', f: rs => ratio(rs.filter(ok).length, rs.length) });
    }
    if (step.type === 'guide' && step.questions.some(q => q.answer)) {
      const qs = step.questions.filter(q => q.answer), score = r => qs.filter(q => A(r, step)[q.id] === q.answer).length;
      push(step, { label: `小測驗平均答對題數（滿分${qs.length}）`, s: 'num', f: rs => avg(rs.map(score)) });
      push(step, { label: '小測驗全部答對比例', s: 'pct', f: rs => ratio(rs.filter(r => score(r) === qs.length).length, rs.length) });
    }
    if (step.type === 'guide') for (const q of step.questions.filter(q => q.type === 'slider')) {
      push(step, { label: `${q.reportLabel || q.short}（拉條平均，-2～+2，正數傾向右邊）`, s: 'num', f: rs => avg(rs.map(r => A(r, step)[q.id]).filter(x => typeof x === 'number')) });
    }
    if (step.type === 'guide') for (const q of step.questions.filter(q => (q.choices || step.choices || []).every(c => typeof c.value === 'number'))) {
      const vals = (q.choices || step.choices).map(c => c.value);
      push(step, { label: `${q.reportLabel || q.short || q.text.replace(/\*\*/g, '')}（平均，${Math.min(...vals)}–${Math.max(...vals)}分）`, s: 'num', f: rs => avg(rs.map(r => A(r, step)[q.id]).filter(x => typeof x === 'number')) });
    }
    if (step.type === 'quiz') {
      const score = r => step.questions.filter(q => A(r, step)[q.id] === q.answer).length;
      push(step, { label: `認知平均答對題數（滿分${step.questions.length}）`, s: 'num', f: rs => avg(rs.map(score)) });
      push(step, { label: '認知全部答對比例', s: 'pct', f: rs => ratio(rs.filter(r => score(r) === step.questions.length).length, rs.length) });
    }
    if (step.type === 'decision' && step.readiness) {
      const yes = step.readiness.choices[0].value;
      push(step, { label: '決策準備度全部「是」比例', s: 'pct', f: rs => ratio(rs.filter(r => step.readiness.items.every(it => A(r, step).readiness?.[it.id] === yes)).length, rs.length) });
    }
    if (step.type === 'form') for (const f of step.fields.filter(f => f.type === 'scale')) {
      push(step, { label: `${f.reportLabel || f.label}（平均，${f.min ?? 1}–${f.max ?? 5}分）`, s: 'num', f: rs => avg(rs.map(r => A(r, step)[f.id]).filter(x => typeof x === 'number')) });
    }
  }
  for (const c of (cfg.report?.compare || [])) {
    const get = (r, key) => { const [sid, fid] = key.split('.'); return r.ans[sid]?.[fid]; };
    M.push({ label: c.label, s: 'num', f: rs => avg(rs.map(r => [get(r, c.before), get(r, c.after)]).filter(([b, a]) => typeof b === 'number' && typeof a === 'number').map(([b, a]) => b - a)) });
  }
  return M;
}
// 隔天問卷依組別比較（config 的 survey.groupBy，例如 "satisfaction.drug"：依病人回答使用哪一種藥物分組）
// 數字題列平均；其他選擇題列各選項比例；分母為該組已填問卷的份數
function surveyByGroup(cfg, rows) {
  const [gid, qid] = String(cfg.survey?.groupBy || '').split('.');
  const gstep = (cfg.steps || []).find(s => s.id === gid), gq = gstep?.questions?.find(q => q.id === qid);
  if (!gq) return null;
  const done = rows.filter(r => r.survey_at);
  const cols = [{ label: '全部', rs: done }, ...(gq.choices || gstep.choices).map(c => ({ label: strip(c.short || c.label), rs: done.filter(r => picked(r.ans[gid]?.[qid], c.value)) }))];
  const out = [[{ v: '題目', s: 'head' }, ...cols.map(c => ({ v: `${c.label}（${c.rs.length} 人）`, s: 'head' }))]];
  for (const step of (cfg.steps || []).filter(s => s.audience === 'survey' && s.type === 'guide')) for (const q of step.questions) {
    if (step.id === gid && q.id === qid) continue;
    const ch = q.choices || step.choices || [], vals = ch.map(c => c.value), label = q.reportLabel || q.short || strip(q.text);
    if (vals.every(v => typeof v === 'number')) {
      out.push([{ v: `${label}（平均，${Math.min(...vals)}–${Math.max(...vals)}分）`, s: 'bold' }, ...cols.map(c => ({ v: avg(c.rs.map(r => r.ans[step.id]?.[q.id]).filter(x => typeof x === 'number')), s: 'num' }))]);
    } else for (const c of ch) {
      if (ch.some(x => x.value === 'yes') && c.value !== 'yes') continue;  // 是／不是題只列「是」的比例
      out.push([{ v: `${label}：${strip(c.label)}`, s: 'bold' }, ...cols.map(g => ({ v: ratio(g.rs.filter(r => picked(r.ans[step.id]?.[q.id], c.value)).length, g.rs.filter(r => r.ans[step.id]?.[q.id] != null).length), s: 'pct' }))]);
    }
  }
  return { rows: out, cols };
}
function buildReport(cfg, dbRows, { from, to, user }) {
  const rows = dbRows.map(r => { const ans = maskAnswers(cfg, JSON.parse(r.answers)); return { ...r, ans, fu: followUp(cfg, r, ans), month: monthOf(r.created_at) }; });
  const months = [...new Set(rows.map(r => r.month))].sort();
  const M = reportMetrics(cfg);
  const head = ['月份', ...M.map(m => m.label)].map(v => ({ v, s: 'head' }));
  const line = (label, rs) => [{ v: label, s: 'bold' }, ...M.map(m => ({ v: m.f(rs), s: m.s }))];
  const summary = [head, ...months.map(mo => line(mo, rows.filter(r => r.month === mo)))];
  if (months.length > 1) summary.push(line('全部合計', rows));
  // 原始資料（不含個資）
  const cols = csvColumns(cfg, { noSensitive: true });
  const raw = [['回條編號', '月份', '填寫時間', '花費秒數', '來源', cfg.survey?.followUpDays != null ? '隔天問卷' : '已填滿意度', ...cols.map(c => c.label)].map(v => ({ v, s: 'head' })),
    ...rows.map(r => [r.receipt, r.month, new Date(r.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }), r.duration_sec, sourceLabel(r.source), r.fu ? FU_LABEL[r.fu.status] : r.survey_at ? '是' : '否',
      ...cols.map(c => { const v = c.get(r.ans); return typeof v === 'number' ? v : (v ?? ''); })])];
  // 掃碼來源：每月各來源份數
  const srcs = [...new Set(rows.map(r => sourceLabel(r.source)))].sort();
  const bySrc = [['月份', ...srcs, '合計'].map(v => ({ v, s: 'head' })),
    ...months.map(mo => { const rs = rows.filter(r => r.month === mo); return [{ v: mo, s: 'bold' }, ...srcs.map(x => rs.filter(r => sourceLabel(r.source) === x).length), rs.length]; })];
  if (months.length > 1) bySrc.push([{ v: '全部合計', s: 'bold' }, ...srcs.map(x => rows.filter(r => sourceLabel(r.source) === x).length), rows.length]);
  const plain = s => String(s || '').replace(/\*\*/g, '');
  const info = [
    [{ v: '每月報表說明', s: 'bold' }],
    ['主題', plain(cfg.title)],
    ['內容版本', cfg.version || ''],
    ['資料期間', `${from || '最早'} ～ ${to || '最新'}`],
    ['份數', rows.length],
    ['產出時間', new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })],
    ['產出帳號', user || ''],
    [],
    [{ v: '指標定義', s: 'bold' }],
    ['月份', '依填寫送出的日期（台灣時間）'],
    ['比例', '該月份份數為分母'],
    ['平均填寫時間', '從打開網頁到送出；超過 2 小時視為中途離開，不列入平均'],
    ['高風險', '風險自我評估勾選項數達門檻者'],
    ['決策準備度', '準備度題目全部回答「是」者'],
    ['掃碼來源', '依 QR Code 的放置地點（網址的 src）統計；直接輸入網址或沒有標示地點者列為「直接開啟」'],
    ['成效評估', '1–5 分，分數越高越多'],
    ...(cfg.survey?.followUpDays != null ? [
      ['隔天問卷', `病人檢查後用 QR Code 自己填寫；檢查日起 ${cfg.survey.followUpDays} 天內沒有填寫，算 lost to follow-up；分數越高越好；各題比例以已填問卷的份數為分母`],
      ['lost to follow-up 比例', 'lost to follow-up 份數 ÷（已填 + lost to follow-up）；尚在期限內的不列入'],
      ...(cfg.survey.groupBy ? [['問卷依組別', '「隔天問卷（依組別）」工作表：依病人回答的那一題分組比較各題結果']] : [])
    ] : [['滿意度', '病人自行填寫；1–5 分，分數越高越好；比例以該月已填滿意度的份數為分母']]),
    ['拉條題', '在意的事用左右拉條回答：-2、-1 同意左邊（傳統藥物的理由），0 兩邊差不多，+1、+2 同意右邊（新一代藥物的理由）'],
    ['結果適合', '病人端依回答自動判斷的建議（規則見 config.json 的 result 頁），不是最後的共同決定'],
    ['個資', '本檔案不含身分證字號、姓名、電話等個資欄位']
  ];
  const grp = surveyByGroup(cfg, rows);
  return buildXlsx([
    { name: '每月摘要', rows: summary, widths: [12, ...M.map(() => 15)], freeze: 1 },
    ...(grp ? [{ name: '隔天問卷（依組別）', rows: grp.rows, widths: [34, ...grp.cols.map(() => 16)], freeze: 1 }] : []),
    { name: '掃碼來源', rows: bySrc, widths: [12, ...srcs.map(() => 14), 10], freeze: 1 },
    { name: '原始資料（不含個資）', rows: raw, widths: [16, 10, 20, 10, 8, 10, 10, ...cols.map(() => 18)], freeze: 1 },
    { name: '說明', rows: info, widths: [16, 60] }
  ]);
}

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    const mods = getModules();

    // 後台：只允許院內 IP
    if (isInternalPath(p) && !ipAllowed(clientIp(req))) {
      return send(res, 403, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>僅限院內使用</title>
        <div style="font:18px/1.7 system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 16px;text-align:center">
        <h1 style="font-size:24px">此頁面僅限院內網路使用</h1><p>請在醫院內的電腦或院內 Wi-Fi 開啟。如有問題請洽資訊室。</p></div>`, 'text/html; charset=utf-8');
    }

    // 病人端頁面
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(res, PUBLIC_DIR, 'index.html');
    if (req.method === 'GET' && /^\/sdm\/[\w-]+\/?$/.test(p)) return serveFile(res, PUBLIC_DIR, 'sdm.html');
    // 滿意度調查（病人用自己的手機開，所以對外開放；只能寫入滿意度題目、讀不到個資）
    if (req.method === 'GET' && /^\/survey\/[\w-]+\/?$/.test(p)) return serveFile(res, PUBLIC_DIR, 'sdm.html');
    if (req.method === 'GET' && (p === '/admin' || p === '/admin/')) {
      if (!requireAdmin(req, res)) return;
      return serveFile(res, PUBLIC_DIR, 'admin.html');
    }
    if (req.method === 'GET' && (p === '/admin/qr' || p === '/admin/qr/')) {
      if (!requireAdmin(req, res)) return;
      return serveFile(res, PUBLIC_DIR, 'qr.html');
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
      // 醫護討論、滿意度的欄位只能由各自的頁面填寫
      for (const s of cfg.steps.filter(s => s.audience)) delete body.answers[s.id];
      computeResults(cfg, body.answers);
      for (const step of cfg.steps.filter(s => s.type === 'form' && s.audience !== 'staff')) {
        for (const f of step.fields) {
          const v = body.answers[step.id]?.[f.id];
          if (f.type === 'consent' && f.required && v !== true) return send(res, 400, { error: '需要同意個人資料蒐集告知事項才能送出' });
          if (f.required && f.type !== 'consent' && (v == null || v === '' || (Array.isArray(v) && !v.length))) return send(res, 400, { error: `請填寫「${f.label}」` });
          if (f.pattern && v != null && v !== '' && !new RegExp(f.pattern).test(String(v))) return send(res, 400, { error: `「${f.label}」格式不正確` });
        }
      }
      const decisionStep = (cfg.steps || []).find(s => s.type === 'decision');
      const decision = decisionStep ? body.answers?.[decisionStep.id]?.choice ?? null : null;
      const id = crypto.randomUUID(), receipt = makeReceipt();
      const started = body.startedAt ? new Date(body.startedAt) : null;
      const duration = started && !isNaN(started) ? Math.round((Date.now() - started) / 1000) : null;
      db.prepare(`INSERT INTO responses (id, receipt, module_id, module_version, created_at, started_at, duration_sec, source, decision, answers, user_agent)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, receipt, cfg.id, cfg.version || '', new Date().toISOString(), started && !isNaN(started) ? started.toISOString() : null,
          duration, String(body.source || '').slice(0, 50), decision, JSON.stringify(body.answers), String(req.headers['user-agent'] || '').slice(0, 300));
      return send(res, 201, { ok: true, receipt, id });
    }

    // 滿意度調查 API（公開；以填寫 ID 識別，ID 為隨機 UUID）
    m = p.match(/^\/api\/survey\/([\w-]+)$/);
    if (m) {
      const row = db.prepare('SELECT id, receipt, module_id, created_at, survey_at, answers FROM responses WHERE id=?').get(m[1]);
      if (!row || !mods[row.module_id]) return send(res, 404, { error: '找不到這份滿意度調查' });
      const fu = followUp(mods[row.module_id], row, JSON.parse(row.answers));
      // 回傳不含個資：只有回條編號、檢查日與填寫期限（列印 QR Code 單張用）
      if (req.method === 'GET') return send(res, 200, { module_id: row.module_id, receipt: row.receipt, done: !!row.survey_at, followUp: fu ? { date: fu.date, deadline: fu.deadline } : null, expired: fu?.status === 'lost', publicUrl: PUBLIC_URL });
      if (req.method === 'POST') {
        if (row.survey_at) return send(res, 409, { error: '已經填寫過了' });
        if (fu?.status === 'lost') return send(res, 410, { error: '已超過填寫期限', expired: true });
        const cfg = mods[row.module_id], body = JSON.parse(await readBody(req, 32 * 1024));
        const allowed = surveyStepIds(cfg), answers = JSON.parse(row.answers);
        for (const [k, v] of Object.entries(body.answers || {})) if (allowed.has(k) && v && typeof v === 'object') answers[k] = v;
        db.prepare('UPDATE responses SET answers=?, survey_at=? WHERE id=?').run(JSON.stringify(answers), new Date().toISOString(), row.id);
        return send(res, 201, { ok: true });
      }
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
      if (req.method === 'GET' && p === '/api/admin/me') return send(res, 200, { user: adminUser(req), publicUrl: PUBLIC_URL, sources: SOURCES });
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
        const rows = db.prepare(sql).all(...args).map(r => { const a = JSON.parse(r.answers); return { ...r, answers: maskAnswers(mods[mod], a), followup: followUp(mods[mod], r, a) }; });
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
      if (req.method === 'GET' && p === '/api/admin/report.xlsx') {
        const cfg = mods[url.searchParams.get('module')];
        if (!cfg) return send(res, 404, { error: 'not found' });
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        let sql = 'SELECT * FROM responses WHERE module_id=?'; const args = [cfg.id];
        if (from) { sql += ' AND created_at >= ?'; args.push(new Date(from + 'T00:00:00+08:00').toISOString()); }
        if (to) { sql += ' AND created_at < ?'; args.push(new Date(new Date(to + 'T00:00:00+08:00').getTime() + 86400000).toISOString()); }
        const rows = db.prepare(sql + ' ORDER BY created_at').all(...args);
        logAdmin(req, '下載每月報表', `${cfg.id}，${rows.length} 筆`);
        const fname = encodeURIComponent(`SDM每月報表_${cfg.id}_${new Date().toISOString().slice(0, 10)}.xlsx`);
        return send(res, 200, buildReport(cfg, rows, { from, to, user: adminUser(req) }),
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { 'Content-Disposition': `attachment; filename*=UTF-8''${fname}` });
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
  if (INTERNAL_IPS.length) console.log(`院內 IP 限制：   ${INTERNAL_IPS.join('、')}${TRUST_PROXY ? '（使用 X-Forwarded-For）' : ''}`);
  console.log(`已載入模組：     ${Object.keys(getModules()).join(', ') || '（無）'}`);
});
