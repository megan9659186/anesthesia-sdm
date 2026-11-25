# 產生單一 HTML 預覽檔（不需伺服器，送出不會存檔）：python3 tools/build-preview.py remimazolam
import sys, json, base64, pathlib, mimetypes
root = pathlib.Path(__file__).resolve().parent.parent
mid = sys.argv[1] if len(sys.argv) > 1 else 'remimazolam'
cfg = json.loads((root/'modules'/mid/'config.json').read_text('utf8')); cfg['id'] = mid
if cfg.get('logo'):
    p = root/'modules'/mid/'assets'/cfg['logo']
    cfg['logo'] = f"data:{mimetypes.guess_type(p.name)[0]};base64," + base64.b64encode(p.read_bytes()).decode()
html = (root/'public'/'sdm.html').read_text('utf8')
css = (root/'public'/'sdm.css').read_text('utf8')
# 頁首楷書字型改為內嵌，預覽檔單獨開啟也能顯示
font_b64 = base64.b64encode((root/'public'/'fonts'/'title-kai.woff2').read_bytes()).decode()
css = css.replace('/static/fonts/title-kai.woff2', 'data:font/woff2;base64,' + font_b64)

js = (root/'public'/'sdm.js').read_text('utf8')
shim = """
window.SDM_MODULE_ID = %s;
const __CFG = %s;
// 滿意度：#survey-preview 進入滿意度頁（預覽不存檔）
window.SDM_SURVEY_URL = id => '#survey-' + id;
{ const m = location.hash.match(/^#survey-([\\w-]+)$/); if (m) window.SDM_SURVEY_ID = m[1]; }
window.addEventListener('hashchange', () => location.reload());
// 預覽：送出 15 秒後假裝「醫護已討論完」，示範滿意度按鈕自動出現
const __sent = () => { try { return Number(sessionStorage.getItem('sdm:preview:sent')) || 0; } catch (e) { return 0; } };
window.fetch = async (url, opt) => {
  const ok = (b, s=200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
  url = String(url);
  if (url.startsWith('/api/modules/')) return ok(__CFG);
  if (url === '/api/responses') { try { sessionStorage.setItem('sdm:preview:sent', Date.now()); } catch (e) {} console.log('預覽模式，送出資料：', JSON.parse(opt.body)); return ok({ ok: true, receipt: '預覽-0000', id: 'preview' }, 201); }
  if (url.startsWith('/api/survey/')) return (opt && opt.method === 'POST') ? ok({ ok: true }, 201) : ok({ module_id: __CFG.id, receipt: '預覽-0000', done: false, discussed: !__sent() || Date.now() - __sent() > 15000 });
  return ok({ error: 'preview' }, 404);
};
""" % (json.dumps(mid), json.dumps(cfg, ensure_ascii=False))
html = html.replace('<link rel="stylesheet" href="/static/sdm.css">', f'<style>{css}</style>')
html = html.replace('<script src="/static/sdm.js"></script>', f'<script>{shim}</script><script>{js}</script>')
html = html.replace('<div class="draft-banner" id="draft" hidden>', '<div class="draft-banner" style="background:#E3F0FB;color:#1565A8">預覽模式：送出不會存檔</div><div class="draft-banner" id="draft" hidden>')
out = root/f'preview-{mid}.html'
out.write_text(html, 'utf8'); print(out)
