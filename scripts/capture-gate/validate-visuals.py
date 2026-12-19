"""Sanity-check the native compositor evidence without editing any screenshot."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

THEMES = ("light", "dark")
FRAMES = ("01-popup-ready", "02-popup-saved", "03-welcome-preview", "04-welcome-history",
          "05-welcome-privacy", "06-welcome-launch", "07-overview", "08-storage")
DISPLAY = (1440, 1080)


def validate(root, sha):
    output, errors, pixels = {}, [], {}
    for theme in THEMES:
        seen = {}
        for frame in FRAMES:
            filename = f"{theme}/{frame}.png"
            try:
                with Image.open(root / filename) as original:
                    if original.format != "PNG" or original.size != DISPLAY:
                        raise ValueError("wrong image format or compositor dimensions")
                    rgb = original.convert("RGB")
                digest = hashlib.sha256(rgb.tobytes()).hexdigest()
                if digest in seen:
                    raise ValueError(f"pixel-identical to {seen[digest]}")
                seen[digest] = filename
                box = (820, 36, 1330, 735) if frame.startswith(("01-", "02-")) else (224, 160, 1216, 900)
                roi = rgb.crop(box).resize((192, 144), Image.Resampling.BOX)
                spread = round(ImageStat.Stat(roi.convert("L")).stddev[0], 2)
                if spread < 3:
                    raise ValueError("flat or blank product region")
                pixels[(theme, frame)] = roi
                output[filename] = {"width": DISPLAY[0], "height": DISPLAY[1],
                                    "pixel_sha256": digest, "luminance_sd": spread}
            except (OSError, ValueError) as error:
                errors.append(f"{filename}: {error}")
    themes = {}
    for frame in FRAMES:
        if all((theme, frame) in pixels for theme in THEMES):
            diff = ImageChops.difference(pixels[("light", frame)], pixels[("dark", frame)])
            themes[frame] = round(sum(ImageStat.Stat(diff).mean) / 3, 2)
            if themes[frame] < 2:
                errors.append(f"{frame}: light/dark images barely differ")
    return {"schema": 1, "checkout_sha": sha, "lane": "linux-x11",
            "status": "fail" if errors else "pass", "expected_frames": 16,
            "validated_frames": len(output), "frames": output, "theme_rgb_delta": themes,
            "failures": errors, "not_measured": ["physical hardware", "Windows-native input", "WCAG conformance"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--sha", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.sha):
        parser.error("expected full checked-out commit SHA")
    args.root.mkdir(parents=True, exist_ok=True)
    report = validate(args.root, args.sha)
    (args.root / "visual-validation.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    for failure in report["failures"]:
        print(failure)
    return int(report["status"] != "pass")


if __name__ == "__main__":
    raise SystemExit(main())
