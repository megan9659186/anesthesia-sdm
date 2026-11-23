# 產生「醫護討論頁」單檔預覽（範例病人、不需伺服器、儲存不會存檔）
# 用法：python3 tools/build-staff-preview.py remimazolam [輸出檔]
import sys, json, base64, pathlib, mimetypes, re
root = pathlib.Path(__file__).resolve().parent.parent
mid = sys.argv[1] if len(sys.argv) > 1 else 'remimazolam'
out = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else root / f'staff-preview-{mid}.html'

cfg = json.loads((root/'modules'/mid/'config.json').read_text('utf8')); cfg['id'] = mid
if cfg.get('logo'):
    p = root/'modules'/mid/'assets'/cfg['logo']
    cfg['logo'] = f"data:{mimetypes.guess_type(p.name)[0]};base64," + base64.b64encode(p.read_bytes()).decode()

def body_and_style(name):
    h = (root/'public'/name).read_text('utf8')
    style = ''.join(re.findall(r'<style>(.*?)</style>', h, re.S))
    body = re.search(r'<body>(.*)</body>', h, re.S).group(1)
    body = re.sub(r'<script[^>]*></script>', '', body)
    return body, style

staff_body, staff_css = body_and_style('staff.html')
sdm_body, _ = body_and_style('sdm.html')
sdm_css = (root/'public'/'sdm.css').read_text('utf8')
# 頁首楷書字型改為內嵌，預覽檔單獨開啟也能顯示
font_b64 = base64.b64encode((root/'public'/'fonts'/'title-kai.woff2').read_bytes()).decode()
sdm_css = sdm_css.replace('/static/fonts/title-kai.woff2', 'data:font/woff2;base64,' + font_b64)

staff_js = (root/'public'/'staff.js').read_text('utf8')
sdm_js = (root/'public'/'sdm.js').read_text('utf8')

# 範例病人（假資料）
from datetime import datetime, timedelta, timezone
now = datetime.now(timezone.utc)
iso = lambda h: (now - timedelta(hours=h)).isoformat()
samples = [
  { 'id': 'demo1', 'receipt': '範例-A7K2', 'module_id': mid, 'created_at': iso(1), 'discussed_at': None, 'discussed_by': None, 'decision': None,
    'answers': { 'basic': { 'consent': True, 'name': '範例病人甲', 'idLast4': '6789', 'age': 72, 'sex': 'F', 'relation': 'family', 'patientType': 'opd', 'examDate': '12/5', 'examTime': 'am',
                            'education': 'elementary', 'prevAnesthesia': 'no', 'anesthesiologist': '' },
                 'risk': { 'checked': ['age65', 'cv', 'osa', 'female', 'anxious'] },
                 'evaluation': { 'e1': 4, 'e2': 4, 'e3': 5, 'e4': 4, 'anxietyBefore': 4, 'anxietyAfter': 3,
                                 'question': '我媽媽有在吃抗凝血劑，檢查前需要停藥嗎？自費 1,800 元可以刷卡嗎？' } } },
  { 'id': 'demo2', 'receipt': '範例-Q9M4', 'module_id': mid, 'created_at': iso(3), 'discussed_at': None, 'discussed_by': None, 'decision': None,
    'answers': { 'basic': { 'consent': True, 'name': '範例病人乙', 'idLast4': '1234', 'age': 45, 'sex': 'M', 'relation': 'self', 'patientType': 'opd', 'examDate': '12/6', 'examTime': 'pm' },
                 'risk': { 'checked': ['nonSmoker'] },
                 'evaluation': { 'e1': 3, 'e2': 3, 'e3': 3, 'e4': 3, 'anxietyBefore': 2, 'anxietyAfter': 2 } } },
  { 'id': 'demo3', 'receipt': '範例-H3T8', 'module_id': mid, 'created_at': iso(26), 'discussed_at': iso(24), 'discussed_by': 'drwang', 'decision': 'remimazolam',
    'answers': { 'basic': { 'consent': True, 'name': '範例病人丙', 'idLast4': '5550', 'age': 66, 'sex': 'M', 'relation': 'self', 'patientType': 'ipd', 'examDate': '11/24', 'examTime': 'am' },
                 'risk': { 'checked': ['age65', 'chronic', 'cv'] },
                 'decision': { 'choice': 'remimazolam', 'readiness': { 'sure1': 'yes', 'sure2': 'yes', 'sure3': 'yes', 'sure4': 'yes' } } } },
]
mods = [{ 'id': mid, 'title': cfg['title'], 'subtitle': cfg.get('subtitle'), 'icon': cfg.get('icon') }]

shim = """
const __CFG = %s, __MODS = %s, __ROWS = %s;
const __ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
window.fetch = async (url, opt = {}) => {
  url = String(url);
  if (url === '/api/staff/me') return __ok({ user: '預覽帳號', admin: false });
  if (url === '/api/modules') return __ok(__MODS);
  if (url.startsWith('/api/modules/')) return __ok(__CFG);
  if (url.startsWith('/api/staff/list')) return __ok(__ROWS);
  const m = url.match(/^\\/api\\/staff\\/responses\\/(.+)$/);
  if (m && (opt.method || 'GET') === 'GET') return __ok(JSON.parse(JSON.stringify(__ROWS.find(r => r.id === m[1]))));
  if (m) return __ok({ ok: true });
  return __ok({ error: 'preview' }, 404);
};
// 以 #case-<id> 切換「病人清單」與「討論頁」
const __case = (location.hash.match(/^#case-(\\w+)$/) || [])[1];
const __add = (tag, text) => { const el = document.createElement(tag); el.textContent = text; document.head.appendChild(el); return el; };
const __banner = '<div style="background:#FFF3D6;color:#8A5A00;text-align:center;padding:6px 16px;font:15px/1.5 system-ui,sans-serif">預覽模式：病人都是範例資料，按「儲存」不會存檔</div>';
if (__case) {
  window.SDM_STAFF_ID = __case;
  __add('style', %s);
  document.body.innerHTML = __banner + %s;
  const s = document.createElement('script'); s.textContent = %s; document.body.appendChild(s);
} else {
  __add('style', %s);
  document.body.innerHTML = __banner + %s;
  const s = document.createElement('script'); s.textContent = %s; document.body.appendChild(s);
}
document.addEventListener('click', e => {
  const a = e.target.closest('a'); if (!a) return;
  const href = a.getAttribute('href') || '';
  const m = href.match(/^\\/staff\\/r\\/(\\w+)/);
  if (m) { e.preventDefault(); location.hash = 'case-' + m[1]; }
  else if (href === '/staff') { e.preventDefault(); location.hash = 'list'; }
  else if (href === '/admin') { e.preventDefault(); }
});
window.addEventListener('hashchange', () => location.reload());
""" % tuple(json.dumps(x, ensure_ascii=False) for x in [cfg, mods, samples, sdm_css, sdm_body, sdm_js, staff_css, staff_body, staff_js])

html = '<title>SDM 醫護討論預覽</title>\n<meta charset="utf-8">\n<script>\n' + shim + '\n</script>\n'
out.write_text(html, 'utf8')
print(out)
