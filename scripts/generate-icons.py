#!/usr/bin/env python3
"""Generate clean iOS-style rounded app icons for Hold 2x Speed."""
import os
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "safari-extension", "icons")
os.makedirs(OUT_DIR, exist_ok=True)

SIZES = [48, 96, 128, 256, 512]


def load_font(size):
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def render_icon(size):
    # Render at 4x resolution for crisp anti-aliasing
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded square background with subtle dark blue-charcoal gradient feel
    radius = int(s * 0.22)
    draw.rounded_rectangle(
        [(0, 0), (s - 1, s - 1)],
        radius=radius,
        fill=(18, 22, 34, 255),
    )

    # Subtle accent highlight on right-middle (echoes the touch zone!)
    zone_x0 = int(s * 0.66)
    zone_x1 = int(s * 0.94)
    zone_y0 = int(s * 0.25)
    zone_y1 = int(s * 0.75)
    draw.rounded_rectangle(
        [(zone_x0, zone_y0), (zone_x1, zone_y1)],
        radius=int(s * 0.06),
        fill=(10, 132, 255, 65),
        outline=(10, 132, 255, 190),
        width=max(2, s // 64),
    )

    # Fast-forward double triangles (▸▸) on the right accent
    tri_h = int(s * 0.14)
    tri_w = int(s * 0.085)
    cy = s // 2
    t1_x = int(s * 0.71)
    t2_x = int(s * 0.80)
    for tx in (t1_x, t2_x):
        draw.polygon(
            [(tx, cy - tri_h // 2), (tx + tri_w, cy), (tx, cy + tri_h // 2)],
            fill=(124, 192, 255, 255),
        )

    # Crisp "2x" label on the left-center
    font = load_font(int(s * 0.42))
    text = "2×"
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    tx = int(s * 0.36 - tw / 2) - bbox[0]
    ty = int(s * 0.50 - th / 2) - bbox[1]
    draw.text((tx, ty), text, font=font, fill=(255, 255, 255, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main():
    for size in SIZES:
        icon = render_icon(size)
        out_path = os.path.join(OUT_DIR, f"icon-{size}.png")
        icon.save(out_path, "PNG")
        print(f"Generated {out_path}")


if __name__ == "__main__":
    main()
