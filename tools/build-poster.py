# 產生單檔 QR Code 海報網頁（A4 版面，螢幕上自動縮放），可直接發布或列印成 PDF。
# 用法：python3 tools/build-poster.py remimazolam <QR Code 網址> [輸出檔]
# 正式上線後，請改用後台 /admin/qr 產生（會帶入正式網址與放置地點）。
import sys, json, base64, pathlib, mimetypes, re, subprocess
root = pathlib.Path(__file__).resolve().parent.parent
mid, url = sys.argv[1], sys.argv[2]
out = pathlib.Path(sys.argv[3]) if len(sys.argv) > 3 else root / f'poster-{mid}.html'

cfg = json.loads((root/'modules'/mid/'config.json').read_text('utf8'))
strip = lambda s: re.sub(r'\*\*', '', s or '')
esc = lambda s: str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')
logo = ''
if cfg.get('logo'):
    p = root/'modules'/mid/'assets'/cfg['logo']
    logo = f"data:{mimetypes.guess_type(p.name)[0]};base64," + base64.b64encode(p.read_bytes()).decode()
font = 'data:font/woff2;base64,' + base64.b64encode((root/'public'/'fonts'/'title-kai.woff2').read_bytes()).decode()

# QR Code：用專案內附的 qrcode-generator 產生 SVG（四周留白 4 格）
svg = subprocess.run(['node', '-e', """
const qrcode = require(process.argv[1]); const q = qrcode(0, 'M'); q.addData(process.argv[2]); q.make();
const n = q.getModuleCount(), m = 4, size = n + m * 2; let d = '';
for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
process.stdout.write(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`);
""", str(root/'public'/'vendor'/'qrcode.js'), url], capture_output=True, text=True, check=True).stdout

mins = f"（約 {cfg['estimatedMinutes']} 分鐘）" if cfg.get('estimatedMinutes') else ''
html = f"""<title>QR Code 海報</title>
<style>
  :root {{ --navy:#001F62; --brand:#1565A8; --ink:#1B2733; --muted:#5B6B7D; --line:#DDE3EA; --bg:#E9EEF4; color-scheme: light; }}
  @font-face {{ font-family:"SDM Title Kai"; font-weight:700; font-display:block; src:url("{font}") format("woff2"); }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; background:var(--bg); color:var(--ink); font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif; }}
  .stage {{ padding:16px max(16px, env(safe-area-inset-left, 0px)); display:flex; justify-content:center; overflow:hidden; }}
  .fit {{ width:210mm; transform-origin:top left; }}
  .poster {{ width:210mm; height:297mm; overflow:hidden; background:#fff; box-shadow:0 4px 24px rgba(0,30,80,.15); display:flex; flex-direction:column; }}
  .p-head {{ background:var(--navy); color:#fff; padding:8mm 14mm 7mm; display:flex; align-items:center; gap:7mm; }}
  .p-head img {{ height:20mm; width:auto; flex:0 0 auto; }}
  .p-head .dept {{ font-family:"SDM Title Kai","LXGW WenKai TC","BiauKai","標楷體",serif; font-weight:700; font-size:8mm; letter-spacing:.04em; white-space:nowrap; }}
  .p-body {{ flex:1; padding:10mm 16mm 6mm; display:flex; flex-direction:column; align-items:center; text-align:center; }}
  .p-title {{ font-size:11mm; font-weight:800; line-height:1.35; margin:0 0 4mm; color:var(--navy); text-wrap:balance; }}
  .p-sub {{ font-size:5.5mm; color:var(--muted); margin:0 0 7mm; text-wrap:balance; }}
  .p-qr {{ width:100mm; height:100mm; padding:4mm; border:1.2mm solid var(--navy); border-radius:6mm; }}
  .p-qr svg {{ width:100%; height:100%; display:block; }}
  .p-scan {{ font-size:9mm; font-weight:800; margin:6mm 0 5mm; }}
  .p-steps {{ list-style:none; padding:0; margin:0; display:grid; gap:3mm; text-align:left; font-size:5.6mm; line-height:1.5; width:160mm; }}
  .p-steps li {{ display:flex; gap:4mm; align-items:baseline; }}
  .p-steps b {{ flex:0 0 9mm; height:9mm; border-radius:50%; background:var(--brand); color:#fff; display:inline-grid; place-items:center; font-size:5.5mm; }}
  .p-foot {{ border-top:1px solid var(--line); margin:0 16mm; padding:5mm 0 8mm; display:flex; justify-content:space-between; gap:6mm; font-size:4mm; color:var(--muted); }}
  .p-foot .url {{ word-break:break-all; text-align:right; }}
  @page {{ size:A4; margin:0; }}
  @media print {{ body {{ background:#fff; }} .stage {{ padding:0; display:block; }} .fit {{ transform:none !important; height:auto !important; }} .poster {{ box-shadow:none; }}
    .p-head, .p-steps b {{ -webkit-print-color-adjust:exact; print-color-adjust:exact; }} }}
</style>
<div class="stage"><div class="fit" id="fit"><div class="poster">
  <div class="p-head">{f'<img src="{logo}" alt="{esc(cfg.get("hospital", ""))}">' if logo else ''}<div class="dept">{esc(cfg.get('department', ''))} 醫病共享決策</div></div>
  <div class="p-body">
    <h1 class="p-title">{esc(strip(cfg['title']))}</h1>
    <p class="p-sub">{esc(strip(cfg.get('subtitle', '')))}</p>
    <div class="p-qr">{svg}</div>
    <div class="p-scan">請用手機相機掃描</div>
    <ol class="p-steps">
      <li><b>1</b><span>打開手機相機，對準上方 QR Code</span></li>
      <li><b>2</b><span>點選畫面出現的連結，依照說明一步一步填寫{mins}</span></li>
      <li><b>3</b><span>填完按「確認送出」，麻醉醫師或護理師會和您一起討論、做決定</span></li>
    </ol>
  </div>
  <div class="p-foot"><span>{esc(' '.join(x for x in [cfg.get('hospital'), cfg.get('department')] if x))}</span><span class="url">{esc(url)}</span></div>
</div></div></div>
<script>
  // 螢幕較窄時把 A4 海報等比例縮小，不會左右捲動
  (function () {{
    const fit = document.getElementById('fit');
    function size() {{
      const full = fit.firstElementChild.offsetWidth, avail = document.querySelector('.stage').clientWidth - 32;
      const s = Math.min(1, avail / full);
      fit.style.transform = s < 1 ? 'scale(' + s + ')' : '';
      fit.style.height = s < 1 ? (fit.firstElementChild.offsetHeight * s) + 'px' : '';
      fit.style.width = s < 1 ? (full * s) + 'px' : '';
    }}
    size(); addEventListener('resize', size);
  }})();
</script>
"""
out.write_text(html, 'utf8')
print(out)
