# 產生頁首標題用的楷書字型子集（霞鶩文楷 TC，SIL Open Font License 1.1）
# 只包含標題用到的字，檔案很小；放在網站裡，院內網路連不到外面也能正常顯示。
# 修改 config 的 department（部門名稱）後，重新執行：python3 tools/make-title-font.py
import json, pathlib, re, urllib.parse, urllib.request

root = pathlib.Path(__file__).resolve().parent.parent
chars = set('醫病共享決策醫護討論')
for cfg in (root / 'modules').glob('*/config.json'):
    chars |= set(json.loads(cfg.read_text('utf8')).get('department', ''))
text = ''.join(sorted(c for c in chars if not c.isspace()))

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'
css_url = 'https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC:wght@700&text=' + urllib.parse.quote(text)
css = urllib.request.urlopen(urllib.request.Request(css_url, headers={'User-Agent': UA})).read().decode()
font_url = re.search(r'src:\s*url\(([^)]+)\)', css).group(1)
data = urllib.request.urlopen(urllib.request.Request(font_url, headers={'User-Agent': UA})).read()

out = root / 'public' / 'fonts' / 'title-kai.woff2'
out.parent.mkdir(parents=True, exist_ok=True)
out.write_bytes(data)
print(f'{out}  {len(data)} bytes  字：{text}')
