# 產生單一 HTML 預覽檔（不需伺服器，送出不會存檔）：python3 tools/build-preview.py remimazolam
# 只要滿意度問卷（打開就是問卷）：python3 tools/build-preview.py remimazolam --survey  → preview-<主題>-survey.html
import sys, json, base64, pathlib, mimetypes
root = pathlib.Path(__file__).resolve().parent.parent
args = [a for a in sys.argv[1:] if not a.startswith('--')]
SURVEY_ONLY = '--survey' in sys.argv
mid = args[0] if args else 'remimazolam'
cfg = json.loads((root/'modules'/mid/'config.json').read_text('utf8')); cfg['id'] = mid
if cfg.get('logo'):
    p = root/'modules'/mid/'assets'/cfg['logo']
    cfg['logo'] = f"data:{mimetypes.guess_type(p.name)[0]};base64," + base64.b64encode(p.read_bytes()).decode()
html = (root/'public'/'sdm.html').read_text('utf8')
css = (root/'public'/'sdm.css').read_text('utf8')
# 頁首楷書字型改為內嵌，預覽檔單獨開啟也能顯示
font_b64 = base64.b64encode((root/'public'/'fonts'/'title-kai.woff2').read_bytes()).decode()
css = css.replace('/static/fonts/title-kai.woff2', 'data:font/woff2;base64,' + font_b64)

js = (root/'public'/'vendor'/'qrcode.js').read_text('utf8') + '\n' + (root/'public'/'sdm.js').read_text('utf8')
shim = """
window.SDM_MODULE_ID = %s;
const __CFG = %s;
// 滿意度：#survey-preview 進入滿意度頁、#slip-preview 問卷 QR Code 單張（預覽不存檔）
window.SDM_SURVEY_URL = id => '#survey-' + id;
{ const m = location.hash.match(/^#(survey|slip)-([\\w-]+)$/); if (m) { window.SDM_SURVEY_ID = m[2]; if (m[1] === 'slip') window.SDM_SLIP = true; } else if (%s) window.SDM_SURVEY_ID = 'preview'; }
window.addEventListener('hashchange', () => location.reload());
const __d = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
window.fetch = async (url, opt) => {
  const ok = (b, s=200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
  url = String(url);
  if (url.startsWith('/api/modules/')) return ok(__CFG);
  if (url === '/api/responses') { console.log('預覽模式，送出資料：', JSON.parse(opt.body)); return ok({ ok: true, receipt: '預覽-0000', id: 'preview' }, 201); }
  if (url.startsWith('/api/survey/')) return (opt && opt.method === 'POST') ? ok({ ok: true }, 201) : ok({ module_id: __CFG.id, receipt: '預覽-0000', done: false, followUp: __CFG.survey && __CFG.survey.followUpDays != null ? { date: __d(0), deadline: __d(__CFG.survey.followUpDays) } : null, expired: false });
  return ok({ error: 'preview' }, 404);
};
""" % (json.dumps(mid), json.dumps(cfg, ensure_ascii=False), 'true' if SURVEY_ONLY else 'false')
html = html.replace('<link rel="stylesheet" href="/static/sdm.css">', f'<style>{css}</style>')
html = html.replace('<script src="/static/sdm.js"></script>', f'<script>{shim}</script><script>{js}</script>')
html = html.replace('<div class="draft-banner" id="draft" hidden>', '<div class="draft-banner" style="background:#E3F0FB;color:#1565A8">預覽模式：送出不會存檔</div><div class="draft-banner" id="draft" hidden>')
out = root/f'preview-{mid}{"-survey" if SURVEY_ONLY else ""}.html'
out.write_text(html, 'utf8'); print(out)
