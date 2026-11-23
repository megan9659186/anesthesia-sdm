# 由原始 logo（淺藍底）產生深色頁首用的 logo：
# 左側蓮花標誌保留原色、只去掉外圍淺色底；右側文字轉為白色。
# 用法：python3 tools/make-white-logo.py 原始logo.png 輸出.png 標誌寬度(px)
import sys
from collections import deque
from PIL import Image
src, dst, split = sys.argv[1], sys.argv[2], int(sys.argv[3])
im = Image.open(src).convert('RGB'); W, H = im.size; px = im.load()
lum = lambda c: 0.299*c[0] + 0.587*c[1] + 0.114*c[2]
BG = px[2, 2]; bgl = lum(BG)
is_bg = lambda c: lum(c) > bgl - 25 and abs(c[2] - BG[2]) < 30
# 從四邊往內填滿，找出「標誌外圍」的底色（被圍住的白色細節不會被找到）
outside = [[False]*H for _ in range(W)]
q = deque([(x, y) for x in range(W) for y in (0, H-1)] + [(x, y) for x in (0, W-1) for y in range(H)])
while q:
    x, y = q.popleft()
    if 0 <= x < W and 0 <= y < H and not outside[x][y] and is_bg(px[x, y]):
        outside[x][y] = True; q.extend([(x+1, y), (x-1, y), (x, y+1), (x, y-1)])
out = Image.new('RGBA', (W, H)); op = out.load()
for x in range(W):
    for y in range(H):
        c = px[x, y]
        if x >= split:  # 文字：依深淺轉成白色
            a = max(0, min(255, int((bgl - 15 - lum(c)) / 110 * 255)))
            op[x, y] = (255, 255, 255, a)
        elif outside[x][y]:
            op[x, y] = (0, 0, 0, 0)
        else:
            near_out = any(0 <= x+dx < W and 0 <= y+dy < H and outside[x+dx][y+dy] for dx in (-1, 0, 1) for dy in (-1, 0, 1))
            if near_out:  # 邊緣反鋸齒：依與底色的差距給透明度，並還原顏色
                a = max(0.0, min(1.0, (bgl - lum(c)) / max(1, bgl - 60)))
                if a < 0.08: op[x, y] = (0, 0, 0, 0); continue
                rgb = tuple(max(0, min(255, int((c[i] - (1-a)*BG[i]) / a))) for i in range(3))
                op[x, y] = rgb + (int(a*255),)
            else:
                op[x, y] = c + (255,)
out.crop(out.getbbox()).save(dst)
