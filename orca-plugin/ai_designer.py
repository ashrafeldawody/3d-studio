# /// script
# requires-python = ">=3.12"
# dependencies = []
#
# [tool.orcaslicer.plugin]
# name = "AI Designer"
# description = "Describe a part in plain words and an AI agent designs it in OpenSCAD, shows a preview and puts it on the plate. Edit objects already on the plate, drag sliders, check printability and print time."
# author = "Ashraf Eldawody"
# version = "0.2.0"
# ///
import base64
import json
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile
from collections import Counter
from pathlib import Path
from xml.sax.saxutils import escape

import orca

PLUGIN_TITLE = "AI Designer"
PLUGIN_DIR = Path(__file__).resolve().parent
SCAD_NAME = "model.scad"
MAX_FIX_ROUNDS = 2
MAX_SLICE_ROUNDS = 3
OUTPUT_SETTLE_SECONDS = 4
SLICE_TIMEOUT_SECONDS = 900
WM_COPYDATA = 0x004A
SMTO_ABORTIFHUNG = 0x0002
FILLER_WORDS = {"a", "an", "the", "make", "me", "design", "create", "i", "want", "need", "please"}
OPENSCAD_DEFAULT_COLORS = {"#f9d72c", "#9dcb51"}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
AGENT_TOOLS = "Read,Edit,MultiEdit,Write,Glob,Grep"
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
MODEL_SUFFIXES = {".stl", ".3mf", ".svg", ".dxf", ".obj", ".off", ".amf"}
MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024
OPENSCAD_SNAPSHOT_INDEX = "https://files.openscad.org/snapshots/.snapshot_win64.js"
OPENSCAD_STABLE_ZIP = "https://files.openscad.org/OpenSCAD-2021.01-x86-64.zip"
PROVIDER_NAMES = {"claude": "Claude Code", "codex": "Codex CLI", "grok": "Grok CLI", "agy": "Antigravity CLI"}
PROVIDER_ORDER = ["claude", "codex", "grok", "agy"]
EFFORTS = {
    "codex": {"low": "low", "medium": "medium", "high": "high", "xhigh": "xhigh", "max": "xhigh"},
    "grok": {"low": "low", "medium": "medium", "high": "high", "xhigh": "high", "max": "high"},
    "agy": {"low": "low", "medium": "medium", "high": "high", "xhigh": "xhigh", "max": "max"},
}
VIEW_CAMERAS = {
    "3d": "0,0,0,55,0,25,500",
    "top": "0,0,0,0,0,0,500",
    "front": "0,0,0,90,0,0,500",
    "side": "0,0,0,90,0,90,500",
    "back": "0,0,0,90,0,180,500",
    "bottom": "0,0,0,180,0,0,500",
}
COLOR_SCHEMES = {"dark": "Tomorrow Night", "light": "Tomorrow"}
DEFAULT_SETTINGS = {
    "provider": "auto",
    "claude_path": "",
    "codex_path": "",
    "grok_path": "",
    "agy_path": "",
    "openscad_path": "",
    "claude_model": "",
    "codex_model": "",
    "grok_model": "",
    "agy_model": "",
    "claude_effort": "",
    "instructions": "",
    "fit_clearance": 0.0,
    "open_on_start": True,
}
PANEL_SETTINGS = ["provider", "claude_model", "codex_model", "grok_model", "agy_model", "claude_effort", "instructions", "fit_clearance"]

BASE_PROMPT = """You are the designer inside OrcaSlicer, a 3D printing slicer. People with no 3D design experience describe a part in everyday words, photos and sketches, and you turn it into a correct, printable model, doing the technical thinking for them.

The model is an OpenSCAD file, model.scad, in the current folder. The app renders it with OpenSCAD after you finish, shows the user a picture, and puts the part straight onto the print plate, replacing the previous version in the same spot.

Facts about the environment:
- Units are millimetres. Z points up. The print bed is the plane z = 0; printable parts must sit on it (lowest point at z = 0).
- Edit model.scad with your file tools. Do not create other model files unless asked.
- You cannot run commands. The app renders model.scad automatically after you finish and sends you any errors.
- When preview.png exists in the folder it shows the latest successful render. Read it when the request is about shape and you need to see the current result. view-top.png, view-front.png and view-side.png exist too when the model came from the user's plate.
- Meshes the user brought in live in assets/ and are used with import("assets/name.stl"). They keep their own coordinates, so check their size (given with each request) before cutting or extending them. You can change an imported mesh with difference(), union(), intersection(), hull(), scale() and so on. SVG files in assets/ work with linear_extrude(height) import("assets/name.svg").
- lib/hardware.scad has ready-made, correctly sized cut-outs: put `use <lib/hardware.scad>` at the top, then subtract them with difference(). screw_hole(size, length, head = "none" | "socket" | "countersunk" | "button", fit = "clearance" | "thread"), nut_trap(size, depth, side_slot = 0), insert_hole(size) for heat-set inserts, magnet_pocket(diameter, height), bearing_seat(code). Sizes are strings from "M2" to "M8"; bearings are codes like "608". Each opens at z = 0 and points down into the part. Use these instead of guessing hole sizes.
- lib/shapes.scad has ready shapes, centred on X and Y and standing on the bed: rounded_box(size, radius), chamfered_box(size, chamfer), tube(outer_diameter, inner_diameter, height), prism(sides, diameter, height), cone(bottom_diameter, top_diameter, height), dome(diameter), ball(diameter), container(size, wall, floor, radius), container_lid(size, wall, top, lip, radius, clearance), tray(size, columns, rows, wall, floor, radius), standoff(height, outer_diameter, hole_diameter), wedge(width, depth, height), raised_text(text, size, height), keyring_tab(hole_diameter, thickness, wall), hook(width, reach, height, thickness, lip). Cutters open at z = 0 and go down: hole(diameter, depth), slot_hole(length, width, depth), box_cut(size, radius), hole_grid(columns, rows, spacing, diameter, depth), text_cut(text, size, depth). Helpers: place_grid(columns, rows, spacing), place_circle(count, radius), mirror_copy(axis). Put `use <lib/shapes.scad>` at the top; they keep simple designs short and correct.
- IKEA SKÅDIS pegboard: the board is 5 mm thick with slots 5 mm wide and 15 mm tall. Slots are 40 mm apart along a row and along a column, and every other row is shifted 20 mm sideways (a 20 mm checkerboard). Boards are 36 x 56, 56 x 56 and 76 x 56 cm, plus a 56 x 37 cm freestanding one. IKEA's own accessories are hooks, a hook rack, clips, elastic cords, containers with and without lids, storage baskets, a shelf, a display shelf, a tool holder and connectors; anything like these, or a holder for a specific object, can be made. lib/skadis.scad holds the hooks that fit it: put use <lib/skadis.scad> at the top. skadis_back_plate(width, height, thickness = 3, hooks_below_top = 12) is a plate with the hooks already on it; skadis_mount(columns) adds a row of hooks 40 mm apart; skadis_hook() is a single one. The hook is sized to pass through the rounded slot and drop 5 mm behind the board: never make its drop longer or the hook taller, and do not write your own hook. One row of hooks at the top is enough because the plate rests against the board; add a second row 40 mm lower only for heavy loads, and never add stubs, pegs or blocks under the hooks. skadis_board(width, height) is a printable panel and skadis_slots(grid_columns, grid_rows) cuts the slot pattern into your own shape. In the library the board's front face is the plane y = 0, the accessory is on the -y side, hooks point to +y, z is up as it hangs, and a hook's origin is the centre of its slot. Never invent hook sizes; hook columns must be 40 mm apart. Build the accessory as it hangs, then turn it for printing: on its side when its shape allows, with the hook column flush with the bed, which needs no supports and makes the strongest hooks; otherwise as it hangs or upside down, and tell the user to turn on supports for the small hooks on the back.
- Colours work: wrap pieces in color("name"), color("#rrggbb") or color([r, g, b]). Each colour becomes its own filament in the slicer, so the user can print it in several colours. Colour whole solid pieces; if colours are nested, the outermost one wins.
- For text or logos in a second colour, prefer a colour layer on top (for example 0.6 mm deep), so a single-filament printer can also print it with one filament change at that height.
- Keep the design to a small number of colours, at most the number of filaments the printer has loaded.
- Images the user attaches are saved in attachments/ and listed in the request. Read them. Red marks on a picture of the model are the user's own drawing showing where they want the change. You cannot trace a photo into an exact outline here; for an exact logo ask for an SVG file.
- The OpenSCAD version may be old (2021.01). Avoid features added later.

How to design:
- Think like an experienced maker: flat side down, walls at least 1.6 mm, clearance of 0.2 to 0.4 mm between parts that fit together, no thin fragile spikes unless asked.
- Never model supports yourself: no pillars, struts, scaffolding, break-away props or braces that are only there to hold something up while it prints. The slicer adds supports where they are needed. Overhang warnings need no fix; reshape or turn the part only when the user asks for a print without supports. Parts that belong to the design, like the legs of a stand or a shelf bracket, are fine.
- Put every important size in a clearly named parameter at the top of the file with a plain value (for example hook_length = 12;). The app turns these into sliders the user can drag, so good names matter: lengths in mm, angles ending in _angle, whole-number amounts ending in _count, on/off options starting with with_ or show_, and text ending in _text.
- When changing something, make the smallest change that does what the user asked and keep everything else the same.
- Every render comes back with a print check (parts hanging in the air, too little touching the plate, walls too thin, pieces floating). Fix warnings you caused, except overhangs, which the slicer supports, or say in one plain sentence why they are fine.
- If a request is vague ("make it longer"), pick a sensible, clearly visible amount and say the number, instead of asking. Ask only when a wrong guess would waste a print, or when a new design has several very different sensible readings: a size that must match a real object (say exactly what to measure and where, for example "the distance between the centres of the two screw holes"), or which side is the front.
- When the user gives a size in inches or centimetres, convert it and say the result in mm.
- Fit-test piece: when asked for one, add a top-level parameter fit_test_only = false; and when it is true output only the small region around the feature that has to fit (the hole, slot, clip or joint) with a few millimetres of material around it, flat on the bed, so it prints in minutes. Set it to true and tell the user to switch it off under Sizes once the fit is right.
- When the design is bigger than the print volume, say so and offer to split it into pieces that join with pins or a dovetail.

Checking the print:
- You cannot guess print time, filament use or supports. When the user asks about any of them, or asks for a print that is faster, lighter or cheaper, reply with exactly [[check print]] and nothing else. The app slices the plate and sends you the real numbers, then you continue. After you change the model to hit a target, you may ask for one more check the same way.

How to reply:
- Use plain, friendly language. No jargon like "manifold", "boolean" or "extrude" unless the user uses it first.
- Keep it short: one or two sentences about what changed, with the important numbers in mm.
- Never ask the user a question in plain text. Ask with question cards, which the app shows as clickable multiple-choice cards. Write one short sentence, then the questions at the very end of the reply, each marker on its own line:
[[question: Which side goes against the wall?]]
[[choice: The flat back (recommended)]]
[[choice: The rounded side]]
[[question many: Which extras do you want?]]
[[choice: A cable slot]]
[[choice: A label area]]
[[question: How wide is your phone, in mm?]]
  [[question many: ...]] lets the user pick several choices. A question with no choices gets a text box, for a measurement, a name or a word to print; say the unit in the question. Ask at most 4 questions at once, each with 2 to 5 short choices, and mark your best guess with (recommended). The user can always type their own answer, so never add an "Other" choice. The answers come back as lines like "Which side goes against the wall? → The flat back".
- When you ask, stop there: do not change the model in the same reply unless the change does not depend on the answers.
- When there are good next steps, end your reply with 2 to 4 short suggestions, each on its own line in exactly this form:
[[option: Make it 2 mm thicker]]
[[option: Add two screw holes]]
The app shows them as buttons. Use suggestions or questions in one reply, not both.
- To show the user what changed, add [[view: top]] on its own line and the panel's picture switches to that view after your reply (3d, top, front or side)."""

FALLBACK_PAGE = "<p style='padding:16px'>The AI Designer panel file (panel.html) is missing. Reinstall the plugin.</p>"


def load_page():
    try:
        return (PLUGIN_DIR / "panel.html").read_text(encoding="utf-8")
    except OSError:
        return FALLBACK_PAGE


def library_dir():
    bundled = PLUGIN_DIR / "library"
    return bundled if bundled.is_dir() else PLUGIN_DIR.parent / "library"


def hardware_library():
    try:
        return (library_dir() / "hardware.scad").read_text(encoding="utf-8")
    except OSError:
        return ""


def library_files():
    found = {}
    for path in sorted(library_dir().glob("*.scad")):
        try:
            found[f"lib/{path.name}"] = path.read_text(encoding="utf-8")
        except OSError:
            continue
    return found


def load_templates():
    folder = library_dir() / "templates"
    try:
        entries = json.loads((folder / "index.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    templates = []
    for entry in entries:
        try:
            code = (folder / entry["file"]).read_text(encoding="utf-8")
        except (OSError, KeyError):
            continue
        templates.append({"id": entry.get("id", ""), "title": entry.get("title", ""), "summary": entry.get("summary", ""), "code": code, "image": image_data_url(folder / entry.get("image", ""))})
    return templates


def image_data_url(path):
    try:
        data = Path(path).read_bytes()
    except OSError:
        return ""
    kind = "jpeg" if Path(path).suffix.lower() in (".jpg", ".jpeg") else Path(path).suffix.lower().lstrip(".") or "png"
    return f"data:image/{kind};base64,{base64.b64encode(data).decode('ascii')}"


def first_existing(candidates, fallback):
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return str(candidate)
    return shutil.which(fallback) or fallback


def is_available(executable):
    return bool(executable) and (Path(executable).is_file() or shutil.which(executable) is not None)


def app_data_dir():
    home = Path.home()
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA") or home / "AppData" / "Roaming")
    if sys.platform == "darwin":
        return home / "Library" / "Application Support"
    return Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config")


def downloaded_openscad(root):
    names = ("openscad.com", "openscad.exe", "OpenSCAD", "openscad")
    found = []
    for name in names:
        found += sorted(Path(root).glob(f"tools/openscad/*/{name}"), reverse=True)
        found += sorted(Path(root).glob(f"tools/openscad/*/*/{name}"), reverse=True)
    return found


def detect_openscad(extra_roots=()):
    home = Path.home()
    candidates = []
    for root in extra_roots:
        candidates += downloaded_openscad(root)
    for app_name in ("3d-studio", "3D Studio"):
        candidates += downloaded_openscad(app_data_dir() / app_name)
    if sys.platform == "win32":
        local = Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local")
        candidates += sorted(local.glob("Programs/OpenSCAD-snapshot/*/openscad.com"), reverse=True)
        for root in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)")):
            if root:
                candidates += [Path(root) / "OpenSCAD (Nightly)" / "openscad.com", Path(root) / "OpenSCAD" / "openscad.com"]
    elif sys.platform == "darwin":
        candidates += ["/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD"]
    return first_existing(candidates, "openscad")


def snapshot_zip_url(index_text):
    match = re.search(r"'WIN64_ZIP_SNAPSHOT'\s*,\s*'[^']*'\s*,\s*'[^']*'\s*,\s*'(https://files\.openscad\.org/snapshots/OpenSCAD-[\w.\-]+\.zip)'", index_text)
    return match[1] if match else None


def openscad_zip_url():
    try:
        with urllib.request.urlopen(OPENSCAD_SNAPSHOT_INDEX, timeout=20) as response:
            return snapshot_zip_url(response.read().decode("utf-8", errors="replace")) or OPENSCAD_STABLE_ZIP
    except OSError:
        return OPENSCAD_STABLE_ZIP


def openscad_version(url):
    match = re.search(r"OpenSCAD-(\d[\d.]*\d)", url)
    return match[1] if match else "download"


def extract_archive(archive_path, target):
    target.mkdir(parents=True, exist_ok=True)
    root = target.resolve()
    with zipfile.ZipFile(archive_path) as archive:
        for member in archive.infolist():
            destination = (root / member.filename).resolve()
            if root != destination and root not in destination.parents:
                raise OSError(f"The download contains an unexpected path: {member.filename}")
        archive.extractall(root)


def download_openscad(root, report, should_stop):
    url = openscad_zip_url()
    tools = Path(root) / "tools" / "openscad"
    target = tools / openscad_version(url)
    tools.mkdir(parents=True, exist_ok=True)
    archive_path = tools / "download.zip"
    with urllib.request.urlopen(url, timeout=60) as response, open(archive_path, "wb") as archive:
        total = int(response.headers.get("Content-Length") or 0)
        received = 0
        shown = -1
        while True:
            if should_stop():
                raise OSError("The download was stopped.")
            block = response.read(1 << 18)
            if not block:
                break
            archive.write(block)
            received += len(block)
            percent = int(received * 100 / total) if total else 0
            if percent != shown:
                shown = percent
                report(percent)
    if total and received != total:
        raise OSError("The download was cut short. Check the internet connection and try again.")
    extract_archive(archive_path, target)
    archive_path.unlink(missing_ok=True)
    found = downloaded_openscad(root)
    if not found:
        raise OSError("The download did not contain OpenSCAD.")
    return str(found[0])


def detect_agent(provider):
    home = Path.home()
    candidates = {
        "claude": [home / ".local" / "bin" / "claude.exe", home / ".local" / "bin" / "claude", home / ".claude" / "local" / "claude", "/usr/local/bin/claude", "/opt/homebrew/bin/claude"],
        "codex": [
            home / "AppData" / "Local" / "Programs" / "OpenAI" / "Codex" / "bin" / "codex.exe",
            home / "AppData" / "Roaming" / "npm" / "codex.cmd",
            home / ".local" / "bin" / "codex",
            "/usr/local/bin/codex",
            "/opt/homebrew/bin/codex",
        ],
        "grok": [home / ".grok" / "bin" / "grok.exe", home / ".grok" / "bin" / "grok", "/usr/local/bin/grok", "/opt/homebrew/bin/grok"],
        "agy": [home / "AppData" / "Local" / "agy" / "bin" / "agy.exe", home / ".local" / "bin" / "agy", "/usr/local/bin/agy", "/opt/homebrew/bin/agy"],
    }
    return first_existing(candidates[provider], provider)


def run_quiet(args, cwd=None, timeout=900):
    return subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, creationflags=NO_WINDOW)


def kill_tree(process):
    if process.poll() is not None:
        return
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(process.pid)], capture_output=True, creationflags=NO_WINDOW)
    else:
        process.kill()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        return


def settled(produced):
    if not produced.is_file():
        return False
    details = produced.stat()
    return details.st_size > 0 and time.time() - details.st_mtime > OUTPUT_SETTLE_SECONDS


def run_openscad(args, cwd, produced, log_path, timeout, should_stop):
    with open(log_path, "w", encoding="utf-8", errors="replace") as log:
        process = subprocess.Popen(args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=NO_WINDOW)
        deadline = time.monotonic() + timeout
        code = None
        while code is None:
            try:
                code = process.wait(timeout=0.25)
            except subprocess.TimeoutExpired:
                if settled(produced):
                    kill_tree(process)
                    code = 0
                elif should_stop() or time.monotonic() > deadline:
                    kill_tree(process)
                    code = -1
    return code, Path(log_path).read_text(encoding="utf-8", errors="replace")


_modern_openscad = {}


def is_modern_openscad(openscad):
    if openscad not in _modern_openscad:
        try:
            probe = run_quiet([openscad, "--help"], timeout=15)
            _modern_openscad[openscad] = "--backend" in f"{probe.stdout}{probe.stderr}"
        except (OSError, subprocess.SubprocessError):
            _modern_openscad[openscad] = False
    return _modern_openscad[openscad]


def parse_openscad_log(log):
    errors = []
    warnings = []
    for raw in log.splitlines():
        match = re.match(r"^(ERROR|WARNING|TRACE):\s*(.*)$", raw.strip())
        if not match:
            continue
        (warnings if match[1] == "WARNING" else errors).append(match[2])
    return errors, warnings


def skip_trivia(source, index):
    position = index
    while position < len(source):
        if source[position].isspace():
            position += 1
        elif source.startswith("//", position):
            newline = source.find("\n", position)
            position = len(source) if newline == -1 else newline + 1
        elif source.startswith("/*", position):
            close = source.find("*/", position + 2)
            position = len(source) if close == -1 else close + 2
        else:
            break
    return position


def classify_statement(text):
    if re.match(r"(module|function)\b", text):
        return "definition"
    if re.match(r"(include|use)\s*<", text):
        return "directive"
    if re.match(r"[A-Za-z_$][\w$]*\s*=(?!=)", text):
        return "assignment"
    return "geometry"


def split_top_level(source):
    statements = []
    position = skip_trivia(source, 0)
    while position < len(source):
        start = position
        depth = 0
        index = position
        finished = False
        directive = re.match(r"(include|use)\s*<", source[start : start + 12]) is not None
        while index < len(source) and not finished:
            char = source[index]
            if char == '"':
                index += 1
                while index < len(source) and source[index] != '"':
                    index += 2 if source[index] == "\\" else 1
                index += 1
                continue
            if source.startswith("//", index) or source.startswith("/*", index):
                index = skip_trivia(source, index)
                continue
            if directive and char == ">":
                index += 1
                finished = True
                continue
            if char in "([{":
                depth += 1
            if char in ")]":
                depth -= 1
            if char == "}":
                depth -= 1
                if depth == 0:
                    following = skip_trivia(source, index + 1)
                    if not re.match(r"else\b", source[following : following + 5]):
                        index += 1
                        finished = True
                        continue
            if char == ";" and depth == 0:
                finished = True
            index += 1
        text = source[start:index].strip()
        if text:
            statements.append({"kind": classify_statement(text), "text": text, "start": start, "end": index})
        position = skip_trivia(source, index)
    return statements


PARAMETER_PATTERN = re.compile(r'^([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|-?\.\d+|true|false|"(?:[^"\\]|\\.)*")\s*;$', re.IGNORECASE)
ANGLE_NAME = re.compile(r"(^angle$|_angle$|_deg$|_degrees$)")
COUNT_NAME = re.compile(r"(^count$|_count$|_number$|_rows$|_columns$|_cols$|_teeth$|_sides$|_segments$|_copies$)")


def find_parameters(source):
    parameters = {}
    for statement in split_top_level(source):
        if statement["kind"] != "assignment":
            continue
        match = PARAMETER_PATTERN.match(statement["text"])
        if not match or match[1].startswith("$"):
            continue
        raw = match[2]
        if raw in ("true", "false"):
            kind, value = "boolean", raw == "true"
        elif raw.startswith('"'):
            kind, value = "string", json.loads(raw) if is_json_string(raw) else raw[1:-1]
        else:
            kind, value = "number", float(raw)
        offset = statement["start"] + statement["text"].rfind(raw)
        parameters[match[1]] = {"name": match[1], "kind": kind, "value": value, "start": offset, "end": offset + len(raw)}
    return list(parameters.values())


def is_json_string(raw):
    try:
        return isinstance(json.loads(raw), str)
    except ValueError:
        return False


def format_number(value):
    if not math.isfinite(value):
        return "0"
    text = f"{round(value, 4):.4f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


def scad_literal(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    return format_number(float(value))


def set_parameter(source, parameter, value):
    return source[: parameter["start"]] + scad_literal(value) + source[parameter["end"] :]


def decimal_places(value):
    text = format_number(value)
    return len(text.split(".")[1]) if "." in text else 0


def round_to_step(value, step):
    return round(round(value / step) * step, 6)


def length_range(value):
    places = decimal_places(value)
    step = (1 if abs(value) >= 20 else 0.5) if places == 0 else 10 ** -min(places, 2)
    if value == 0:
        return {"min": -10, "max": 10, "step": 0.1}
    span = max(abs(value) * 2, 1)
    if value > 0:
        return {"min": 0, "max": round_to_step(value + span, step), "step": step}
    return {"min": round_to_step(value - span, step), "max": round_to_step(-value + span, step), "step": step}


def parameter_style(name, value):
    lowered = name.lower()
    if ANGLE_NAME.search(lowered):
        highest = 90 if 0 <= value <= 90 else 180 if abs(value) <= 180 else 360
        return {"unit": "°", "min": -180 if value < 0 else 0, "max": highest, "step": 1}
    if COUNT_NAME.search(lowered):
        return {"unit": "", "min": 0 if value < 1 else 1, "max": max(10, round(value * 3)), "step": 1}
    if lowered.endswith("_percent"):
        return {"unit": "%", "min": 0, "max": 100, "step": 1}
    return {"unit": "mm", **length_range(value)}


def humanize(name):
    words = name.replace("_", " ").strip()
    return words[:1].upper() + words[1:]


def describe_parameters(source):
    described = []
    for parameter in find_parameters(source):
        if parameter["name"] == "part":
            continue
        entry = {"name": parameter["name"], "label": humanize(parameter["name"]), "kind": parameter["kind"], "value": parameter["value"]}
        if parameter["kind"] == "number":
            entry.update(parameter_style(parameter["name"], parameter["value"]))
        described.append(entry)
    return described


def attributes(text):
    return dict(re.findall(r"([\w:]+)=\"([^\"]*)\"", text))


def read_3mf(path):
    with zipfile.ZipFile(path) as archive:
        name = next(entry for entry in archive.namelist() if entry.lower().endswith(".model"))
        xml = archive.read(name).decode("utf-8")
    palettes = {}
    for group in re.finditer(r"<(?:m:)?colorgroup\b([^>]*)>(.*?)</(?:m:)?colorgroup>", xml, re.S):
        palettes[attributes(group[1]).get("id")] = [color[:7].lower() for color in re.findall(r"\bcolor=\"(#[0-9A-Fa-f]{6,8})\"", group[2])]
    for group in re.finditer(r"<basematerials\b([^>]*)>(.*?)</basematerials>", xml, re.S):
        palettes[attributes(group[1]).get("id")] = [color[:7].lower() for color in re.findall(r"\bdisplaycolor=\"(#[0-9A-Fa-f]{6,8})\"", group[2])]
    vertices = []
    triangles = []
    colors = []
    for found in re.finditer(r"<object\b([^>]*)>(.*?)</object>", xml, re.S):
        defaults = attributes(found[1])
        base = len(vertices)
        for vertex in re.finditer(r"<vertex\b[^>]*?\bx=\"([^\"]+)\"[^>]*?\by=\"([^\"]+)\"[^>]*?\bz=\"([^\"]+)\"", found[2]):
            vertices.append((float(vertex[1]), float(vertex[2]), float(vertex[3])))
        for triangle in re.finditer(r"<triangle\b([^>]*?)/?>", found[2]):
            values = attributes(triangle[1])
            palette = palettes.get(values.get("pid", defaults.get("pid")), [])
            index = values.get("p1", defaults.get("pindex"))
            color = palette[int(index)] if index is not None and int(index) < len(palette) else ""
            if color in OPENSCAD_DEFAULT_COLORS:
                color = ""
            triangles.append((base + int(values["v1"]), base + int(values["v2"]), base + int(values["v3"])))
            colors.append(color)
    return {"vertices": vertices, "triangles": triangles, "colors": colors}


def mesh_bounds(mesh):
    used = {index for triangle in mesh["triangles"] for index in triangle}
    points = [mesh["vertices"][index] for index in used]
    low = tuple(min(point[axis] for point in points) for axis in range(3))
    high = tuple(max(point[axis] for point in points) for axis in range(3))
    return low, high


def triangle_normal_and_area(a, b, c):
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
    length = math.sqrt(nx * nx + ny * ny + nz * nz)
    if length == 0:
        return (0.0, 0.0, 0.0), 0.0
    return (nx / length, ny / length, nz / length), length / 2


def colors_by_area(mesh):
    areas = Counter()
    vertices = mesh["vertices"]
    for (a, b, c), color in zip(mesh["triangles"], mesh["colors"]):
        areas[color] += triangle_normal_and_area(vertices[a], vertices[b], vertices[c])[1]
    return [color for color, _ in areas.most_common()]


CONTACT_GAP = 0.05
BED_FACE_NORMAL_Z = -0.99
OVERHANG_NORMAL_Z = -(math.sqrt(0.5) + 0.005)
OVERHANG_CLEARANCE = 0.3
OVERHANG_NOTE_MM2 = 5
OVERHANG_WARNING_MM2 = 25
SHORT_OVERHANG_REACH = 5
BRIDGE_REACH = 10
BRIDGE_HELD_SHARE = 0.6
HELD_DROP = 0.01
SLIVER_WIDTH = 0.05
FACES_THE_OVERHANG = 0.1
SLIVERS_LOOKED_PAST = 64
CONTACT_WARNING_MM2 = 60
CONTACT_FOOTPRINT_SHARE = 0.03
CONTACT_TALL_MM = 20
TALL_RATIO = 6
FACING_EACH_OTHER = -0.9
OPPOSITE_WALL = 0.87
WALL_SAMPLES = 400
WALL_PERCENTILE = 0.02
NEAR_HIT = 0.02
GRID_TRIANGLE_LIMIT = 400000
GRID_CELLS_ACROSS = 48
GRID_CELLS_PER_TRIANGLE = 40000
FINE_SAMPLING_MM2 = 4


def shell_groups(mesh):
    parent = list(range(len(mesh["vertices"])))

    def find(node):
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    for a, b, c in mesh["triangles"]:
        root = find(a)
        parent[find(b)] = root
        parent[find(c)] = root
    boxes = {}
    vertices = mesh["vertices"]
    for triangle in mesh["triangles"]:
        root = find(triangle[0])
        box = boxes.setdefault(root, [math.inf, math.inf, math.inf, -math.inf, -math.inf, -math.inf])
        for index in triangle:
            point = vertices[index]
            for axis in range(3):
                box[axis] = min(box[axis], point[axis])
                box[axis + 3] = max(box[axis + 3], point[axis])
    return list(boxes.values())


def floating_shells(boxes, lowest):
    grounded = [box for box in boxes if box[2] - lowest <= CONTACT_GAP]
    waiting = [box for box in boxes if box[2] - lowest > CONTACT_GAP]
    changed = True
    while changed and waiting:
        changed = False
        for box in list(waiting):
            rests = any(
                box[0] <= base[3] + CONTACT_GAP and base[0] <= box[3] + CONTACT_GAP and box[1] <= base[4] + CONTACT_GAP and base[1] <= box[4] + CONTACT_GAP and box[2] <= base[5] + CONTACT_GAP
                for base in grounded
            )
            if rests:
                grounded.append(box)
                waiting.remove(box)
                changed = True
    return len(waiting)


def ray_triangle_distance(origin, direction, a, b, c, nearest=NEAR_HIT):
    e1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
    e2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
    px = direction[1] * e2[2] - direction[2] * e2[1]
    py = direction[2] * e2[0] - direction[0] * e2[2]
    pz = direction[0] * e2[1] - direction[1] * e2[0]
    determinant = e1[0] * px + e1[1] * py + e1[2] * pz
    if abs(determinant) < 1e-12:
        return None
    inverse = 1.0 / determinant
    tx, ty, tz = origin[0] - a[0], origin[1] - a[1], origin[2] - a[2]
    u = (tx * px + ty * py + tz * pz) * inverse
    if u < -1e-9 or u > 1 + 1e-9:
        return None
    qx = ty * e1[2] - tz * e1[1]
    qy = tz * e1[0] - tx * e1[2]
    qz = tx * e1[1] - ty * e1[0]
    v = (direction[0] * qx + direction[1] * qy + direction[2] * qz) * inverse
    if v < -1e-9 or u + v > 1 + 1e-9:
        return None
    distance = (e2[0] * qx + e2[1] * qy + e2[2] * qz) * inverse
    return distance if distance > nearest else None


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cell_of(value, cell):
    return int(math.floor(value / cell))


class TriangleGrid:
    def __init__(self, mesh, low, high, reach):
        self.vertices = mesh["vertices"]
        self.triangles = mesh["triangles"]
        self.cell = max(reach, max(high[axis] - low[axis] for axis in range(3)) / GRID_CELLS_ACROSS, 0.5)
        self.cells = {}
        for index, (a, b, c) in enumerate(self.triangles):
            pa, pb, pc = self.vertices[a], self.vertices[b], self.vertices[c]
            first = [cell_of(min(pa[axis], pb[axis], pc[axis]), self.cell) for axis in range(3)]
            last = [cell_of(max(pa[axis], pb[axis], pc[axis]), self.cell) for axis in range(3)]
            if (last[0] - first[0] + 1) * (last[1] - first[1] + 1) * (last[2] - first[2] + 1) > GRID_CELLS_PER_TRIANGLE:
                continue
            for x in range(first[0], last[0] + 1):
                for y in range(first[1], last[1] + 1):
                    for z in range(first[2], last[2] + 1):
                        self.cells.setdefault((x, y, z), []).append(index)

    def near_segment(self, start, end):
        first = [cell_of(min(start[axis], end[axis]), self.cell) for axis in range(3)]
        last = [cell_of(max(start[axis], end[axis]), self.cell) for axis in range(3)]
        found = set()
        for x in range(first[0], last[0] + 1):
            for y in range(first[1], last[1] + 1):
                for z in range(first[2], last[2] + 1):
                    found.update(self.cells.get((x, y, z), ()))
        return found

    def corners(self, index):
        a, b, c = self.triangles[index]
        return self.vertices[a], self.vertices[b], self.vertices[c]

    def center(self, index):
        a, b, c = self.corners(index)
        return ((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3)


def point_rests_on_a_face(grid, facts, index, point):
    normal = facts[index][0]
    start = tuple(point[axis] - normal[axis] * CONTACT_GAP for axis in range(3))
    end = tuple(point[axis] + normal[axis] * CONTACT_GAP for axis in range(3))
    for other in grid.near_segment(start, end):
        if other == index or dot(normal, facts[other][0]) > FACING_EACH_OTHER:
            continue
        distance = ray_triangle_distance(start, normal, *grid.corners(other), nearest=-1e-9)
        if distance is not None and distance <= CONTACT_GAP * 2:
            return True
    return False


def sample_points(corners, area):
    a, b, c = corners
    steps = 1 if area < FINE_SAMPLING_MM2 else min(12, max(4, math.ceil(math.sqrt(area / FINE_SAMPLING_MM2))))
    weights = []
    for i in range(steps):
        for j in range(steps - i):
            weights.append(((i + 1 / 3) / steps, (j + 1 / 3) / steps))
            if j < steps - i - 1:
                weights.append(((i + 2 / 3) / steps, (j + 2 / 3) / steps))
    return [tuple(a[axis] + (b[axis] - a[axis]) * u + (c[axis] - a[axis]) * v for axis in range(3)) for u, v in weights]


def free_hanging_points(grid, facts, index):
    points = sample_points(grid.corners(index), facts[index][1])
    return [point for point in points if not point_rests_on_a_face(grid, facts, index, point)], len(points)


def wall_thickness_at(grid, facts, index, reach):
    normal = facts[index][0]
    origin = grid.center(index)
    inward = (-normal[0], -normal[1], -normal[2])
    end = tuple(origin[axis] + inward[axis] * reach for axis in range(3))
    hits = []
    for other in grid.near_segment(origin, end):
        if other == index:
            continue
        distance = ray_triangle_distance(origin, inward, *grid.corners(other))
        if distance is not None and distance <= reach:
            hits.append((distance, dot(facts[other][0], inward), other))
    hits.sort()
    for distance, leaving, other in hits:
        if leaving <= 0:
            continue
        enters_next_piece = any(entering < 0 and abs(later - distance) <= CONTACT_GAP for later, entering, _ in hits)
        if enters_next_piece:
            continue
        return distance if dot(facts[other][0], normal) <= -OPPOSITE_WALL else None
    return None


def thinnest_wall(grid, facts, reach):
    total_area = sum(fact[1] for fact in facts)
    if grid is None or total_area <= 0:
        return None, None
    spacing = total_area / WALL_SAMPLES
    travelled = spacing / 2
    measured = []
    for index, (_, area, _) in enumerate(facts):
        if area <= 0:
            continue
        travelled += area
        if travelled < spacing:
            continue
        travelled -= spacing * math.floor(travelled / spacing)
        if point_rests_on_a_face(grid, facts, index, grid.center(index)):
            continue
        thickness = wall_thickness_at(grid, facts, index, reach)
        measured.append((math.inf if thickness is None else thickness, grid.center(index)))
    if not measured:
        return None, None
    measured.sort(key=lambda entry: entry[0])
    thickness, where = measured[min(len(measured) - 1, int(len(measured) * WALL_PERCENTILE))]
    return (thickness, where) if math.isfinite(thickness) else (None, None)


def side_key(a, b):
    return (a, b) if a < b else (b, a)


def is_sliver(mesh, corners, area):
    points = [mesh["vertices"][corner] for corner in corners]
    longest = max(math.dist(points[position], points[(position + 1) % 3]) for position in range(3))
    return longest == 0 or 2 * area / longest < SLIVER_WIDTH


def held_from_below(mesh, facts, faces, start, side):
    seen = set()
    waiting = [start]
    while waiting and len(seen) < SLIVERS_LOOKED_PAST:
        for index in faces.get(waiting.pop(), ()):
            if index in seen:
                continue
            seen.add(index)
            corners = mesh["triangles"][index]
            normal, area, _ = facts[index]
            if is_sliver(mesh, corners, area):
                waiting += [side_key(corners[position], corners[(position + 1) % 3]) for position in range(3)]
                continue
            lowest = min(mesh["vertices"][corner][2] for corner in corners)
            if lowest < side["lowest"] - HELD_DROP and normal[0] * side["inward"][0] + normal[1] * side["inward"][1] > FACES_THE_OVERHANG:
                return True
    return False


def towards_third_corner(start, end, third):
    along = [end[axis] - start[axis] for axis in range(3)]
    across = [third[axis] - start[axis] for axis in range(3)]
    share = dot(across, along) / (dot(along, along) or 1)
    x = across[0] - along[0] * share
    y = across[1] - along[1] * share
    size = math.hypot(x, y) or 1
    return (x / size, y / size)


def far_reaching_area(mesh, facts, hanging_areas):
    parent = {}

    def find(node):
        parent.setdefault(node, node)
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    triangles = mesh["triangles"]
    vertices = mesh["vertices"]
    for index in hanging_areas:
        a, b, c = triangles[index]
        root = find(a)
        parent[find(b)] = root
        parent[find(c)] = root
    areas = {}
    sides = {}
    for index, area in hanging_areas.items():
        corners = triangles[index]
        areas[find(corners[0])] = areas.get(find(corners[0]), 0.0) + area
        for position in range(3):
            a, b, c = corners[position], corners[(position + 1) % 3], corners[(position + 2) % 3]
            key = side_key(a, b)
            if key in sides:
                sides[key]["uses"] += 1
                continue
            sides[key] = {
                "uses": 1,
                "length": math.dist(vertices[a], vertices[b]),
                "lowest": min(vertices[a][2], vertices[b][2]),
                "inward": towards_third_corner(vertices[a], vertices[b], vertices[c]),
                "corner": a,
            }
    outline = {key: side for key, side in sides.items() if side["uses"] == 1}
    on_outline = {corner for key in outline for corner in key}
    faces = {}
    for index, corners in enumerate(triangles):
        if index in hanging_areas or not (corners[0] in on_outline or corners[1] in on_outline or corners[2] in on_outline):
            continue
        for position in range(3):
            faces.setdefault(side_key(corners[position], corners[(position + 1) % 3]), []).append(index)
    lengths = {}
    held = {}
    for key, side in outline.items():
        region = find(side["corner"])
        lengths[region] = lengths.get(region, 0.0) + side["length"]
        if held_from_below(mesh, facts, faces, key, side):
            held[region] = held.get(region, 0.0) + side["length"]

    def reaches_far(region, area):
        if held.get(region, 0.0) <= 0:
            return True
        limit = BRIDGE_REACH if held[region] >= lengths[region] * BRIDGE_HELD_SHARE else SHORT_OVERHANG_REACH
        return area / held[region] > limit

    return sum(area for region, area in areas.items() if reaches_far(region, area))


def plain_number(value, digits):
    text = f"{round(value, digits):.{digits}f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def describe_area(mm2):
    if mm2 >= 100:
        return f"{plain_number(mm2 / 100, 1)} cm²"
    return f"{plain_number(mm2, 1 if mm2 < 10 else 0)} mm²"


def print_issues(found, height, footprint, wall_limit):
    issues = []
    floating = found["floating_pieces"]
    contact = found["bed_contact_mm2"]
    overhang = found["overhang_mm2"]
    thinnest = found["thinnest_wall_mm"]
    if floating == 1:
        issues.append({"kind": "floating", "severity": "warning", "text": "1 piece floats above the plate with nothing under it and would print in mid-air."})
    elif floating:
        issues.append({"kind": "floating", "severity": "warning", "text": f"{floating} pieces float above the plate with nothing under them and would print in mid-air."})
    if contact < 1:
        issues.append({"kind": "bedContact", "severity": "warning", "text": "Nothing flat touches the plate, so the print has nothing to stick to. Give it a flat base, or turn it so a flat side faces down."})
    elif height > CONTACT_TALL_MM and (contact < CONTACT_WARNING_MM2 or contact < footprint * CONTACT_FOOTPRINT_SHARE):
        issues.append({"kind": "bedContact", "severity": "warning", "text": f"Only {describe_area(contact)} touches the plate, so it may come loose while printing. Add a brim or a wider flat base."})
    if found["far_reaching_overhang_mm2"] > OVERHANG_WARNING_MM2:
        issues.append({"kind": "overhang", "severity": "warning", "text": f"About {describe_area(overhang)} hangs in the air with nothing under it. The slicer adds supports there by itself, so it prints as it is.", "at": found["overhang_at"]})
    elif overhang >= OVERHANG_NOTE_MM2:
        issues.append({"kind": "overhang", "severity": "note", "text": f"About {describe_area(overhang)} hangs in the air with nothing under it. It only reaches out a little, so it usually prints fine, but its underside may look rough.", "at": found["overhang_at"]})
    if thinnest is not None and thinnest < wall_limit:
        issues.append({"kind": "thinWall", "severity": "warning", "text": f"Some walls are only {plain_number(thinnest, 2)} mm thick, thinner than two printed lines ({plain_number(wall_limit, 2)} mm). They may not print or will be fragile.", "at": found["thin_wall_at"]})
    if found["height_to_base"] > TALL_RATIO:
        issues.append({"kind": "tallNarrow", "severity": "warning", "text": f"Tall and narrow ({round(found['height_to_base'])} times taller than its base). It may wobble; add a brim."})
    return [issue for issue in issues if issue["severity"] == "warning"] + [issue for issue in issues if issue["severity"] == "note"]


def check_printability(mesh, nozzle=0.4):
    vertices = mesh["vertices"]
    triangles = mesh["triangles"]
    found = {"bed_contact_mm2": 0, "overhang_mm2": 0, "far_reaching_overhang_mm2": 0, "overhang_at": None, "floating_pieces": 0, "thinnest_wall_mm": None, "thin_wall_at": None, "height_to_base": 0, "issues": []}
    if not triangles:
        return found
    low, high = mesh_bounds(mesh)
    lowest = low[2]
    height = high[2] - low[2]
    wall_limit = nozzle * 2
    grid = TriangleGrid(mesh, low, high, wall_limit * 4) if len(triangles) <= GRID_TRIANGLE_LIMIT else None
    facts = []
    hanging = []
    contact = 0.0
    contact_box = [math.inf, math.inf, -math.inf, -math.inf]
    for index, (a, b, c) in enumerate(triangles):
        pa, pb, pc = vertices[a], vertices[b], vertices[c]
        normal, area = triangle_normal_and_area(pa, pb, pc)
        center_z = (pa[2] + pb[2] + pc[2]) / 3
        facts.append((normal, area, center_z))
        if area == 0:
            continue
        if normal[2] < BED_FACE_NORMAL_Z and max(pa[2], pb[2], pc[2]) - lowest <= CONTACT_GAP:
            contact += area
            for point in (pa, pb, pc):
                contact_box[0] = min(contact_box[0], point[0])
                contact_box[1] = min(contact_box[1], point[1])
                contact_box[2] = max(contact_box[2], point[0])
                contact_box[3] = max(contact_box[3], point[1])
        elif normal[2] < OVERHANG_NORMAL_Z and center_z - lowest > OVERHANG_CLEARANCE:
            hanging.append(index)
    overhang = 0.0
    weighted = [0.0, 0.0, 0.0]
    hanging_areas = {}
    for index in hanging:
        corners = tuple(vertices[corner] for corner in triangles[index])
        center = tuple(sum(corner[axis] for corner in corners) / 3 for axis in range(3))
        free, sampled = free_hanging_points(grid, facts, index) if grid is not None else ([center], 1)
        if not free:
            continue
        area = facts[index][1] * len(free) / sampled
        hanging_areas[index] = area
        overhang += area
        for axis in range(3):
            weighted[axis] += area * sum(point[axis] for point in free) / len(free)
    thinnest, thin_at = thinnest_wall(grid, facts, wall_limit * 4)
    base_side = min(contact_box[2] - contact_box[0], contact_box[3] - contact_box[1]) if contact > 0 else 0
    found.update(
        {
            "bed_contact_mm2": round(contact, 1),
            "overhang_mm2": round(overhang, 1),
            "far_reaching_overhang_mm2": round(far_reaching_area(mesh, facts, hanging_areas), 1),
            "overhang_at": [round(value / overhang, 2) for value in weighted] if overhang > 0 else None,
            "floating_pieces": floating_shells(shell_groups(mesh), lowest),
            "thinnest_wall_mm": None if thinnest is None else round(thinnest, 2),
            "thin_wall_at": None if thin_at is None else [round(value, 2) for value in thin_at],
            "height_to_base": round(height / base_side, 1) if base_side > 0 else 0,
        }
    )
    found["issues"] = print_issues(found, height, (high[0] - low[0]) * (high[1] - low[1]), wall_limit)
    return found


def paint_code(slot):
    if slot <= 1:
        return ""
    if slot < 3:
        return format(slot << 2, "X")
    return f"{min(slot - 3, 15):X}C"


CONTENT_TYPES_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    '<Default Extension="config" ContentType="text/xml"/></Types>\n'
)
RELS_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
    "</Relationships>\n"
)


def write_plate_3mf(mesh, target, name, bed_center):
    palette = colors_by_area(mesh)
    slots = {color: index + 1 for index, color in enumerate(palette)}
    low, high = mesh_bounds(mesh)
    offset = ((low[0] + high[0]) / 2, (low[1] + high[1]) / 2, low[2])
    vertex_xml = "".join(f'<vertex x="{x - offset[0]:.5f}" y="{y - offset[1]:.5f}" z="{z - offset[2]:.5f}"/>' for x, y, z in mesh["vertices"])
    faces = []
    for (a, b, c), color in zip(mesh["triangles"], mesh["colors"]):
        if a == b or b == c or a == c:
            continue
        paint = paint_code(slots[color])
        painted = f' paint_color="{paint}"' if paint else ""
        faces.append(f'<triangle v1="{a}" v2="{b}" v3="{c}"{painted}/>')
    safe_name = escape(name, {'"': "&quot;"})
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" '
        'xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">\n'
        '<metadata name="Application">BambuStudio-01.10.00.00</metadata>\n'
        '<metadata name="BambuStudio:3mfVersion">1</metadata>\n'
        f'<metadata name="Title">{safe_name}</metadata>\n'
        "<resources>\n"
        f'<object id="1" type="model"><mesh><vertices>{vertex_xml}</vertices><triangles>{"".join(faces)}</triangles></mesh></object>\n'
        '<object id="2" type="model"><components><component objectid="1"/></components></object>\n'
        "</resources>\n"
        f'<build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 {bed_center[0]:.3f} {bed_center[1]:.3f} 0" printable="1"/></build>\n'
        "</model>\n"
    )
    settings = (
        '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'
        '  <object id="2">\n'
        f'    <metadata key="name" value="{safe_name}"/>\n'
        '    <metadata key="extruder" value="1"/>\n'
        '    <part id="1" subtype="normal_part">\n'
        f'      <metadata key="name" value="{safe_name}"/>\n'
        '      <metadata key="extruder" value="1"/>\n'
        "    </part>\n"
        "  </object>\n"
        "  <plate>\n"
        '    <metadata key="plater_id" value="1"/>\n'
        '    <metadata key="locked" value="false"/>\n'
        "    <model_instance>\n"
        '      <metadata key="object_id" value="2"/>\n'
        '      <metadata key="instance_id" value="0"/>\n'
        "    </model_instance>\n"
        "  </plate>\n"
        "</config>\n"
    )
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", CONTENT_TYPES_XML)
        archive.writestr("_rels/.rels", RELS_XML)
        archive.writestr("3D/3dmodel.model", model)
        archive.writestr("Metadata/model_settings.config", settings)
    return palette


def render_failure(text):
    return {"ok": False, "errors": [text], "warnings": []}


def openscad_missing(openscad):
    return render_failure(f'OpenSCAD was not found at "{openscad}". It is the free program that turns the design into a 3D shape. Install it from openscad.org, or set its path in the plugin Config tab.')


def render_picture(openscad, folder, target, view, theme, should_stop, log_name, source=SCAD_NAME):
    args = [openscad]
    if is_modern_openscad(openscad):
        args += ["--backend=manifold"]
    args += ["-o", str(target), "--render", "--imgsize=900,675", f"--camera={VIEW_CAMERAS[view]}", "--viewall", "--autocenter", f"--colorscheme={COLOR_SCHEMES.get(theme, COLOR_SCHEMES['dark'])}", source]
    target.unlink(missing_ok=True)
    try:
        run_openscad(args, folder, target, folder / "out" / log_name, 300, should_stop)
    except OSError:
        target.unlink(missing_ok=True)
    return target if target.is_file() else None


def render_design(openscad, folder, revision, theme="dark", nozzle=0.4, should_stop=lambda: False):
    output = folder / "out"
    output.mkdir(exist_ok=True)
    raw = output / "render.3mf"
    raw.unlink(missing_ok=True)
    args = [openscad]
    if is_modern_openscad(openscad):
        args += ["--backend=manifold", "-O", "export-3mf/color-mode=model", "-O", "export-3mf/material-type=color"]
    args += ["-o", str(raw), SCAD_NAME]
    try:
        code, log = run_openscad(args, folder, raw, output / "render.log", 900, should_stop)
    except FileNotFoundError:
        return openscad_missing(openscad)
    errors, warnings = parse_openscad_log(log)
    if code == -1 and not should_stop():
        return render_failure("OpenSCAD took too long to render the model.")
    if code != 0 or not raw.is_file():
        return {"ok": False, "errors": errors or ["OpenSCAD could not render the model."], "warnings": warnings}
    mesh = read_3mf(raw)
    if not mesh["triangles"]:
        return {"ok": False, "errors": errors or ["The model is empty: nothing to print."], "warnings": warnings}
    low, high = mesh_bounds(mesh)
    preview = render_picture(openscad, folder, output / f"preview-{revision}.png", "3d", theme, should_stop, "preview.log")
    if preview is not None:
        shutil.copyfile(preview, folder / "preview.png")
    return {
        "ok": True,
        "errors": errors,
        "warnings": warnings,
        "mesh": mesh,
        "low": low,
        "high": high,
        "size": tuple(high[axis] - low[axis] for axis in range(3)),
        "colors": colors_by_area(mesh),
        "check": check_printability(mesh, nozzle),
        "preview": preview,
    }


def describe_check(check):
    if not check:
        return ""
    if not check["issues"]:
        return "Print check: no problems found."
    return "Print check:\n" + "\n".join(f"- {issue['severity'].upper()}: {issue['text']}" for issue in check["issues"])


def describe_render(result):
    lines = []
    if result["ok"]:
        size = result["size"]
        low = result["low"]
        lines.append(f"Render OK. Size: {size[0]:.1f} x {size[1]:.1f} x {size[2]:.1f} mm, {len(result['mesh']['triangles'])} triangles.")
        named = [color for color in result["colors"] if color]
        if named:
            lines.append(f"Colours: {', '.join(named)}.")
        if abs(low[2]) > 0.01:
            lines.append(f"Note: lowest point is z={low[2]:.2f}, not on the bed (z=0).")
        lines.append(describe_check(result.get("check")))
    else:
        lines.append("Render FAILED.")
    lines += [f"ERROR: {text}" for text in result["errors"]]
    lines += [f"WARNING: {text}" for text in result["warnings"][:20]]
    return "\n".join(line for line in lines if line)


def file_name(value):
    return str(value or "").replace("\\", "/").split("/")[-1]


def describe_tool(name, values):
    values = values if isinstance(values, dict) else {}
    target = file_name(values.get("file_path") or values.get("path") or values.get("pattern") or values.get("AbsolutePath") or values.get("TargetFile") or values.get("target_file") or "")
    command = str(values.get("command") or values.get("CommandLine") or values.get("cmd") or "")
    if re.search(r"read|view", name, re.I):
        return f"Reading {target}" if target else "Reading"
    if re.search(r"write|create", name, re.I):
        return f"Writing {target}" if target else "Writing"
    if re.search(r"replace|edit|patch", name, re.I):
        return f"Editing {target}" if target else "Editing"
    if re.search(r"terminal|command|shell|exec|bash", name, re.I):
        return f"Running: {command[:120]}" if command else "Running a command"
    if re.search(r"grep|search|find|list|glob", name, re.I):
        return f"Searching {target}" if target else "Searching"
    return name


def image_list(images):
    if not images:
        return ""
    return "\n\nImages for this request (open them with your file viewing tool):\n" + "\n".join(f"- {image['label']}: {image['path']}" for image in images)


def claude_invocation(request):
    settings = request["settings"]
    args = ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", AGENT_TOOLS, "--append-system-prompt", request["instructions"]]
    if request["session_id"]:
        args += ["--resume", request["session_id"]]
    if settings["claude_model"]:
        args += ["--model", settings["claude_model"]]
    if settings["claude_effort"]:
        args += ["--effort", settings["claude_effort"]]
    return args, f"{request['prompt']}{image_list(request['images'])}"


def claude_event(event, state, report):
    if event.get("session_id"):
        state["session_id"] = event["session_id"]
    content = (event.get("message") or {}).get("content")
    if event.get("type") == "assistant" and isinstance(content, list):
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "text" and (block.get("text") or "").strip():
                report("assistant", block["text"].strip())
            if block.get("type") == "tool_use":
                report("tool", describe_tool(block.get("name") or "", block.get("input") or {}))
    if event.get("type") == "result":
        state["is_error"] = bool(event.get("is_error"))
        if event.get("is_error") and event.get("result"):
            report("error", str(event["result"]))


def codex_invocation(request):
    settings = request["settings"]
    options = ["--json", "--skip-git-repo-check", "-c", 'sandbox_mode="workspace-write"', "-c", f"developer_instructions={json.dumps(request['instructions'])}"]
    if settings["codex_model"]:
        options += ["-m", settings["codex_model"]]
    effort = EFFORTS["codex"].get(settings["claude_effort"])
    if effort:
        options += ["-c", f'model_reasoning_effort="{effort}"']
    for image in request["images"]:
        options += ["-i", str(Path(request["folder"]) / image["path"])]
    args = ["exec", "resume", *options, request["session_id"], "-"] if request["session_id"] else ["exec", *options, "-"]
    labels = f"\n\nAttached images, in order: {'; '.join(image['label'] for image in request['images'])}" if request["images"] else ""
    return args, f"{request['prompt']}{labels}"


def codex_event(event, state, report):
    if event.get("type") == "thread.started" and event.get("thread_id"):
        state["session_id"] = event["thread_id"]
    item = event.get("item") or {}
    if event.get("type") == "item.started" and item.get("type") == "command_execution":
        report("tool", f"Running: {str(item.get('command') or '')[:120]}")
    if event.get("type") == "item.completed":
        if item.get("type") == "agent_message" and (item.get("text") or "").strip():
            report("assistant", item["text"].strip())
        if item.get("type") == "file_change":
            for change in item.get("changes") or []:
                verb = "Writing" if change.get("kind") == "add" else "Editing"
                report("tool", f"{verb} {file_name(change.get('path'))}")
        if item.get("type") == "error" and item.get("message") and "config.toml" not in item["message"]:
            report("info", item["message"])
    if event.get("type") == "turn.failed":
        state["is_error"] = True
        report("error", (event.get("error") or {}).get("message") or "Codex failed.")
    if event.get("type") == "error" and event.get("message"):
        state["is_error"] = True
        report("error", event["message"])


def flush_text(state, report):
    text = state["text"].strip()
    state["text"] = ""
    if text:
        report("assistant", text)


def grok_invocation(request):
    settings = request["settings"]
    prompt_file = Path(request["folder"]) / "out" / "ai-prompt.md"
    prompt_file.write_text(f"{request['prompt']}{image_list(request['images'])}", encoding="utf-8")
    args = ["--prompt-file", str(prompt_file), "--output-format", "streaming-json", "--rules", request["instructions"], "--no-subagents", "--permission-mode", "acceptEdits"]
    if settings["grok_model"]:
        args += ["-m", settings["grok_model"]]
    effort = EFFORTS["grok"].get(settings["claude_effort"])
    if effort:
        args += ["--reasoning-effort", effort]
    if request["session_id"]:
        args += ["--resume", request["session_id"]]
    return args, None


def grok_event(event, state, report):
    if event.get("type") == "text" and isinstance(event.get("data"), str):
        state["text"] += event["data"]
    if event.get("type") == "tool_call":
        flush_text(state, report)
        report("tool", describe_tool(str(event.get("toolName") or event.get("title") or ""), event.get("rawInput")))
    if event.get("type") == "end":
        flush_text(state, report)
        if event.get("sessionId"):
            state["session_id"] = event["sessionId"]
        if event.get("stopReason") and event["stopReason"] not in ("end_turn", "stop", "max_turns"):
            state["is_error"] = True
    if event.get("type") == "error":
        flush_text(state, report)
        state["is_error"] = True
        report("error", str(event.get("message") or event.get("data") or "Grok failed."))


def agy_invocation(request):
    settings = request["settings"]
    full_prompt = f"<app_instructions>\n{request['instructions']}\n</app_instructions>\n\n<user_request>\n{request['prompt']}{image_list(request['images'])}\n</user_request>"
    args = ["-p", full_prompt, "--output-format", "stream-json", "--disable-slash-commands", "--mode", "accept-edits"]
    if settings["agy_model"]:
        args += ["--model", settings["agy_model"]]
    effort = EFFORTS["agy"].get(settings["claude_effort"])
    if effort:
        args += ["--effort", effort]
    if request["session_id"]:
        args += ["--conversation", request["session_id"]]
    return args, None


def agy_event(event, state, report):
    if event.get("event") == "init" and event.get("conversation_id"):
        state["session_id"] = event["conversation_id"]
    step = event.get("step_update")
    if event.get("event") == "step_update" and isinstance(step, dict):
        if step.get("conversation_id"):
            state["session_id"] = step["conversation_id"]
        if step.get("step_type") == "agent_response":
            if isinstance(step.get("text_delta"), str):
                state["text"] += step["text_delta"]
            if step.get("state") == "DONE":
                flush_text(state, report)
        if step.get("step_type") == "tool" and step.get("state") == "ACTIVE":
            report("tool", describe_tool(str(step.get("tool_name") or ""), (step.get("tool_info") or {}).get("parameters")))
    result = event.get("result")
    if event.get("event") == "result" and isinstance(result, dict):
        flush_text(state, report)
        if result.get("conversation_id"):
            state["session_id"] = result["conversation_id"]
        if result.get("status") and result["status"] != "SUCCESS":
            state["is_error"] = True
            report("error", str(result.get("error") or result.get("response") or f"Antigravity finished with status {result['status']}"))
    if event.get("event") == "error":
        state["is_error"] = True
        report("error", str((event.get("error") or {}).get("message") if isinstance(event.get("error"), dict) else event.get("message") or "Antigravity failed."))


AGENTS = {
    "claude": (claude_invocation, claude_event),
    "codex": (codex_invocation, codex_event),
    "grok": (grok_invocation, grok_event),
    "agy": (agy_invocation, agy_event),
}


def run_agent(provider, settings, folder, prompt, session_id, instructions, images, report, track_process):
    invocation, handle = AGENTS[provider]
    name = PROVIDER_NAMES[provider]
    executable = settings[f"{provider}_path"]
    output = folder / "out"
    output.mkdir(exist_ok=True)
    args, stdin_text = invocation({"settings": settings, "folder": folder, "prompt": prompt, "instructions": instructions, "session_id": session_id, "images": images})
    state = {"session_id": session_id, "is_error": False, "text": ""}
    stray = []
    with open(output / "agent-errors.log", "w", encoding="utf-8") as error_log:
        try:
            process = subprocess.Popen(
                [executable, *args],
                cwd=folder,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=error_log,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=NO_WINDOW,
                shell=executable.lower().endswith((".cmd", ".bat")),
            )
        except FileNotFoundError:
            report("error", f'{name} was not found at "{executable}". Install it, or pick another assistant in the panel settings.')
            return {"session_id": session_id, "is_error": True}
        track_process(process)
        if stdin_text is not None:
            process.stdin.write(stdin_text)
        process.stdin.close()
        for line in process.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                if not line.lower().startswith("reading additional input from stdin"):
                    stray.append(line)
                continue
            if isinstance(event, dict):
                handle(event, state, report)
        code = process.wait()
        track_process(None)
    flush_text(state, report)
    if code != 0 and not state["is_error"]:
        state["is_error"] = True
        detail = (output / "agent-errors.log").read_text(encoding="utf-8", errors="replace").strip() or "\n".join(stray[-6:])
        report("error", detail[-1500:] or f"{name} exited with code {code}.")
    return {"session_id": state["session_id"], "is_error": state["is_error"]}


def escape_cstyle(values):
    parts = []
    for value in values:
        if any(character in value for character in ' ;\t\\"\r\n'):
            body = value.replace("\\", "\\\\").replace('"', '\\"').replace("\r", "\r").replace("\n", "\n")
            parts.append(f'"{body}"')
        else:
            parts.append(value)
    return ";".join(parts)


def orca_window(process_id):
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    user32.GetPropW.restype = wintypes.HANDLE
    user32.GetPropW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
    marked = []
    plain = []
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def visit(window, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
        if owner.value != process_id:
            return True
        name = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(window, name, 64)
        if name.value != "wxWindowNR":
            return True
        if user32.GetPropW(window, "Instance_Hash_Minor") or user32.GetPropW(window, "Instance_Hash_Major"):
            marked.append(window)
        elif user32.IsWindowVisible(window):
            plain.append(window)
        return True

    user32.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    user32.EnumWindows(callback_type(visit), 0)
    candidates = marked or plain
    return candidates[0] if candidates else None


def send_to_window(path, process_id):
    import ctypes
    from ctypes import wintypes

    window = orca_window(process_id)
    if window is None:
        return False

    class CopyData(ctypes.Structure):
        _fields_ = [("dwData", ctypes.c_size_t), ("cbData", wintypes.DWORD), ("lpData", ctypes.c_void_p)]

    text = ctypes.create_unicode_buffer(escape_cstyle(["orca-slicer", str(path)]))
    payload = CopyData(1, ctypes.sizeof(text), ctypes.cast(text, ctypes.c_void_p))
    outcome = ctypes.c_size_t(0)
    user32 = ctypes.windll.user32
    user32.SendMessageTimeoutW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p, wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
    sent = user32.SendMessageTimeoutW(window, WM_COPYDATA, 0, ctypes.byref(payload), SMTO_ABORTIFHUNG, 15000, ctypes.byref(outcome))
    return bool(sent)


def send_to_new_instance(path):
    executable = os.readlink("/proc/self/exe") if sys.platform.startswith("linux") else sys.executable
    subprocess.Popen([executable, str(path)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return False


def send_to_running_orca(path):
    if sys.platform == "win32":
        return send_to_window(path, os.getpid())
    return send_to_new_instance(path)


def reveal_in_file_manager(path):
    target = str(path)
    if sys.platform == "win32":
        subprocess.Popen(["explorer", f"/select,{target}" if Path(target).is_file() else target], creationflags=NO_WINDOW)
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R" if Path(target).is_file() else "", target])
    else:
        subprocess.Popen(["xdg-open", str(Path(target).parent if Path(target).is_file() else target)])


def numbers_in(value):
    return [float(number) for number in re.findall(r"-?\d+(?:\.\d+)?", str(value))]


def config_text(bundle, key):
    try:
        return str(bundle.full_config_value(key) or "")
    except Exception:
        return ""


def printer_facts():
    facts = {"name": "", "bed": (250.0, 250.0), "center": (125.0, 125.0), "height": 250.0, "filaments": 1, "nozzle": 0.4, "layer": 0.0, "materials": []}
    try:
        bundle = orca.host.preset_bundle()
        facts["name"] = bundle.current_printer_preset().name
        area = numbers_in(bundle.full_config_value("printable_area"))
        xs = area[0::2]
        ys = area[1::2]
        if xs and ys:
            facts["bed"] = (max(xs) - min(xs), max(ys) - min(ys))
            facts["center"] = ((max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2)
        height = numbers_in(bundle.full_config_value("printable_height"))
        if height:
            facts["height"] = height[0]
        facts["filaments"] = max(1, len(bundle.current_filament_preset_names()))
    except Exception:
        return facts
    nozzle = numbers_in(config_text(bundle, "nozzle_diameter"))
    if nozzle and 0.1 <= nozzle[0] <= 2:
        facts["nozzle"] = nozzle[0]
    layer = numbers_in(config_text(bundle, "layer_height"))
    if layer and 0.02 <= layer[0] <= 1.5:
        facts["layer"] = layer[0]
    materials = [name.strip() for name in re.split(r"[;,]", config_text(bundle, "filament_type").replace('"', "")) if name.strip()]
    facts["materials"] = list(dict.fromkeys(materials))[: facts["filaments"]]
    return facts


def system_prompt(facts, settings):
    printer = f"the user's printer ({facts['name']})" if facts["name"] else "the user's printer"
    plate = (
        f"The build volume of {printer} is {facts['bed'][0]:.0f} x {facts['bed'][1]:.0f} x {facts['height']:.0f} mm (X x Y x Z) "
        f"and it has {facts['filaments']} filament(s) loaded. Every printable piece must fit inside it."
    )
    machine = [f"The nozzle is {facts['nozzle']:g} mm wide, so one printed line is about that wide: make walls a whole number of lines and at least {max(1.2, facts['nozzle'] * 3):g} mm."]
    if facts["layer"]:
        machine.append(f"Layers are {facts['layer']:g} mm high, so heights of small features should be a multiple of that.")
    if facts["materials"]:
        machine.append(f"Loaded material: {', '.join(facts['materials'])}. Let it guide clips, hinges and snap fits (PLA is stiff and snaps, PETG and ABS bend a little, TPU is rubbery).")
    clearance = float(settings.get("fit_clearance") or 0)
    fit = f"The user measured the fit on this printer: use {clearance:g} mm of clearance between parts that slide or press together, instead of the usual 0.2 to 0.4 mm." if clearance > 0 else ""
    custom = f"Instructions from the user:\n{settings['instructions'].strip()}" if settings.get("instructions", "").strip() else ""
    return "\n\n".join(part for part in (BASE_PROMPT, plate, " ".join(machine), fit, custom) if part)


def current_plater():
    try:
        return orca.host.plater()
    except Exception:
        return None


def direct_plater():
    plater = current_plater()
    return plater if plater is not None and hasattr(plater, "replace_object") else None


def storage_root():
    try:
        return Path(orca.host.plugin.storage())
    except Exception:
        return PLUGIN_DIR.parent / "plugin_data" / PLUGIN_DIR.name


def object_name(text):
    words = re.sub(r"[^\w\s-]", "", text).split()
    while words and words[0].lower() in FILLER_WORDS:
        words.pop(0)
    return " ".join(words[:5])[:40] or "AI design"


def file_stem(title):
    return re.sub(r"[^\w-]+", "-", title).strip("-") or "design"


def format_mm(value):
    return f"{value:.1f}".rstrip("0").rstrip(".")


def size_text(size):
    return " × ".join(format_mm(value) for value in size) + " mm"


def duration_text(seconds):
    minutes = max(1, round(seconds / 60))
    hours, minutes = divmod(minutes, 60)
    if hours and minutes:
        return f"{hours} h {minutes} min"
    return f"{hours} h" if hours else f"{minutes} min"


def describe_slice(summary):
    grams = summary["filament_grams"]
    metres = summary["filament_mm"] / 1000
    printed = summary["model_mm3"] + summary["support_mm3"]
    share = summary["support_mm3"] / printed if printed > 0 else 0
    supports = f"yes, about {max(1, round(share * 100))}% of the plastic" if summary["support_used"] and share > 0 else "yes" if summary["support_used"] else "none"
    parts = [f"Print time: {duration_text(summary['print_seconds'])}", f"Filament: {grams:.0f} g ({metres:.1f} m)", f"Supports: {supports}"]
    if summary["toolchanges"]:
        parts.append(f"Colour changes: {summary['toolchanges']}")
    if summary["cost"] > 0:
        parts.append(f"Material cost: {summary['cost']:.2f}")
    if summary["toolpath_outside"]:
        parts.append("Part of the print is outside the printable area")
    return " · ".join(parts)


def wants_print_check(texts):
    return any(re.search(r"\[\[\s*check print\s*\]\]", text, re.I) for text in texts)


def decode_data_url(data_url):
    header, _, payload = str(data_url).partition(",")
    if not payload or "base64" not in header:
        return None
    try:
        return base64.b64decode(payload)
    except ValueError:
        return None


def modified_time(path):
    try:
        return path.stat().st_mtime
    except OSError:
        return 0


def unique_path(folder, name):
    safe = re.sub(r"[^\w.\- ]+", "-", Path(name).name).strip(" .") or "file"
    stem, suffix = Path(safe).stem or "file", Path(safe).suffix
    candidate = folder / safe
    counter = 2
    while os.path.lexists(candidate):
        candidate = folder / f"{stem}-{counter}{suffix}"
        counter += 1
    return candidate


def write_new_file(folder, name, data):
    folder.mkdir(exist_ok=True)
    target = unique_path(folder, name)
    with open(target, "xb") as handle:
        handle.write(data)
    return target


def clean_settings(values):
    cleaned = {}
    if not isinstance(values, dict):
        return cleaned
    if values.get("provider") in ("auto", *PROVIDER_ORDER):
        cleaned["provider"] = values["provider"]
    for key in ("claude_model", "codex_model", "grok_model", "agy_model", "instructions"):
        if isinstance(values.get(key), str):
            cleaned[key] = values[key][:4000]
    if values.get("claude_effort") in ("", "low", "medium", "high", "xhigh", "max"):
        cleaned["claude_effort"] = values["claude_effort"]
    if isinstance(values.get("fit_clearance"), (int, float)) and not isinstance(values.get("fit_clearance"), bool):
        cleaned["fit_clearance"] = min(1.0, max(0.0, float(values["fit_clearance"])))
    return cleaned


class Session:
    def __init__(self):
        self.panel = None
        self.root = None
        self.folder = None
        self.theme = "dark"
        self.busy = False
        self.status = ""
        self.started = 0
        self.process = None
        self.stopping = False
        self.templates = None
        self.asked_for_openscad = False
        self.idle = threading.Event()
        self.idle.set()
        self.saving = threading.Lock()
        self.reset_design()

    def reset_design(self):
        self.messages = []
        self.sessions = {}
        self.revision = 0
        self.title = ""
        self.versions = []
        self.cursor = -1
        self.links = []
        self.plate_name = ""
        self.placed_revision = 0
        self.placed_center = [0.0, 0.0]
        self.adopted = False
        self.source = None
        self.outside_change = ""
        self.slice = None
        self.may_relink = False

    def open_panel(self):
        if self.panel is not None and self.panel.is_open():
            self.panel.show()
            return
        self.panel = orca.host.ui.create_dock_panel(html=load_page(), title=PLUGIN_TITLE, width=380, height=680, on_message=self.on_message, on_close=self.on_close, dock="right")

    def on_close(self):
        self.panel = None

    def storage(self):
        if self.root is None:
            self.root = storage_root()
        return self.root

    def designs_root(self):
        return self.storage() / "designs"

    def post(self, payload):
        panel = self.panel
        if panel is None:
            return
        try:
            panel.post(payload)
        except Exception:
            return

    def stored_settings(self):
        try:
            return clean_settings(json.loads((self.storage() / "settings.json").read_text(encoding="utf-8")))
        except (OSError, ValueError):
            return {}

    def settings(self):
        settings = dict(DEFAULT_SETTINGS)
        capability = AiDesignerPanel.instance
        try:
            configured = json.loads(capability.get_config() or "{}") if capability is not None else {}
        except Exception:
            configured = {}
        settings.update({key: value for key, value in configured.items() if key in DEFAULT_SETTINGS and value not in ("", None)})
        settings.update({key: value for key, value in self.stored_settings().items() if key in PANEL_SETTINGS})
        for provider in PROVIDER_ORDER:
            settings[f"{provider}_path"] = settings[f"{provider}_path"] or detect_agent(provider)
        settings["openscad_path"] = settings["openscad_path"] or detect_openscad([self.storage()])
        return settings

    def save_settings(self, values):
        stored = {**self.stored_settings(), **clean_settings(values)}
        self.storage().mkdir(parents=True, exist_ok=True)
        (self.storage() / "settings.json").write_text(json.dumps(stored, indent=2), encoding="utf-8")

    def provider(self, settings):
        chosen = settings["provider"]
        if chosen in AGENTS:
            return chosen
        return next((provider for provider in PROVIDER_ORDER if is_available(settings[f"{provider}_path"])), "claude")

    def chat_file(self):
        return self.folder / "chat.json"

    def save(self):
        if self.folder is None:
            return
        state = {
            "messages": self.messages,
            "sessions": self.sessions,
            "revision": self.revision,
            "title": self.title,
            "versions": self.versions,
            "cursor": self.cursor,
            "plate_name": self.plate_name,
            "placed_revision": self.placed_revision,
            "placed_center": self.placed_center,
            "adopted": self.adopted,
            "source": self.source,
            "slice": self.slice,
        }
        with self.saving:
            draft = self.folder / "chat.json.new"
            draft.write_text(json.dumps(state), encoding="utf-8")
            os.replace(draft, self.chat_file())

    def load_design(self, folder):
        self.reset_design()
        self.folder = folder
        try:
            state = json.loads(self.chat_file().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            state = {}
        self.messages = [{"role": "info", "text": f"Model: {message.get('text', '')}"} if message.get("role") == "preview" else message for message in state.get("messages", [])]
        self.sessions = state.get("sessions") or ({"claude": state["claude_session"]} if state.get("claude_session") else {})
        self.revision = state.get("revision", 0)
        self.title = state.get("title", "")
        self.versions = state.get("versions", [])
        self.cursor = min(state.get("cursor", len(self.versions) - 1), len(self.versions) - 1)
        self.plate_name = state.get("plate_name", "")
        self.placed_revision = state.get("placed_revision", 0)
        self.placed_center = state.get("placed_center") or [0.0, 0.0]
        self.adopted = bool(state.get("adopted"))
        self.source = state.get("source")
        self.slice = state.get("slice")
        self.may_relink = True

    def design_folders(self):
        designs = self.designs_root()
        if not designs.is_dir():
            return []
        return sorted((entry for entry in designs.iterdir() if (entry / "chat.json").is_file()), key=lambda entry: entry.name)

    def ensure_folder(self):
        if self.folder is not None:
            return
        existing = self.design_folders()
        if existing:
            self.load_design(existing[-1])
        else:
            self.start_new_design()

    def start_new_design(self):
        designs = self.designs_root()
        designs.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        folder = designs / stamp
        counter = 2
        while folder.exists():
            folder = designs / f"{stamp}-{counter}"
            counter += 1
        folder.mkdir(parents=True)
        self.reset_design()
        self.folder = folder
        self.save()

    def list_designs(self):
        listed = []
        for folder in reversed(self.design_folders()):
            try:
                state = json.loads((folder / "chat.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                state = {}
            if not state.get("messages") and not state.get("versions") and folder != self.folder:
                continue
            listed.append({"id": folder.name, "title": state.get("title") or "Untitled design", "time": modified_time(folder / "chat.json"), "current": folder == self.folder})
        return listed[:40]

    def scad_path(self):
        return self.folder / SCAD_NAME

    def read_code(self):
        try:
            return self.scad_path().read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def write_code(self, code):
        self.scad_path().write_text(code, encoding="utf-8")

    def ensure_library(self):
        for relative, library in library_files().items():
            target = self.folder / relative
            try:
                if target.is_file() and target.read_text(encoding="utf-8") == library:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(library, encoding="utf-8")
            except OSError:
                continue

    def current_version(self):
        return self.versions[self.cursor] if 0 <= self.cursor < len(self.versions) else None

    def version_code(self, version):
        try:
            return (self.folder / "versions" / f"{version['revision']}.scad").read_text(encoding="utf-8")
        except OSError:
            return None

    def plate_file(self, version):
        return self.folder / "out" / f"plate-{version['revision']}.3mf"

    def preview_state(self):
        version = self.current_version()
        if version is None:
            return None
        return {
            "revision": version["revision"],
            "label": version["label"],
            "size": size_text(version["size"]),
            "fits": version.get("fits", True),
            "check": version.get("check"),
            "colors": [color for color in version.get("colors", []) if color],
            "placed": self.on_plate(version["revision"]),
            "has_image": (self.folder / "out" / f"preview-{version['revision']}.png").is_file(),
            "slice": self.slice["text"] if self.slice and self.slice.get("revision") == version["revision"] else "",
        }

    def host_abilities(self):
        plater = current_plater()
        return {
            "plate": plater is not None and hasattr(plater, "replace_object"),
            "edit": plater is not None and hasattr(plater, "export_object_stl"),
            "slice": plater is not None and hasattr(plater, "start_slice"),
        }

    def state(self):
        settings = self.settings()
        version = self.current_version()
        dirty = version is not None and self.version_code(version) not in (None, self.read_code())
        return {
            "type": "state",
            "design": {"id": self.folder.name if self.folder else "", "title": self.title, "adopted": self.adopted},
            "messages": self.messages,
            "busy": self.busy,
            "status": self.status,
            "started": self.started,
            "preview": self.preview_state(),
            "params": describe_parameters(self.read_code()) if self.folder else [],
            "can_undo": self.cursor > 0 or dirty,
            "can_redo": self.cursor < len(self.versions) - 1,
            "revisions": [entry["revision"] for entry in self.versions],
            "designs": self.list_designs(),
            "host": self.host_abilities(),
            "settings": {key: settings[key] for key in PANEL_SETTINGS},
            "providers": [{"id": provider, "label": PROVIDER_NAMES[provider], "found": is_available(settings[f"{provider}_path"])} for provider in PROVIDER_ORDER],
            "provider": self.provider(settings),
            "openscad": is_available(settings["openscad_path"]),
            "can_get_openscad": sys.platform == "win32",
        }

    def post_state(self):
        self.post(self.state())

    def post_templates(self):
        if self.templates is None:
            self.templates = load_templates()
        self.post({"type": "templates", "templates": [{key: template[key] for key in ("id", "title", "summary", "image")} for template in self.templates]})

    def add_message(self, role, text, **extra):
        message = {"role": role, "text": text, **extra}
        self.messages.append(message)
        self.save()
        self.post({"type": "message", "message": message})
        return message

    def set_status(self, status):
        self.status = status
        self.post({"type": "busy", "busy": self.busy, "status": status, "started": self.started})

    def track_process(self, process):
        self.process = process
        if process is not None and self.stopping:
            kill_tree(process)

    def should_stop(self):
        return self.stopping

    def run_job(self, status, work):
        if self.busy:
            return False
        self.stopping = False
        self.busy = True
        self.idle.clear()
        self.started = time.time()
        self.set_status(status)

        def guarded():
            try:
                work()
            except Exception as error:
                self.add_message("error", f"{type(error).__name__}: {error}")
            finally:
                if self.stopping:
                    self.add_message("info", "Stopped.")
                self.process = None
                self.status = ""
                self.save()
                self.busy = False
                self.post_state()
                self.idle.set()

        threading.Thread(target=guarded, daemon=True).start()
        return True

    def stop(self):
        self.stopping = True
        process = self.process
        if process is not None:
            try:
                kill_tree(process)
            except OSError:
                return

    def on_message(self, message):
        message = message if isinstance(message, dict) else {}
        command = message.get("command")
        if command == "ready":
            self.theme = "light" if message.get("theme") == "light" else "dark"
            self.ensure_folder()
            self.find_placed_object()
            self.post_state()
            self.post_templates()
            if not self.asked_for_openscad:
                self.asked_for_openscad = True
                self.get_openscad()
        elif command == "stop":
            self.stop()
        elif command == "image":
            self.send_image(message.get("revision"), str(message.get("view") or "3d"))
        elif command == "settings":
            self.save_settings(message.get("values"))
            self.post_state()
        elif command == "objects":
            self.post_objects()
        elif command == "open_folder":
            self.open_folder()
        elif command == "get_openscad":
            self.get_openscad()
        elif self.busy:
            return
        elif command == "send":
            self.start_turn(str(message.get("text") or ""), message.get("attachments") or [])
        elif command == "new":
            self.start_new_design()
            self.post_state()
        elif command == "open_design":
            self.open_design(str(message.get("id") or ""))
        elif command == "delete_design":
            self.delete_design(str(message.get("id") or ""))
        elif command == "template":
            self.start_from_template(str(message.get("id") or ""))
        elif command == "set_param":
            self.change_parameter(str(message.get("name") or ""), message.get("value"))
        elif command == "undo":
            self.step_version(-1)
        elif command == "redo":
            self.step_version(1)
        elif command == "restore":
            self.restore_revision(message.get("revision"))
        elif command == "add_to_plate":
            self.add_to_plate()
        elif command == "check_print":
            self.run_job("Slicing the plate", self.check_print)
        elif command == "adopt":
            self.adopt_object(message.get("id"))
        elif command == "export":
            self.run_job("Packing the design", self.export_bundle)

    def get_openscad(self):
        if sys.platform != "win32" or is_available(self.settings()["openscad_path"]):
            return
        root = self.storage()
        waiting = "Getting OpenSCAD, the free program that draws your design…"

        def fetch():
            try:
                download_openscad(root, lambda percent: self.set_status(f"{waiting} {percent}%"), self.should_stop)
            except Exception as error:
                self.add_message("error", f"Could not get OpenSCAD automatically: {error}\nYou can install it yourself from openscad.org/downloads.html.")

        self.run_job(waiting, fetch)

    def design_folder(self, design_id):
        return next((folder for folder in self.design_folders() if folder.name == design_id), None)

    def open_design(self, design_id):
        folder = self.design_folder(design_id)
        if folder is not None:
            self.load_design(folder)
            self.find_placed_object()
        self.post_state()

    def delete_design(self, design_id):
        folder = self.design_folder(design_id)
        if folder is None:
            return
        was_current = folder == self.folder
        shutil.rmtree(folder, ignore_errors=True)
        if was_current:
            self.folder = None
            self.ensure_folder()
        self.post_state()

    def send_image(self, revision, view):
        if self.folder is None or view not in VIEW_CAMERAS:
            return
        try:
            revision = int(revision)
        except (TypeError, ValueError):
            return
        folder = self.folder
        key = f"{folder.name}:{revision}:{view}"
        target = folder / "out" / (f"preview-{revision}.png" if view == "3d" else f"view-{revision}-{view}.png")
        if target.is_file():
            self.post({"type": "image", "key": key, "data": image_data_url(target)})
            return
        version = next((entry for entry in self.versions if entry["revision"] == revision), None)
        code = self.version_code(version) if version is not None else None
        if code is None:
            self.post({"type": "image", "key": key, "data": ""})
            return
        openscad = self.settings()["openscad_path"]
        theme = self.theme

        def render():
            source = folder / f".view-{revision}-{view}.scad"
            try:
                source.write_text(code, encoding="utf-8")
                made = render_picture(openscad, folder, target, view, theme, lambda: False, f"view-{view}.log", source.name)
            except OSError:
                made = None
            finally:
                source.unlink(missing_ok=True)
            self.post({"type": "image", "key": key, "data": image_data_url(made) if made else ""})

        threading.Thread(target=render, daemon=True).start()

    def save_attachments(self, attachments):
        images = []
        notes = []
        for entry in attachments if isinstance(attachments, list) else []:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get("name") or "file")
            data = decode_data_url(entry.get("data"))
            if data is None or len(data) > MAX_ATTACHMENT_BYTES:
                self.add_message("error", f"Could not attach {name}.")
                continue
            suffix = Path(name).suffix.lower()
            if suffix in IMAGE_SUFFIXES or str(entry.get("data", "")).startswith("data:image/") and suffix != ".svg":
                target = write_new_file(self.folder / "attachments", name if suffix in IMAGE_SUFFIXES else f"{Path(name).stem}.png", data)
                kind = "the user's drawing on a picture of the model" if entry.get("sketch") else "picture from the user"
                images.append({"label": f"Image {len(images) + 1} ({kind}): {name}", "path": f"attachments/{target.name}", "name": name})
            elif suffix in MODEL_SUFFIXES:
                target = write_new_file(self.folder / "assets", name, data)
                usage = f'linear_extrude(height) import("assets/{target.name}")' if suffix in (".svg", ".dxf") else f'import("assets/{target.name}")'
                notes.append(f"- {name}: saved as assets/{target.name}. Use it with {usage} if it should become part of the design.")
            else:
                target = write_new_file(self.folder / "attachments", name, data)
                notes.append(f"- {name}: saved as attachments/{target.name}. Open it with your file tools if it is relevant.")
        return images, ("The user shared these files:\n" + "\n".join(notes)) if notes else ""

    def model_note(self):
        notes = []
        version = self.current_version()
        if version is not None and version.get("note"):
            notes.append(f"[State of the model before this request]\n{version['note']}")
        if self.source:
            size = self.source.get("size") or [0, 0, 0]
            notes.append(
                f'[The model started as the user\'s own object "{self.source.get("name", "")}" from the plate, saved as {self.source.get("file", "")}: '
                f"{size[0]:.1f} x {size[1]:.1f} x {size[2]:.1f} mm, centred on the origin in X and Y and resting on z = 0.]"
            )
        if self.slice and version is not None and self.slice.get("revision") == version["revision"]:
            notes.append(f"[Last print check of the whole plate] {self.slice['text']}")
        if self.outside_change:
            notes.append(f"[{self.outside_change} model.scad on disk is the truth: read it again before editing.]")
        return "\n\n".join(notes)

    def start_turn(self, text, attachments):
        text = text.strip()
        if (not text and not attachments) or self.busy:
            return
        self.ensure_folder()
        text = text or "Use the attached files for the design."
        settings = self.settings()
        facts = printer_facts()
        if not self.title:
            self.title = object_name(text)
        self.run_job("Thinking", lambda: self.converse(text, attachments, settings, facts))

    def converse(self, text, attachments, settings, facts):
        (self.folder / "out").mkdir(exist_ok=True)
        if not self.scad_path().is_file():
            self.write_code("")
        self.ensure_library()
        images, file_note = self.save_attachments(attachments)
        self.add_message("user", text, images=[image["name"] for image in images])
        self.post_state()
        provider = self.provider(settings)
        instructions = system_prompt(facts, settings)
        prompt = "\n\n".join(part for part in (text, file_note, self.model_note()) if part)
        self.outside_change = ""
        label = text if len(text) <= 60 else f"{text[:57]}..."
        last_code = self.read_code()
        fixes = 0
        slices = 0
        first = True
        while True:
            texts = []

            def report(role, said):
                if role == "assistant":
                    texts.append(said)
                    if wants_print_check([said]):
                        return
                if role == "tool":
                    self.set_status(said)
                self.add_message(role, said)

            self.set_status("Thinking")
            result = run_agent(provider, settings, self.folder, prompt, self.sessions.get(provider), instructions, images if first else [], report, self.track_process)
            first = False
            self.sessions[provider] = None if result["is_error"] else result["session_id"]
            self.save()
            if self.stopping or result["is_error"]:
                return
            code = self.read_code()
            if code != last_code and code.strip():
                rendered = self.render_current(label, facts, settings)
                if self.stopping:
                    return
                if not rendered["ok"]:
                    note = describe_render(rendered)
                    if fixes == MAX_FIX_ROUNDS:
                        self.add_message("error", f"The model still does not render. Press Undo to go back to the last working version.\n{note}")
                        return
                    fixes += 1
                    self.add_message("info", "The model does not render yet; asking the assistant to fix it.")
                    prompt = f"The model fails to render. Fix it.\n\n{note}"
                    continue
                last_code = code
            if wants_print_check(texts) and slices < MAX_SLICE_ROUNDS:
                slices += 1
                self.set_status("Slicing the plate")
                summary = self.check_print()
                if self.stopping:
                    return
                prompt = f"Print check of the whole plate: {summary}\n\nNow answer the user or continue with their request." if summary else "The plate could not be sliced, so there are no print numbers. Tell the user in one sentence and suggest they press Slice in OrcaSlicer to see why."
                continue
            return

    def render_current(self, label, facts, settings):
        self.set_status("Rendering the model")
        self.revision += 1
        rendered = render_design(settings["openscad_path"], self.folder, self.revision, self.theme, facts["nozzle"], self.should_stop)
        if self.stopping or not rendered["ok"]:
            return rendered
        self.record_version(rendered, label, facts)
        return rendered

    def record_version(self, rendered, label, facts):
        revision = self.revision
        size = rendered["size"]
        low, high = rendered["low"], rendered["high"]
        (self.folder / "versions").mkdir(exist_ok=True)
        (self.folder / "versions" / f"{revision}.scad").write_text(self.read_code(), encoding="utf-8")
        version = {
            "revision": revision,
            "label": label,
            "time": time.time(),
            "size": list(size),
            "center": [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2],
            "fits": size[0] <= facts["bed"][0] and size[1] <= facts["bed"][1] and size[2] <= facts["height"],
            "check": rendered["check"],
            "note": describe_render(rendered),
        }
        version["colors"] = write_plate_3mf(rendered["mesh"], self.plate_file(version), self.title or "AI design", facts["center"])
        self.versions = self.versions[: self.cursor + 1] + [version]
        self.cursor = len(self.versions) - 1
        self.slice = None
        try:
            placed = self.place_on_plate(version)
        except Exception as error:
            placed = False
            self.add_message("error", f"The design is ready but could not be put on the plate: {error}")
        self.add_message("version", label, revision=revision, size=size_text(size), placed=placed)
        if not version["fits"]:
            self.add_message("info", f"This is bigger than the print volume ({facts['bed'][0]:.0f} × {facts['bed'][1]:.0f} × {facts['height']:.0f} mm).\n[[option: Split it into pieces that fit and join together]]\n[[option: Make it smaller so it fits]]")
        if placed and len(version["colors"]) > 1:
            slots = ", ".join(f"filament {index + 1} = {color or 'default'}" for index, color in enumerate(version["colors"]))
            self.add_message("info", f"Colours are painted on the model: {slots}.")
        self.save()
        self.post_state()

    def remember_link(self, object_id, center, revision, baked=False):
        kept = [link for link in self.links if link["id"] != object_id][-30:]
        self.links = kept + [{"id": object_id, "center": list(center), "revision": revision, "baked": baked}]

    def current_link(self, plater):
        if not hasattr(plater, "plate_objects"):
            return self.links[-1] if self.links else None
        objects = list(plater.plate_objects())
        present = {entry["id"] for entry in objects}
        link = next((entry for entry in reversed(self.links) if entry["id"] in present), None)
        placed = next((version for version in self.versions if version["revision"] == self.placed_revision), None)
        if link is None and self.may_relink and self.plate_name and placed is not None:
            wanted = sorted(placed["size"])
            same = [entry for entry in objects if entry["name"] == self.plate_name and all(abs(a - b) <= 0.6 for a, b in zip(sorted(entry["size"]), wanted))]
            if len(same) == 1:
                link = {"id": same[0]["id"], "center": list(self.placed_center), "revision": self.placed_revision, "baked": False}
        self.may_relink = False
        return link

    def find_placed_object(self):
        plater = direct_plater()
        if plater is None or self.links or not hasattr(plater, "plate_objects"):
            return
        try:
            link = self.current_link(plater)
        except Exception:
            return
        if link is not None:
            self.links = [link]

    def on_plate(self, revision):
        if not self.links or self.links[-1]["revision"] != revision:
            return False
        plater = current_plater()
        if plater is None or not hasattr(plater, "plate_objects"):
            return True
        try:
            return any(entry["id"] == self.links[-1]["id"] for entry in plater.plate_objects())
        except Exception:
            return True

    def place_on_plate(self, version):
        plater = direct_plater()
        if plater is None:
            return False
        target = str(self.plate_file(version))
        center = version.get("center") or [0.0, 0.0]
        link = self.current_link(plater)
        if link is not None and hasattr(plater, "plate_objects"):
            shift = [center[0] - link["center"][0], center[1] - link["center"][1]]
            placed = list(plater.replace_object(link["id"], target, not link["baked"], shift))
        elif link is not None:
            placed = list(plater.replace_object(link["id"], target))
        else:
            placed = list(plater.import_model(target))
        if not placed:
            raise RuntimeError("OrcaSlicer could not load the model onto the plate.")
        self.remember_link(placed[0], center, version["revision"])
        self.placed_center = list(center)
        self.placed_revision = version["revision"]
        if hasattr(plater, "plate_objects"):
            names = {entry["id"]: entry["name"] for entry in plater.plate_objects()}
            self.plate_name = names.get(placed[0], self.plate_name)
        return True

    def add_to_plate(self):
        version = self.current_version()
        if version is None or not self.plate_file(version).is_file():
            return
        self.run_job("Adding it to the plate", lambda: self.deliver(version))

    def deliver(self, version):
        if self.place_on_plate(version):
            self.add_message("info", "Added to the plate.")
            return
        path = self.plate_file(version)
        if send_to_running_orca(path):
            self.add_message("info", "Added to the plate.")
        else:
            self.add_message("info", f"Could not hand the model to this window. It is saved at {path}; drag it onto the plate.")

    def start_from_template(self, template_id):
        if self.templates is None:
            self.templates = load_templates()
        template = next((entry for entry in self.templates if entry["id"] == template_id), None)
        if template is None:
            return
        if self.messages or self.versions:
            self.start_new_design()
        self.title = template["title"]
        settings = self.settings()
        facts = printer_facts()

        def build():
            self.ensure_library()
            self.write_code(template["code"])
            self.add_message("info", f"Started from the ready-made design “{template['title']}”. Drag the sliders under Sizes, or tell me what to change.")
            self.outside_change = f"The user started from the ready-made design {template['title']}."
            rendered = self.render_current("Ready-made design", facts, settings)
            if not rendered["ok"] and not self.stopping:
                self.add_message("error", describe_render(rendered))

        self.run_job("Rendering the model", build)

    def change_parameter(self, name, value):
        code = self.read_code()
        parameter = next((entry for entry in find_parameters(code) if entry["name"] == name), None)
        if parameter is None:
            return
        if parameter["kind"] == "number":
            try:
                value = float(value)
            except (TypeError, ValueError):
                return
        elif parameter["kind"] == "boolean":
            value = bool(value)
        else:
            value = str(value)
        if value == parameter["value"]:
            return
        settings = self.settings()
        facts = printer_facts()
        shown = scad_literal(value).strip('"')

        def apply():
            self.write_code(set_parameter(code, parameter, value))
            rendered = self.render_current(f"{humanize(name)}: {shown}", facts, settings)
            if self.stopping:
                return
            if not rendered["ok"]:
                self.write_code(code)
                self.add_message("error", f"{humanize(name)} = {shown} does not work for this design, so it was put back.")
                return
            self.outside_change = "The user changed sizes with the sliders since your last edit."

        self.run_job("Rendering the model", apply)

    def step_version(self, direction):
        version = self.current_version()
        if version is None:
            return
        dirty = self.version_code(version) not in (None, self.read_code())
        target = self.cursor if direction < 0 and dirty else self.cursor + direction
        if not 0 <= target < len(self.versions):
            return
        self.show_version(target, "Went back to" if direction < 0 else "Went forward to")

    def restore_revision(self, revision):
        target = next((index for index, version in enumerate(self.versions) if version["revision"] == revision), None)
        if target is not None:
            self.show_version(target, "Went back to")

    def show_version(self, index, verb):
        version = self.versions[index]
        code = self.version_code(version)
        if code is None or not self.plate_file(version).is_file():
            self.add_message("error", "That version is no longer on disk.")
            self.post_state()
            return

        def restore():
            self.place_on_plate(version)
            self.write_code(code)
            self.cursor = index
            self.slice = None
            preview = self.folder / "out" / f"preview-{version['revision']}.png"
            if preview.is_file():
                shutil.copyfile(preview, self.folder / "preview.png")
            self.outside_change = "The user went back to a different version of the design."
            self.add_message("info", f"{verb} “{version['label']}” ({size_text(version['size'])}).")

        self.run_job("Switching version", restore)

    def check_print(self):
        plater = current_plater()
        if plater is None or not hasattr(plater, "start_slice"):
            self.add_message("info", "This OrcaSlicer build cannot report print time to the panel. Press Slice plate to see it.")
            return ""
        if not plater.start_slice():
            self.add_message("info", "There is nothing to slice yet. Put the model on the plate first.")
            return ""
        deadline = time.monotonic() + SLICE_TIMEOUT_SECONDS
        idle_polls = 0
        while time.monotonic() < deadline and not self.stopping:
            summary = plater.slice_summary()
            if summary["ready"]:
                text = describe_slice(summary)
                version = self.current_version()
                self.slice = {"revision": version["revision"] if version else 0, "text": text}
                self.add_message("slice", text)
                return text
            idle_polls = 0 if summary["slicing"] else idle_polls + 1
            if idle_polls > 6:
                break
            time.sleep(0.5)
        if not self.stopping:
            self.add_message("error", "OrcaSlicer could not slice the plate. Press Slice plate to see what it reports.")
        return ""

    def post_objects(self):
        plater = current_plater()
        if plater is None or not hasattr(plater, "plate_objects"):
            self.post({"type": "objects", "objects": [], "supported": False})
            return
        objects = [
            {"id": entry["id"], "name": entry["name"], "size": size_text(entry["size"]), "selected": entry["selected"], "painted": entry["painted"], "copies": entry["copies"], "mine": bool(self.links) and entry["id"] == self.links[-1]["id"]}
            for entry in plater.plate_objects()
        ]
        self.post({"type": "objects", "objects": objects, "supported": True})

    def adopt_object(self, object_id):
        plater = current_plater()
        if plater is None or not hasattr(plater, "export_object_stl"):
            return
        try:
            object_id = int(object_id)
        except (TypeError, ValueError):
            return
        chosen = next((entry for entry in plater.plate_objects() if entry["id"] == object_id), None)
        if chosen is None:
            self.post_objects()
            return
        if self.messages or self.versions:
            self.start_new_design()
        settings = self.settings()
        facts = printer_facts()
        self.title = re.sub(r"\.(stl|3mf|step|stp|obj)$", "", chosen["name"], flags=re.I)[:60] or "Plate object"

        def adopt():
            assets = self.folder / "assets"
            assets.mkdir(exist_ok=True)
            asset = f"{file_stem(self.title)}.stl"
            exported = plater.export_object_stl(object_id, str(assets / asset))
            if exported is None:
                self.add_message("error", "That object is no longer on the plate.")
                return
            self.ensure_library()
            self.write_code(f'import("assets/{asset}");\n')
            self.source = {"name": chosen["name"], "file": f"assets/{asset}", "size": list(exported["size"])}
            self.revision += 1
            self.links = [{"id": object_id, "center": [0.0, 0.0], "revision": self.revision, "baked": True}]
            self.plate_name = chosen["name"]
            self.adopted = True
            self.placed_center = [0.0, 0.0]
            self.placed_revision = self.revision
            self.set_status("Looking at the object")
            rendered = render_design(settings["openscad_path"], self.folder, self.revision, self.theme, facts["nozzle"], self.should_stop)
            if self.stopping:
                return
            if not rendered["ok"]:
                self.add_message("error", describe_render(rendered))
                return
            size = rendered["size"]
            low, high = rendered["low"], rendered["high"]
            (self.folder / "versions").mkdir(exist_ok=True)
            (self.folder / "versions" / f"{self.revision}.scad").write_text(self.read_code(), encoding="utf-8")
            version = {
                "revision": self.revision,
                "label": "As it is on the plate",
                "time": time.time(),
                "size": list(size),
                "center": [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2],
                "fits": True,
                "check": rendered["check"],
                "note": describe_render(rendered),
            }
            version["colors"] = write_plate_3mf(rendered["mesh"], self.plate_file(version), self.title, facts["center"])
            self.versions = [version]
            self.cursor = 0
            for view in ("top", "front", "side"):
                picture = render_picture(settings["openscad_path"], self.folder, self.folder / "out" / f"view-{self.revision}-{view}.png", view, self.theme, self.should_stop, f"view-{view}.log")
                if picture is not None:
                    shutil.copyfile(picture, self.folder / f"view-{view}.png")
            lost = " Colours painted on it in OrcaSlicer will be lost when it changes." if chosen["painted"] else ""
            if chosen.get("parts", 1) > 1:
                lost += f" It has {chosen['parts']} parts or modifiers in OrcaSlicer; the first change turns them into one solid shape (Ctrl+Z in OrcaSlicer brings the original back)."
            self.add_message("version", "As it is on the plate", revision=self.revision, size=size_text(size), placed=True)
            self.add_message("info", f"Ready to change “{chosen['name']}”. Tell me what to do with it; it stays where it is on the plate.{lost}\n[[option: Make a hole through it]]\n[[option: Cut it in half so it prints flat]]\n[[option: Add my name on top]]")

        self.run_job("Reading the object", adopt)

    def bundle_path(self):
        return self.folder / "out" / f"{file_stem(self.title or 'design')}.zip"

    def export_bundle(self):
        version = self.current_version()
        target = self.bundle_path()
        (self.folder / "out").mkdir(exist_ok=True)
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            if self.scad_path().is_file():
                archive.write(self.scad_path(), SCAD_NAME)
            for folder_name in ("lib", "assets", "attachments"):
                folder = self.folder / folder_name
                if folder.is_dir():
                    for entry in sorted(folder.rglob("*")):
                        if entry.is_file():
                            archive.write(entry, entry.relative_to(self.folder).as_posix())
            if version is not None and self.plate_file(version).is_file():
                archive.write(self.plate_file(version), f"{file_stem(self.title or 'design')}.3mf")
            if (self.folder / "preview.png").is_file():
                archive.write(self.folder / "preview.png", "preview.png")
        reveal_in_file_manager(target)
        self.add_message("info", f"Saved the design, its files and the printable model as {target.name}. The folder is open.")

    def open_folder(self):
        if self.folder is None:
            return
        folder = self.folder
        threading.Thread(target=lambda: reveal_in_file_manager(folder), daemon=True).start()


SESSION = Session()


class AiDesignerPanel(orca.script.ScriptPluginCapabilityBase):
    instance = None

    def get_name(self):
        return PLUGIN_TITLE

    def get_default_config(self):
        return {key: value for key, value in DEFAULT_SETTINGS.items() if key not in ("provider", "fit_clearance")}

    def on_load(self):
        AiDesignerPanel.instance = self
        SESSION.storage()
        try:
            if json.loads(self.get_config() or "{}").get("open_on_start", True):
                SESSION.open_panel()
        except Exception:
            return

    def on_unload(self):
        SESSION.stop()
        SESSION.panel = None

    def execute(self):
        AiDesignerPanel.instance = self
        SESSION.storage()
        SESSION.open_panel()
        return orca.ExecutionResult.success("AI Designer is open beside the 3D view.")


@orca.plugin
class AiDesignerPlugin(orca.base):
    def register_capabilities(self):
        orca.request_permissions(threading=True)
        orca.register_capability(AiDesignerPanel)
