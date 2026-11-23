# 產生「試用版」單檔網頁：病人端＋醫護討論頁合在一起，資料存在 claude.ai 預覽頁的共享資料庫（db 能力）。
# 只供科內試用流程，請勿輸入真實病人資料。正式使用請架在醫院伺服器（server.js）。
# 用法：python3 tools/build-trial.py remimazolam 輸出檔.html
import sys, json, base64, pathlib, mimetypes, re
root = pathlib.Path(__file__).resolve().parent.parent
mid = sys.argv[1] if len(sys.argv) > 1 else 'remimazolam'
out = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else root / f'trial-{mid}.html'

cfg = json.loads((root/'modules'/mid/'config.json').read_text('utf8')); cfg['id'] = mid
if cfg.get('logo'):
    p = root/'modules'/mid/'assets'/cfg['logo']
    cfg['logo'] = f"data:{mimetypes.guess_type(p.name)[0]};base64," + base64.b64encode(p.read_bytes()).decode()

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
mods = [{ 'id': mid, 'title': cfg['title'], 'subtitle': cfg.get('subtitle'), 'icon': cfg.get('icon') }]

shim = r"""
const __CFG = %s, __MODS = %s;
const __STAFF_STEPS = new Set(__CFG.steps.filter(s => s.audience === 'staff').map(s => s.id));
// 共享資料庫：病人送出的資料存在 responses 集合
const __dbP = (async () => {
  try { return window.claude && window.claude.use ? await window.claude.use('db') : null; } catch (e) { return null; }
})();
const __need = async () => { const db = await __dbP; if (!db) throw new Error('目前無法使用試用資料庫，請先登入 claude.ai 再開啟本頁'); return db; };
const __ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
const __receipt = () => { const d = new Date(), a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 4; i++) s += a[Math.floor(Math.random() * a.length)];
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${s}`; };
window.fetch = async (url, opt = {}) => {
  url = String(url);
  try {
    if (url === '/api/staff/me') return __ok({ user: '試用帳號', admin: false });
    if (url === '/api/modules') return __ok(__MODS);
    if (url.startsWith('/api/modules/')) return __ok(__CFG);
    if (url === '/api/responses' && opt.method === 'POST') {
      const db = await __need(), body = JSON.parse(opt.body), answers = body.answers || {};
      for (const k of __STAFF_STEPS) delete answers[k];
      const id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^\w-]/g, '');
      const receipt = __receipt(), now = new Date();
      const started = body.startedAt ? new Date(body.startedAt) : null;
      await db.doc('responses/' + id).set({ id, receipt, module_id: __CFG.id, module_version: __CFG.version || '', created_at: now.toISOString(),
        duration_sec: started ? Math.round((now - started) / 1000) : null, source: body.source || '', decision: null, discussed_at: null, discussed_by: null, answers });
      return __ok({ ok: true, receipt }, 201);
    }
    if (url.startsWith('/api/staff/list')) {
      const db = await __need();
      const snap = await db.collection('responses').orderBy('created_at', 'desc').limit(500).get();
      return __ok(snap.docs.map(d => d.data()));
    }
    const m = url.match(/^\/api\/staff\/responses\/([\w-]+)$/);
    if (m) {
      const db = await __need(), ref = db.doc('responses/' + m[1]);
      if ((opt.method || 'GET') === 'GET') { const s = await ref.get(); return s.exists ? __ok(JSON.parse(JSON.stringify(s.data()))) : __ok({ error: '找不到這筆資料' }, 404); }
      const body = JSON.parse(opt.body), cur = (await ref.get()).data() || {}, answers = JSON.parse(JSON.stringify(cur.answers || {}));
      for (const [k, v] of Object.entries(body.answers || {})) if (__STAFF_STEPS.has(k)) answers[k] = v;
      const dec = __CFG.steps.find(s => s.type === 'decision');
      await ref.set({ ...cur, answers, decision: dec ? answers[dec.id]?.choice ?? null : null, discussed_at: new Date().toISOString(), discussed_by: '試用帳號' });
      return __ok({ ok: true });
    }
    return __ok({ error: 'not found' }, 404);
  } catch (e) { return __ok({ error: e.message || String(e) }, 500); }
};

// 畫面切換：#（空）病人端、#staff 醫護清單、#case-<id> 醫護討論
const __h = location.hash, __case = (__h.match(/^#case-([\w-]+)$/) || [])[1], __isStaff = __h === '#staff' || !!__case;
const __style = t => { const el = document.createElement('style'); el.textContent = t; document.head.appendChild(el); };
__style(`.trialbar{position:relative;z-index:30;background:#FFF3D6;color:#6B4500;font:15px/1.5 system-ui,"PingFang TC","Microsoft JhengHei",sans-serif;padding:8px max(16px,env(safe-area-inset-left,0px));display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.trialbar b{margin-right:auto}.trialbar a{color:#fff;background:#1565A8;border-radius:8px;padding:6px 12px;text-decoration:none;font-weight:700;white-space:nowrap}
.trialbar a[aria-current=page]{background:#001F62}`);
const __bar = `<div class="trialbar"><b>試用版：資料會真的儲存，請用假資料，勿輸入真實病人資料</b>
  <a href="#patient" ${__isStaff ? '' : 'aria-current="page"'}>病人端</a><a href="#staff" ${__isStaff ? 'aria-current="page"' : ''}>醫護討論頁</a></div>`;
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
""" % tuple(json.dumps(x, ensure_ascii=False) for x in [cfg, mods, staff_css, sdm_css, staff_body, sdm_body, staff_js, sdm_js])

html = '<title>SDM 試用版</title>\n<script>\n' + shim + '\n</script>\n'
out.write_text(html, 'utf8')
print(out)
