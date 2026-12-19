"""Combine verified native and extension-page screenshots; do not fabricate missing frames."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

root = Path(sys.argv[1])
labels = (
    "01-popup-ready", "02-popup-saved", "03-welcome-preview", "04-welcome-history",
    "05-welcome-privacy", "06-welcome-launch", "07-overview", "08-storage",
)
canvas = Image.new("RGB", (1440, 8 * 530 + 60), "#181816")
pen = ImageDraw.Draw(canvas)
for column, theme in enumerate(("light", "dark")):
    x = 18 + column * 718
    pen.text((x, 21), "EARLIER / NATIVE PRODUCT REVIEW / " + theme.upper(), fill="#F7F1E5")
    for row, label in enumerate(labels):
        y = 54 + row * 530
        pen.text((x, y), label.upper(), fill="#F0783C")
        with Image.open(root / theme / (label + ".png")) as source:
            product = source.convert("RGB")
            if label.startswith(("01-", "02-")):
                # The originals preserve the whole test display. The sheet
                # zooms the pinned toolbar region so the 360 px UI is legible.
                product = product.crop((820, 36, 1330, 735))
            product.thumbnail((690, 495), Image.Resampling.LANCZOS)
            canvas.paste(product, (x, y + 20))
canvas.save(root / "earlier-contact-sheet.png", optimize=True)
