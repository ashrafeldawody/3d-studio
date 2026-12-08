import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

import orca_stub

orca_stub.install(Path(tempfile.gettempdir()) / "ai-designer-preview")

import ai_designer as designer

WIDTH = 380
HEIGHT = 720
THEMES = {
    "dark": {"bg": "#2d2d31", "fg": "#efeff0", "muted": "#a8a8ad", "border": "#4a4a51", "accent": "#00a08e"},
    "light": {"bg": "#ffffff", "fg": "#262e30", "muted": "#6b6b6b", "border": "#dcdcdc", "accent": "#009688"},
}
HOST_DEFAULTS = """
html,body{background:var(--orca-bg);color:var(--orca-fg);font-family:var(--orca-font);font-size:13px;}
body{margin:0;}
h1,h2,h3,h4,h5,h6{color:var(--orca-fg);font-weight:600;}
a{color:var(--orca-accent);}
hr{border:0;border-top:1px solid var(--orca-border);}
button{font:inherit;color:var(--orca-accent-fg);background:var(--orca-accent);border:1px solid var(--orca-accent);border-radius:4px;padding:5px 14px;cursor:pointer;}
button:hover{filter:brightness(1.1);}
button:disabled{opacity:.5;cursor:default;}
input,select,textarea{font:inherit;color:var(--orca-fg);background:var(--orca-bg);border:1px solid var(--orca-border);border-radius:4px;padding:4px 8px;}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--orca-accent);}
::-webkit-scrollbar{width:12px;height:12px;}
::-webkit-scrollbar-thumb{background:var(--orca-border);border-radius:6px;}
::-webkit-scrollbar-track{background:transparent;}
"""
CHECK = {
    "issues": [
        {"kind": "overhang", "severity": "warning", "text": "About 4.2 cm² hangs in the air with nothing under it. The slicer adds supports there by itself, so it prints as it is."},
        {"kind": "thin", "severity": "warning", "text": "Some walls are only 0.5 mm thick, thinner than two printed lines (0.8 mm). They may not print or will be fragile."},
    ]
}
PARAMS = designer.describe_parameters('hook_length = 45;\nhook_width = 18;\nwall_thickness = 4;\ntip_angle = 35;\nscrew_count = 2;\nwith_rounded_tip = true;\nlabel_text = "Sara";\n')
MESSAGES = [
    {"role": "user", "text": "A wall hook for headphones, held by two screws", "images": []},
    {"role": "tool", "text": "Writing model.scad"},
    {"role": "assistant", "text": "Here is a wall hook: **45 mm** long and 18 mm wide, with two M4 countersunk screw holes 30 mm apart.\n[[option: Make it 10 mm longer]]\n[[option: Round the tip]]"},
    {"role": "version", "text": "A wall hook for headphones, held by two screws", "revision": 1, "size": "22 × 53 × 60 mm", "placed": True},
    {"role": "user", "text": "Make it stronger where it meets the wall", "images": ["marked-picture.jpg"]},
    {"role": "tool", "text": "Editing model.scad"},
    {"role": "assistant", "text": "Added a 6 mm rounded gusset under the arm, so the hook is about twice as stiff where it meets the back plate.\n[[option: Make it 10 mm longer]]\n[[option: Add my name on the front]]\n[[option: Make a fit-test piece]]"},
    {"role": "version", "text": "Make it stronger where it meets the wall", "revision": 2, "size": "22 × 53 × 60 mm", "placed": True},
    {"role": "slice", "text": "Print time: 1 h 12 min · Filament: 23 g (7.6 m) · Supports: none"},
]


def base_state(**changes):
    state = {
        "type": "state",
        "design": {"id": "d1", "title": "Wall hook for headphones", "adopted": False},
        "messages": [],
        "busy": False,
        "status": "",
        "started": 0,
        "preview": None,
        "params": [],
        "can_undo": False,
        "can_redo": False,
        "designs": [
            {"id": "d1", "title": "Wall hook for headphones", "time": 1795000000, "current": True},
            {"id": "d0", "title": "Phone stand", "time": 1794800000, "current": False},
            {"id": "dz", "title": "bracket", "time": 1790000000, "current": False},
        ],
        "host": {"plate": True, "edit": True, "slice": True},
        "settings": {"provider": "auto", "claude_effort": "", "fit_clearance": 0, "instructions": ""},
        "providers": [{"id": "claude", "label": "Claude Code", "found": True}, {"id": "codex", "label": "Codex CLI", "found": True}, {"id": "grok", "label": "Grok CLI", "found": False}, {"id": "agy", "label": "Antigravity CLI", "found": False}],
        "provider": "claude",
        "openscad": True,
    }
    state.update(changes)
    return state


def preview(**changes):
    shown = {"revision": 2, "label": "Make it stronger", "size": "22 × 53 × 60 mm", "fits": True, "check": {"issues": []}, "colors": [], "placed": True, "has_image": True, "slice": ""}
    shown.update(changes)
    return shown


ASK = {"role": "assistant", "text": "Two quick details so the hook fits your headphones.\n[[question: Where will it hang?]]\n[[choice: On a wall, with screws (recommended)]]\n[[choice: Under a desk]]\n[[choice: On an IKEA SKÅDIS board]]\n[[question many: What should it have?]]\n[[choice: A cable clip]]\n[[choice: Rounded edges]]\n[[choice: My name on the front]]\n[[question: How wide is the headband, in mm?]]"}
ASKED = MESSAGES[:1] + [{"role": "tool", "text": "Reading model.scad"}, {"role": "tool", "text": "Looking at preview.png"}, ASK]
ANSWERED = ASKED + [
    {"role": "user", "text": "Where will it hang? → Under a desk\nWhat should it have? → A cable clip, Rounded edges\nHow wide is the headband, in mm? → 42", "images": []},
    {"role": "tool", "text": "Writing model.scad"},
    {"role": "assistant", "text": "Made an under-desk hook for a **42 mm** headband, with a cable clip and rounded edges.\n[[option: Make it 10 mm longer]]"},
]

OBJECTS = {"type": "objects", "supported": True, "objects": [
    {"id": 1, "name": "bracket.stl", "size": "30 × 20 × 10 mm", "selected": True, "painted": False, "copies": 1, "mine": False},
    {"id": 2, "name": "Benchy", "size": "60 × 31 × 48 mm", "selected": False, "painted": False, "copies": 2, "mine": False},
]}
SCENES = {
    "empty": {"state": base_state(design={"id": "d2", "title": "", "adopted": False}), "templates": True},
    "chat": {"state": base_state(messages=MESSAGES, preview=preview(slice="Print time: 1 h 12 min · Filament: 23 g (7.6 m) · Supports: none"), params=PARAMS, can_undo=True)},
    "busy": {"state": base_state(messages=MESSAGES[:6], preview=preview(revision=1), params=PARAMS, busy=True, status="Editing model.scad", started=-42, can_undo=False)},
    "sizes": {"state": base_state(messages=MESSAGES, preview=preview(), params=PARAMS, can_undo=True), "click": ['#tabs [data-tab="sizes"]']},
    "check": {"state": base_state(messages=MESSAGES, preview=preview(check=CHECK), params=PARAMS, can_undo=True), "click": ['#tabs [data-tab="check"]']},
    "check-ok": {"state": base_state(messages=MESSAGES, preview=preview(slice="Print time: 1 h 12 min · Filament: 23 g (7.6 m) · Supports: none"), params=PARAMS), "click": ['#tabs [data-tab="check"]']},
    "designs": {"state": base_state(messages=MESSAGES, preview=preview(), params=PARAMS), "click": ["#design-button"]},
    "settings": {"state": base_state(messages=MESSAGES, preview=preview(), params=PARAMS), "click": ["#menu-button", '#menu [data-action="settings"]']},
    "menu": {"state": base_state(messages=MESSAGES, preview=preview(), params=PARAMS), "click": ["#menu-button"]},
    "objects": {"state": base_state(design={"id": "d2", "title": "", "adopted": False}), "click": ["#menu-button", '#menu [data-action="objects"]'], "after": [OBJECTS]},
    "sketch": {"state": base_state(messages=MESSAGES, preview=preview(), params=PARAMS), "click": ["#draw"]},
    "ask": {"state": base_state(messages=ASKED, preview=preview(), params=PARAMS)},
    "answered": {"state": base_state(messages=ANSWERED, preview=preview(), params=PARAMS), "click": ["#stage-fold"]},
    "queued": {"state": base_state(messages=MESSAGES[:6], preview=preview(revision=1), params=PARAMS, busy=True, status="Editing model.scad", started=-42), "type": ["Also make it red", "And add my name on it"]},
    "missing": {"state": base_state(design={"id": "d2", "title": "", "adopted": False}, openscad=False, providers=[{"id": "claude", "label": "Claude Code", "found": False}]), "templates": True},
}


def sample_picture(folder, theme):
    openscad = designer.detect_openscad()
    if not designer.is_available(openscad):
        return ""
    (folder / "out").mkdir(parents=True, exist_ok=True)
    (folder / designer.SCAD_NAME).write_text(
        "$fn = 64;\ndifference() {\n  union() {\n    translate([-11, 0, 0]) cube([22, 6, 60]);\n    hull() { translate([-9, 0, 4]) cube([18, 6, 8]); translate([0, 45, 14]) rotate([0, 90, 0]) cylinder(d = 12, h = 18, center = true); }\n"
        "    translate([0, 45, 14]) hull() { rotate([0, 90, 0]) cylinder(d = 12, h = 18, center = true); translate([0, 4, 16]) rotate([0, 90, 0]) cylinder(d = 10, h = 18, center = true); }\n  }\n"
        "  for (z = [25, 50]) translate([0, -1, z]) rotate([-90, 0, 0]) cylinder(d = 4.5, h = 10);\n}\n",
        encoding="utf-8",
    )
    picture = designer.render_picture(openscad, folder, folder / "out" / "sample.png", "3d", theme, lambda: False, "sample.log")
    return designer.image_data_url(picture) if picture else ""


def page(scene_name, theme, picture):
    scene = SCENES[scene_name]
    colors = THEMES[theme]
    state = json.loads(json.dumps(scene["state"]))
    if state["started"] < 0:
        state["started"] = "NOW" + str(state["started"])
    templates = [{key: template[key] for key in ("id", "title", "summary", "image")} for template in designer.load_templates()] if scene.get("templates") else []
    script = f"""
window.__sent = [];
window.__handlers = [];
window.orca = {{
  postMessage: function (message) {{
    window.__sent.push(message);
    if (message.command === "ready") setTimeout(play, 0);
    if (message.command === "image") setTimeout(function () {{ deliver({{ type: "image", key: "d1:" + message.revision + ":" + message.view, data: PICTURE }}); }}, 0);
  }},
  onMessage: function (handler) {{ window.__handlers.push(handler); }}
}};
var PICTURE = {json.dumps(picture)};
function deliver(message) {{ window.__handlers.forEach(function (handler) {{ handler(message); }}); }}
function play() {{
  var state = {json.dumps(state)};
  if (typeof state.started === "string") state.started = Date.now() / 1000 + Number(state.started.slice(3));
  deliver(state);
  deliver({{ type: "templates", templates: {json.dumps(templates)} }});
  var clicks = {json.dumps(scene.get("click", []))};
  var after = {json.dumps(scene.get("after", []))};
  clicks.forEach(function (selector) {{ var node = document.querySelector(selector); if (node) node.click(); }});
  {json.dumps(scene.get("type", []))}.forEach(function (text) {{ var box = document.getElementById("prompt"); box.value = text; document.getElementById("send").click(); }});
  after.forEach(deliver);
}}
"""
    variables = (
        f":root{{--orca-bg:{colors['bg']};--orca-fg:{colors['fg']};--orca-muted:{colors['muted']};--orca-border:{colors['border']};--orca-accent:{colors['accent']};"
        "--orca-accent-fg:#ffffff;--orca-font:'Segoe UI',system-ui,sans-serif;color-scheme:" + theme + ";}"
    )
    return (
        f'<!doctype html><html data-orca-theme="{theme}"><head><meta charset="utf-8"><style>{variables}</style><style>{HOST_DEFAULTS}</style>'
        f"<script>{script}</script></head><body>{designer.load_page()}</body></html>"
    )


def find_browser():
    candidates = [
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
    return next((candidate for candidate in candidates if Path(candidate).is_file()), None) or shutil.which("chromium") or shutil.which("google-chrome")


def main():
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.gettempdir()) / "ai-designer-preview"
    wanted = sys.argv[2:] or list(SCENES)
    output.mkdir(parents=True, exist_ok=True)
    browser = find_browser()
    for theme in THEMES:
        picture = sample_picture(output / f"model-{theme}", theme)
        for name in wanted:
            source = output / f"{name}-{theme}.html"
            source.write_text(page(name, theme, picture), encoding="utf-8")
            if browser is None:
                continue
            shot = output / f"{name}-{theme}.png"
            frame = output / f"{name}-{theme}-frame.html"
            frame.write_text(f'<!doctype html><body style="margin:0;background:#000"><iframe src="{source.name}" style="display:block;width:{WIDTH}px;height:{HEIGHT}px;border:0"></iframe></body>', encoding="utf-8")
            subprocess.run(
                [browser, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2", f"--window-size={max(WIDTH, 500)},{HEIGHT}", "--virtual-time-budget=3000", f"--screenshot={shot}", frame.as_uri()],
                capture_output=True,
                timeout=120,
            )
            print(shot if shot.is_file() else f"no screenshot for {name}-{theme}")


if __name__ == "__main__":
    main()
