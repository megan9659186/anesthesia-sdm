# 產生「試用版」單檔網頁：病人端＋醫護討論頁合在一起，資料存在 claude.ai 預覽頁的共享資料庫（db 能力）。
# 只供科內試用流程，請勿輸入真實病人資料。正式使用請架在醫院伺服器（server.js）。
# 用法：python3 tools/build-trial.py remimazolam,sglt2i 輸出檔.html
#   多個主題用逗號分隔：醫護討論頁上方的下拉選單可切換主題；病人端網址 #p-<主題>（不寫則為第一個主題）
#   寫 all 代表 modules/ 底下所有上線中的主題（enabled 為 true、資料夾名稱不以底線開頭）
import sys, json, base64, pathlib, mimetypes, re
root = pathlib.Path(__file__).resolve().parent.parent
arg = sys.argv[1] if len(sys.argv) > 1 else 'all'
if arg == 'all':
    mids = sorted(d.name for d in (root/'modules').iterdir() if d.is_dir() and not d.name.startswith('_') and (d/'config.json').exists() and json.loads((d/'config.json').read_text('utf8')).get('enabled', True))
    mids.sort(key=lambda m: m != 'remimazolam')  # 第一個主題是預設的病人端
else:
    mids = arg.split(',')
out = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else root / f'trial-{"-".join(mids)}.html'

def load_cfg(mid):
    cfg = json.loads((root/'modules'/mid/'config.json').read_text('utf8')); cfg['id'] = mid
    if cfg.get('logo'):
        p = root/'modules'/mid/'assets'/cfg['logo']
        cfg['logo'] = f"data:{mimetypes.guess_type(p.name)[0]};base64," + base64.b64encode(p.read_bytes()).decode()
    return cfg
cfgs = {m: load_cfg(m) for m in mids}

def body_and_style(name):
    h = (root/'public'/name).read_text('utf8')
    style = ''.join(re.findall(r'<style>(.*?)</style>', h, re.S))
    body = re.search(r'<body>(.*)</body>', h, re.S).group(1)
    return re.sub(r'<script[^>]*></script>', '', body), style

staff_body, staff_css = body_and_style('staff.html')
sdm_body, _ = body_and_style('sdm.html')
font = 'data:font/woff2;base64,' + base64.b64encode((root/'public'/'fonts'/'title-kai.woff2').read_bytes()).decode()
sdm_css = (root/'public'/'sdm.css').read_text('utf8').replace('/static/fonts/title-kai.woff2', font)
sdm_js = (root/'public'/'sdm.js').read_text('utf8')
staff_js = (root/'public'/'staff.js').read_text('utf8')
mods = [{ 'id': m, 'title': c['title'], 'subtitle': c.get('subtitle'), 'icon': c.get('icon'), 'shortTitle': c.get('shortTitle') or c['title'] } for m, c in cfgs.items()]

shim = r"""
const __CFGS = %s, __MODS = %s, __DEF = __MODS[0].id;
const __cfgOf = id => __CFGS[id] || __CFGS[__DEF];   // 舊資料沒有 module_id 時視為第一個主題
const __stepIds = (c, aud) => new Set(c.steps.filter(s => s.audience === aud).map(s => s.id));
// 與 server.js 的 computeResults 相同：送出時重算病人端結果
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
function __results(answers, __CFG) {
  const gp = (o, k) => String(k).split('.').reduce((x, y) => (x == null ? undefined : x[y]), o);
  for (const rs of __CFG.steps.filter(s => s.type === 'result' && !s.audience)) {
    const g = __CFG.steps.find(x => x.id === rs.from); if (!g) continue;
    const a = (answers[g.id] = answers[g.id] || {});
    for (const q of g.questions) if (q.auto) {  // auto：年齡等數字欄位，或 { bmi: [身高, 體重] } 算 BMI；填「不知道」→ unknown
      let v; if (q.auto.daysUntil) { const t = String(gp(answers, q.auto.daysUntil) || ''); if (/^\d{4}-\d{2}-\d{2}$/.test(t)) { const [y, m, d] = t.split('-').map(Number); v = Math.round((Date.UTC(y, m - 1, d) - (() => { const t = new Date(); return Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()); })()) / 864e5); } }  // 距離該日期幾天
      else if (q.auto.bmi) { const [h, w] = q.auto.bmi.map(k => gp(answers, k)); v = h === 'unknown' || w === 'unknown' ? 'unknown' : typeof h === 'number' && typeof w === 'number' && h > 0 ? w / (h / 100) ** 2 : undefined; }
      else { v = gp(answers, q.auto.field); if (typeof v !== 'number') v = undefined; }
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
}
// 資料存放：登入且有權限 → claude.ai 共享資料庫（多人共用）；沒有帳號或沒有寫入權限 → 這台裝置的瀏覽器（單機示範）
const __dbP = (async () => {
  try { return window.claude && window.claude.use ? await window.claude.use('db') : null; } catch (e) { return null; }
})();
let __mode = null;  // 'db' 共享資料庫 | 'local' 本機示範
const __setMode = m => {
  __mode = m;
  const el = document.getElementById('trialMode'); if (!el) return;
  el.textContent = m === 'db' ? '資料存在共享資料庫：有權限的同仁都看得到' : '本機示範模式：資料只存在這台裝置的瀏覽器，換手機或電腦就看不到';
};
const __LK = 'sdm-trial-responses'; let __mem = {};
const __L = {
  load() { try { return JSON.parse(localStorage.getItem(__LK) || '{}'); } catch (e) { return __mem; } },
  save(o) { __mem = o; try { localStorage.setItem(__LK, JSON.stringify(o)); } catch (e) {} }
};
async function __put(id, doc) {
  const db = await __dbP;
  if (db && __mode !== 'local') {
    try { await db.doc('responses/' + id).set(doc); __setMode('db'); return; } catch (e) { /* 沒有寫入權限 → 改存本機 */ }
  }
  const all = __L.load(); all[id] = doc; __L.save(all); __setMode('local');
}
async function __all() {
  const byId = {}, db = await __dbP;
  if (db && __mode !== 'local') {
    try { (await db.collection('responses').orderBy('created_at', 'desc').limit(500).get()).docs.forEach(d => { const v = d.data(); byId[v.id] = JSON.parse(JSON.stringify(v)); }); } catch (e) {}
  }
  Object.values(__L.load()).forEach(v => { byId[v.id] = v; });
  return Object.values(byId).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}
async function __get(id) {
  const loc = __L.load()[id]; if (loc) return loc;
  const db = await __dbP;
  if (db) { try { const s = await db.doc('responses/' + id).get(); if (s.exists) return JSON.parse(JSON.stringify(s.data())); } catch (e) {} }
  return null;
}
// 標記已查看：只更新原本存放的地方；共享資料庫沒有寫入權限時略過，不切換成本機模式
async function __markViewed(doc) {
  const all = __L.load();
  if (all[doc.id]) { all[doc.id] = doc; __L.save(all); return; }
  const db = await __dbP;
  if (db) { try { await db.doc('responses/' + doc.id).set(doc); } catch (e) {} }
}
__dbP.then(db => {
  if (!db) return __setMode('local');
  const el = document.getElementById('trialMode');
  if (el && !__mode) el.textContent = '已登入：有權限時資料存在共享資料庫，沒有權限時只存在這台裝置';
});
const __ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
const __receipt = () => { const d = new Date(), a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 4; i++) s += a[Math.floor(Math.random() * a.length)];
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${s}`; };
window.fetch = async (url, opt = {}) => {
  url = String(url);
  try {
    if (url === '/api/staff/me') return __ok({ user: '試用帳號', admin: false });
    if (url === '/api/modules') return __ok(__MODS);
    if (url.startsWith('/api/modules/')) return __ok(__cfgOf(decodeURIComponent(url.slice(13))));
    if (url === '/api/responses' && opt.method === 'POST') {
      const body = JSON.parse(opt.body), answers = body.answers || {}, __CFG = __cfgOf(body.moduleId);
      for (const s of __CFG.steps.filter(s => s.audience)) delete answers[s.id];
      __results(answers, __CFG);
      const id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^\w-]/g, '');
      const receipt = __receipt(), now = new Date();
      const started = body.startedAt ? new Date(body.startedAt) : null;
      await __put(id, { id, receipt, module_id: __CFG.id, module_version: __CFG.version || '', created_at: now.toISOString(),
        duration_sec: started ? Math.round((now - started) / 1000) : null, source: body.source || '', viewed_at: null, viewed_by: null, decision: null, discussed_at: null, discussed_by: null, survey_at: null, answers });
      return __ok({ ok: true, receipt, id }, 201);
    }
    if (url.startsWith('/api/staff/list')) {  // 只列出下拉選單選到的主題
      const mod = new URL(url, location.href).searchParams.get('module') || __DEF;
      return __ok((await __all()).filter(r => (r.module_id || __DEF) === mod));
    }
    const sm = url.match(/^\/api\/survey\/([\w-]+)$/);
    if (sm) {
      const cur = await __get(sm[1]);
      if (!cur) return __ok({ error: '找不到這份滿意度調查' }, 404);
      if ((opt.method || 'GET') === 'GET') return __ok({ module_id: cur.module_id, receipt: cur.receipt, discussed: !!cur.discussed_at, done: !!cur.survey_at });
      if (cur.survey_at) return __ok({ error: '已經填寫過了' }, 409);
      if (!cur.discussed_at) return __ok({ error: '請先和醫護人員討論後再填寫', notDiscussed: true }, 409);
      const body = JSON.parse(opt.body), answers = JSON.parse(JSON.stringify(cur.answers || {}));
      const sv = __stepIds(__cfgOf(cur.module_id), 'survey');
      for (const [k, v] of Object.entries(body.answers || {})) if (sv.has(k)) answers[k] = v;
      await __put(sm[1], { ...cur, answers, survey_at: new Date().toISOString() });
      return __ok({ ok: true }, 201);
    }
    const m = url.match(/^\/api\/staff\/responses\/([\w-]+)$/);
    if (m && opt.method === 'DELETE') {
      // 刪除：本機與共享資料庫都刪；共享資料庫沒有權限時回報失敗
      const all = __L.load(), hadLocal = !!all[m[1]];
      if (hadLocal) { delete all[m[1]]; __L.save(all); }
      const db = await __dbP;
      if (db) {
        let inDb = false;
        try { inDb = (await db.doc('responses/' + m[1]).get()).exists; } catch (e) {}
        if (inDb) { try { await db.doc('responses/' + m[1]).delete(); } catch (e) { return __ok({ error: '沒有刪除共享資料的權限，請洽試用版建立者' }, 403); } }
        else if (!hadLocal) return __ok({ error: '找不到這筆資料' }, 404);
      } else if (!hadLocal) return __ok({ error: '找不到這筆資料' }, 404);
      return __ok({ ok: true });
    }
    if (m) {
      const cur = await __get(m[1]);
      if (!cur) return __ok({ error: '找不到這筆資料' }, 404);
      if ((opt.method || 'GET') === 'GET') {
        // 第一次打開 → 標記「已查看」，病人清單的「新填完」提醒就會消失
        if (cur.viewed_at === null) { cur.viewed_at = new Date().toISOString(); cur.viewed_by = '試用帳號'; await __markViewed(cur); }
        return __ok(cur);
      }
      const body = JSON.parse(opt.body), answers = JSON.parse(JSON.stringify(cur.answers || {}));
      const __CFG = __cfgOf(cur.module_id), st = __stepIds(__CFG, 'staff');
      for (const [k, v] of Object.entries(body.answers || {})) if (st.has(k)) answers[k] = v;
      const dec = __CFG.steps.find(s => s.type === 'decision');
      await __put(m[1], { ...cur, answers, decision: dec ? answers[dec.id]?.choice ?? null : null, discussed_at: new Date().toISOString(), discussed_by: '試用帳號' });
      return __ok({ ok: true });
    }
    return __ok({ error: 'not found' }, 404);
  } catch (e) { return __ok({ error: e.message || String(e) }, 500); }
};

// 畫面切換：#（空）病人端、#staff 醫護清單、#case-<id> 醫護討論、#survey-<id> 滿意度
const __h = location.hash, __case = (__h.match(/^#case-([\w-]+)$/) || [])[1], __isStaff = __h === '#staff' || !!__case;
const __survey = (__h.match(/^#survey-([\w-]+)$/) || [])[1];
// 病人端：#p-<主題>，不寫則為第一個主題
const __pmod = (__h.match(/^#p-([\w-]+)$/) || [])[1];
window.SDM_MODULE_ID = __CFGS[__pmod] ? __pmod : __DEF;
if (__survey) window.SDM_SURVEY_ID = __survey;
window.SDM_SURVEY_URL = id => '#survey-' + id;
window.SDM_NO_QR = true;
window.SDM_CAN_DELETE = true;  // 試用版沒有後台，醫護討論頁可刪除誤填資料
const __style = t => { const el = document.createElement('style'); el.textContent = t; document.head.appendChild(el); };
__style(`.trialbar{position:relative;z-index:30;background:#FFF3D6;color:#6B4500;font:15px/1.5 system-ui,"PingFang TC","Microsoft JhengHei",sans-serif;padding:8px max(16px,env(safe-area-inset-left,0px));display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.trialbar b{margin-right:auto}.trialbar a{color:#fff;background:#1565A8;border-radius:8px;padding:6px 12px;text-decoration:none;font-weight:700;white-space:nowrap}
.trialbar a[aria-current=page]{background:#001F62}`);
const __bar = `<div class="trialbar"><b>試用版：請用假資料，勿輸入真實病人資料<br><small id="trialMode" style="font-weight:400">確認資料存放方式中…</small></b>
  ${__MODS.map(m => `<a href="#p-${m.id}" ${!__isStaff && !__survey && window.SDM_MODULE_ID === m.id ? 'aria-current="page"' : ''}>病人端${__MODS.length > 1 ? '：' + m.shortTitle : ''}</a>`).join('')}<a href="#staff" ${__isStaff ? 'aria-current="page"' : ''}>醫護討論頁</a></div>`;
if (__case) window.SDM_STAFF_ID = __case;
__style(__isStaff && !__case ? %s : %s);
document.body.innerHTML = __bar + (__isStaff && !__case ? %s : %s);
{ const s = document.createElement('script'); s.textContent = __isStaff && !__case ? %s : %s; document.body.appendChild(s); }
document.addEventListener('click', e => {
  const a = e.target.closest('a'); if (!a) return;
  const href = a.getAttribute('href') || '';
  const m = href.match(/^\/staff\/r\/([\w-]+)/);
  if (m) { e.preventDefault(); location.hash = 'case-' + m[1]; }
  else if (href === '/staff') { e.preventDefault(); location.hash = 'staff'; }
  else if (href === '/admin') e.preventDefault();
});
window.addEventListener('hashchange', () => location.reload());
if (__mode) __setMode(__mode);
""" % tuple(json.dumps(x, ensure_ascii=False) for x in [cfgs, mods, staff_css, sdm_css, staff_body, sdm_body, staff_js, sdm_js])

html = '<title>SDM 試用版</title>\n<script>\n' + shim + '\n</script>\n'
out.write_text(html, 'utf8')
print(out)
