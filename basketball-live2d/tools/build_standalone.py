#!/usr/bin/env python3
"""
Bundle index.html + styles.css + src/*.js + layers/*.png into a single
self-contained offline HTML file (`standalone.html`) that works directly
via double-click (`file://`) without any local server or CORS issues.
"""
import base64
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read_text(rel_path: str) -> str:
    with open(os.path.join(ROOT, rel_path), "r", encoding="utf-8") as f:
        return f.read()


def strip_es_module_syntax(js: str) -> str:
    # Remove import statements
    js = re.sub(r"^\s*import\s+.*?;?\s*$", "", js, flags=re.MULTILINE)
    # Replace `export class/function/const` with plain declarations
    js = re.sub(r"^\s*export\s+(?=(class|function|const|let|var)\b)", "", js, flags=re.MULTILINE)
    return js


def main():
    html = read_text("index.html")
    css = read_text("styles.css")
    manifest = json.loads(read_text("layers/manifest.json"))

    # Embed all 17 transparent PNG layers as lossless base64 data URIs
    for layer in manifest["layers"]:
        png_path = os.path.join(ROOT, layer["file"])
        with open(png_path, "rb") as f:
            b64 = base64.b64encode(f.read()).decode("ascii")
        layer["file"] = f"data:image/png;base64,{b64}"

    webgl_js = strip_es_module_syntax(read_text("src/webgl-mesh.js"))
    rig_js = strip_es_module_syntax(read_text("src/rig-physics.js"))
    deform_js = strip_es_module_syntax(read_text("src/deformers.js"))
    main_js = strip_es_module_syntax(read_text("src/main.js"))

    # Replace fetch("layers/manifest.json") with inline embedded manifest
    main_js = main_js.replace(
        'const manifestRes = await fetch("layers/manifest.json");\n  const manifest = await manifestRes.json();',
        'const manifest = window.__EMBEDDED_MANIFEST__;'
    )
    # Remove crossOrigin = "anonymous" for data: URIs (avoids any quirks on file:// in older Safari)
    main_js = main_js.replace('    img.crossOrigin = "anonymous";\n', '')

    manifest_json = json.dumps(manifest, ensure_ascii=False)
    combined_js = (
        "(function() {\n"
        '"use strict";\n'
        f"window.__EMBEDDED_MANIFEST__ = {manifest_json};\n\n"
        "// === webgl-mesh.js ===\n"
        f"{webgl_js}\n\n"
        "// === rig-physics.js ===\n"
        f"{rig_js}\n\n"
        "// === deformers.js ===\n"
        f"{deform_js}\n\n"
        "// === main.js ===\n"
        f"{main_js}\n"
        "})();\n"
    )

    # Inline CSS and combined JS into index.html
    out_html = html.replace(
        '<link rel="stylesheet" href="styles.css" />',
        f"<style>\n{css}\n  </style>"
    ).replace(
        '<script type="module" src="src/main.js"></script>',
        f"<script>\n{combined_js}\n  </script>"
    )

    out_path = os.path.join(ROOT, "standalone.html")
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(out_html)

    size_kb = os.path.getsize(out_path) / 1024.0
    print(f"Built {out_path} ({size_kb:.1f} KB)")


if __name__ == "__main__":
    main()
