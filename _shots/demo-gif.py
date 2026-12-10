"""把 _shots/demo 的 screencast 帧裁成 docs/demo.gif。"""
import glob
import json
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEMO = os.path.join(ROOT, "_shots", "demo")
box = json.load(open(os.path.join(DEMO, "crop.json"), encoding="utf-8"))
files = sorted(glob.glob(os.path.join(DEMO, "frames", "*.png")))
target_w = int(sys.argv[1]) if len(sys.argv) > 1 else 244
colors = int(sys.argv[2]) if len(sys.argv) > 2 else 96
step = int(sys.argv[3]) if len(sys.argv) > 3 else 1

pick = files[::step]
crop = (box["left"], box["top"], box["left"] + box["width"], box["top"] + box["height"])

# 开头那几帧只有一颗圆点和左侧那行被裁掉的「大雪 · 距冬至…」，
# 直接从那颗点开始鼓成卡片的那一帧起录，免得开屏对着一块黑。
def card_bright(f):
    probe = Image.open(f).convert("L").crop((crop[0] + 90, crop[1] + 90, crop[0] + 150, crop[1] + 150))
    return sum(probe.tobytes()) / (probe.width * probe.height)

lead = 0
while lead < len(pick) - 12 and card_bright(pick[lead]) < 20:
    lead += 1
pick = pick[lead:]
print("dropped", lead, "leading frames before the card inflates")
width = target_w
height = round(crop[3] - crop[1]) * width // round(crop[2] - crop[0])

frames = []
for f in pick:
    im = Image.open(f).convert("RGB").crop(crop).resize((width, height), Image.LANCZOS)
    frames.append(im.convert("P", palette=Image.ADAPTIVE, colors=colors))

out = os.path.join(ROOT, "docs", "demo.gif")
duration = int(round(4200 / max(1, len(pick))))
frames[0].save(out, save_all=True, append_images=frames[1:], duration=duration, loop=0, optimize=True, disposal=2)
print("gif", len(pick), "frames", width, "x", height, "per-frame", duration, "ms ->",
      os.path.getsize(out), "bytes")

sheet = Image.new("RGB", (width * 3, height * 2), (12, 13, 18))
for i, idx in enumerate([0, len(pick) // 5, 2 * len(pick) // 5, 3 * len(pick) // 5, 4 * len(pick) // 5, len(pick) - 1]):
    tile = Image.open(pick[idx]).convert("RGB").crop(crop).resize((width, height), Image.LANCZOS)
    sheet.paste(tile, ((i % 3) * width, (i // 3) * height))
sheet.save(os.path.join(DEMO, "sheet.png"))
print("sheet written")
