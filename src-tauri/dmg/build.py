"""Build the Mac installer without Finder automation, which Tauri skips in CI."""

import json
import sys
from pathlib import Path

from dmgbuild import build_dmg


root = Path(__file__).resolve().parents[1]
config = json.loads((root / "tauri.conf.json").read_text(encoding="utf-8"))
layout = config["bundle"]["macOS"]["dmg"]
size = layout["windowSize"]
app, output = map(Path, sys.argv[1:])


def position(key):
    return layout[key]["x"], layout[key]["y"]


output.parent.mkdir(parents=True, exist_ok=True)
build_dmg(
    str(output),
    config["productName"],
    settings={
        "files": [str(app)],
        "symlinks": {"Applications": "/Applications"},
        "icon": str(app / "Contents/Resources/icon.icns"),
        "background": str(root / layout["background"]),
        "window_rect": ((220, 180), (size["width"], size["height"])),
        "icon_size": 128,
        "text_size": 15,
        "icon_locations": {
            app.name: position("appPosition"),
            "Applications": position("applicationFolderPosition"),
        },
    },
)
