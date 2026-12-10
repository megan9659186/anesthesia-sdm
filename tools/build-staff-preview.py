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
md = lambda n: (datetime.now(timezone(timedelta(hours=8))) + timedelta(days=n)).strftime('%Y-%m-%d')
def ans(age, screen, result, extra=None):
    d = { 'basic': { 'consent': True, **age }, 'screen': screen, 'result': result }
    d.update(extra or {})
    return d
samples = [
  { 'id': 'demo1', 'receipt': '範例-A7K2', 'module_id': mid, 'created_at': iso(0.2), 'viewed_at': None, 'viewed_by': None, 'discussed_at': None, 'discussed_by': None, 'survey_at': None, 'decision': None,
    'answers': ans({ 'name': '範例病人甲', 'idLast4': '6789', 'age': 72, 'sex': 'F', 'height': 155, 'weight': 58, 'examDate': md(0) },
                   { 'age65': 'yes', 'adult': 'yes', 'exam': 'both', 'heart': 'yes', 'htn': 'yes', 'bmi': 'no', 'liverKidney': 'no', 'allergy': 'no', 'mg': 'no' },
                   { 'suitable': True, 'excluded': False, 'option': 'remimazolam', 'risk': ['age65', 'heart', 'htn'], 'prefer': [], 'exclude': [], 'costConcern': False },
                   { }) },
  { 'id': 'demo2', 'receipt': '範例-Q9M4', 'module_id': mid, 'created_at': iso(3), 'viewed_at': iso(2.5), 'viewed_by': 'nurse01', 'discussed_at': None, 'discussed_by': None, 'survey_at': None, 'decision': None,
    'answers': ans({ 'name': '範例病人乙', 'idLast4': '1234', 'age': 45, 'sex': 'M', 'height': 172, 'weight': 'unknown', 'examDate': md(1) },
                   { 'age65': 'no', 'adult': 'yes', 'exam': 'colon', 'heart': 'no', 'htn': 'no', 'bmi': 'unknown', 'liverKidney': 'yes', 'allergy': 'no', 'mg': 'no' },
                   { 'suitable': False, 'excluded': True, 'option': 'traditional', 'risk': [], 'prefer': [], 'exclude': ['liverKidney'], 'costConcern': False }) },
  { 'id': 'demo3', 'receipt': '範例-H3T8', 'module_id': mid, 'created_at': iso(26), 'viewed_at': iso(25), 'viewed_by': 'drwang', 'discussed_at': iso(24), 'discussed_by': 'drwang', 'survey_at': iso(23.5), 'decision': 'remimazolam',
    'answers': ans({ 'name': '範例病人丙', 'idLast4': '5550', 'age': 66, 'sex': 'M', 'height': 165, 'weight': 88, 'examDate': md(-1) },
                   { 'age65': 'yes', 'adult': 'yes', 'exam': 'egd', 'heart': 'no', 'htn': 'no', 'bmi': 'yes', 'liverKidney': 'no', 'allergy': 'no', 'mg': 'no' },
                   { 'suitable': True, 'excluded': False, 'option': 'remimazolam', 'risk': ['age65', 'bmi'], 'prefer': [], 'exclude': [], 'costConcern': False },
                   { 'decision': { 'choice': 'remimazolam', 'readiness': { 'sure1': 'yes', 'sure2': 'yes', 'sure3': 'yes', 'sure4': 'yes' } }, 'discussion': { 'role': 'nurse', 'with': ['patient', 'family'] },
                     'satisfaction': { 'easy': 5, 'understand': 4, 'time': 4, 'q1': 'yes', 'q2': 'yes', 'helpful': 5, 'anxietyBefore': 4, 'anxietyAfter': 2, 'overall': 5, 'who': 'self' },
                     'surveyComment': { 'comment': '一題一題很好按，字很大看得清楚。' } }) },
]
# SGLT2 抑制劑主題的範例病人
if mid == 'sglt2i':
    R = lambda outcome, reasons, flag=False, option=None: { 'outcome': outcome, 'suitable': flag, 'excluded': False, 'option': option, 'risk': [], 'prefer': [], 'exclude': [], 'reasons': reasons, 'costConcern': False }
    samples = [
      { 'id': 'demo1', 'receipt': '範例-A7K2', 'module_id': mid, 'created_at': iso(0.2), 'viewed_at': None, 'viewed_by': None, 'discussed_at': None, 'discussed_by': None, 'survey_at': None, 'decision': None,
        'answers': ans({ 'name': '範例病人甲', 'idLast4': '6789', 'age': 68, 'sex': 'M', 'examDate': md(1) },
                       { 'drug': 'dapa', 'surgery': 'cardiac', 'dm': 't2', 'hf': 'no', 'ckd': 'no', 'diet': 'no', 'insulin': 'yes', 'a1c': 'yes', 'days3': 'no', 'days4': 'no' },
                       R('stopLate', ['dm', 'surgery', 'hf', 'ckd', 'days3'], True, 'stop')) },
      { 'id': 'demo2', 'receipt': '範例-Q9M4', 'module_id': mid, 'created_at': iso(3), 'viewed_at': iso(2.5), 'viewed_by': 'nurse01', 'discussed_at': None, 'discussed_by': None, 'survey_at': None, 'decision': None,
        'answers': ans({ 'name': '範例病人乙', 'idLast4': '1234', 'age': 59, 'sex': 'F', 'examDate': md(7) },
                       { 'drug': 'empa', 'surgery': 'major', 'dm': 't2', 'hf': 'no', 'ckd': 'no', 'diet': 'no', 'longFast': 'no', 'insulin': 'no', 'a1c': 'no', 'days3': 'yes', 'days4': 'yes' },
                       R('discussContinue', ['dm', 'surgery', 'hf', 'ckd'], True, 'continue')) },
      { 'id': 'demo4', 'receipt': '範例-W2P6', 'module_id': mid, 'created_at': iso(5), 'viewed_at': None, 'viewed_by': None, 'discussed_at': None, 'discussed_by': None, 'survey_at': None, 'decision': None,
        'answers': ans({ 'name': '範例病人丁', 'idLast4': '4321', 'age': 74, 'sex': 'M', 'examDate': md(3) },
                       { 'drug': 'dapa', 'surgery': 'major', 'dm': 'none', 'diet': 'no', 'longFast': 'no', 'days3': 'yes', 'days4': 'no' },
                       R('continue', ['dm', 'surgery'], False, 'continue')) },
      { 'id': 'demo3', 'receipt': '範例-H3T8', 'module_id': mid, 'created_at': iso(26), 'viewed_at': iso(25), 'viewed_by': 'drwang', 'discussed_at': iso(24), 'discussed_by': 'drwang', 'survey_at': iso(23.5), 'decision': None,
        'answers': ans({ 'name': '範例病人丙', 'idLast4': '5550', 'age': 66, 'sex': 'F', 'examDate': md(-1) },
                       { 'drug': 'empa', 'surgery': 'cardiac', 'dm': 't2', 'hf': 'yes', 'ckd': 'no', 'diet': 'no', 'insulin': 'no', 'a1c': 'no', 'days3': 'yes', 'days4': 'yes' },
                       R('continueHeartKidney', ['dm', 'surgery', 'hf'], False, 'continue'),
                       { 'discussion': { 'role': 'anesthesiologist', 'with': ['patient', 'family'], 'plan': 'continue', 'monitor': ['intraop', 'postop', 'bmp2', 'dexIns', 'edu'] },
                         'satisfaction': { 'easy': 5, 'understand': 4, 'time': 5, 'q1': 'no', 'q2': 'yes', 'helpful': 5, 'anxietyBefore': 4, 'anxietyAfter': 2, 'overall': 5, 'who': 'self' },
                         'surveyComment': { 'comment': '原本以為一定要停藥，現在比較清楚了。' } }) },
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
  if (url.startsWith('/api/survey/')) return (opt.method === 'POST') ? __ok({ ok: true }, 201) : __ok({ module_id: __CFG.id, receipt: '範例', done: false, discussed: true });
  const m = url.match(/^\\/api\\/staff\\/responses\\/(.+)$/);
  if (m && (opt.method || 'GET') === 'GET') { const r = __ROWS.find(r => r.id === m[1]); if (r.viewed_at === null) { r.viewed_at = new Date().toISOString(); r.viewed_by = '預覽帳號'; } return __ok(JSON.parse(JSON.stringify(r))); }
  if (m) return __ok({ ok: true });
  return __ok({ error: 'preview' }, 404);
};
// 以 #case-<id> 切換「病人清單」與「討論頁」
const __case = (location.hash.match(/^#case-(\\w+)$/) || [])[1];
const __survey = (location.hash.match(/^#survey-(\\w+)$/) || [])[1];
window.SDM_NO_QR = true;
window.SDM_SURVEY_URL = id => '#survey-' + id;
if (__survey) window.SDM_SURVEY_ID = __survey;
const __add = (tag, text) => { const el = document.createElement(tag); el.textContent = text; document.head.appendChild(el); return el; };
const __banner = '<div style="background:#FFF3D6;color:#8A5A00;text-align:center;padding:6px 16px;font:15px/1.5 system-ui,sans-serif">預覽模式：病人都是範例資料，按「儲存」不會存檔</div>';
if (__case || __survey) {
  if (__case) window.SDM_STAFF_ID = __case;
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
