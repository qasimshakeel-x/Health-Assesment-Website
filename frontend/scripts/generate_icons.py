r"""Generate VitaLens PWA icons (PNG) with Pillow.

Run: .venv\Scripts\python.exe frontend\scripts\generate_icons.py
Outputs frontend/public/icons/{icon-192.png,icon-512.png,icon-maskable-512.png,apple-touch-icon.png}
"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "public" / "icons"
OUT.mkdir(parents=True, exist_ok=True)


def lerp(a, b, t):
    return int(a + (b - a) * t)


def gradient(size):
    img = Image.new("RGB", (size, size))
    px = img.load()
    top = (46, 125, 50)     # #2E7D32
    bottom = (102, 187, 106)  # #66BB6A
    for y in range(size):
        t = y / max(size - 1, 1)
        row = tuple(lerp(top[i], bottom[i], t) for i in range(3))
        for x in range(size):
            px[x, y] = row
    return img


def heart_points(cx, cy, scale):
    import math
    pts = []
    for i in range(240):
        t = 2 * math.pi * i / 240
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        pts.append((cx + x * scale, cy - y * scale))
    return pts


def make_icon(size, maskable=False, filename="icon.png"):
    img = gradient(size).convert("RGBA")
    # Maskable icons must fill the full square (OS applies its own shape mask).
    if not maskable:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=255)
        img.putalpha(mask)

    d = ImageDraw.Draw(img)
    cx, cy = size / 2, size * (0.50 if maskable else 0.48)
    scale = size * (0.019 if maskable else 0.022)
    d.polygon(heart_points(cx, cy, scale), fill=(255, 255, 255, 255))

    # ECG pulse line across the heart for "health intelligence" branding.
    w = max(2, int(size * 0.012))
    pulse = [
        (cx - 11 * scale, cy + 1 * scale),
        (cx - 6 * scale, cy + 1 * scale),
        (cx - 3.5 * scale, cy - 4.5 * scale),
        (cx - 0.5 * scale, cy + 5.0 * scale),
        (cx + 2.5 * scale, cy - 2.0 * scale),
        (cx + 5.0 * scale, cy + 1 * scale),
        (cx + 11 * scale, cy + 1 * scale),
    ]
    d.line(pulse, fill=(46, 125, 50, 255), width=w, joint="curve")
    img.save(OUT / filename, "PNG", optimize=True)
    print(f"wrote {OUT / filename}")


if __name__ == "__main__":
    make_icon(192, filename="icon-192.png")
    make_icon(512, filename="icon-512.png")
    make_icon(512, maskable=True, filename="icon-maskable-512.png")
    make_icon(180, filename="apple-touch-icon.png")
