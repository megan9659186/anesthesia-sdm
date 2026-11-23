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
window.fetch = async (url, opt) => {
  const ok = (b, s=200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
  if (String(url).startsWith('/api/modules/')) return ok(__CFG);
  if (url === '/api/responses') { console.log('預覽模式，送出資料：', JSON.parse(opt.body)); return ok({ ok: true, receipt: '預覽-0000' }, 201); }
  return ok({ error: 'preview' }, 404);
};
""" % (json.dumps(mid), json.dumps(cfg, ensure_ascii=False))
html = html.replace('<link rel="stylesheet" href="/static/sdm.css">', f'<style>{css}</style>')
html = html.replace('<script src="/static/sdm.js"></script>', f'<script>{shim}</script><script>{js}</script>')
html = html.replace('<div class="draft-banner" id="draft" hidden>', '<div class="draft-banner" style="background:#E3F0FB;color:#1565A8">預覽模式：送出不會存檔</div><div class="draft-banner" id="draft" hidden>')
out = root/f'preview-{mid}.html'
out.write_text(html, 'utf8'); print(out)
