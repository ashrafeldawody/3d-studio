# /// script
# requires-python = ">=3.12"
# dependencies = []
#
# [tool.orcaslicer.plugin]
# name = "AI Designer"
# description = "Describe a part in plain words and an AI agent designs it in OpenSCAD, shows a preview and adds it to the plate."
# author = "Ashraf Eldawody"
# version = "0.1.0"
# ///
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from collections import Counter
from pathlib import Path
from xml.sax.saxutils import escape

import orca

PLUGIN_TITLE = "AI Designer"
SCAD_NAME = "model.scad"
MAX_FIX_ROUNDS = 2
OUTPUT_SETTLE_SECONDS = 4
WM_COPYDATA = 0x004A
SMTO_ABORTIFHUNG = 0x0002
FILLER_WORDS = {"a", "an", "the", "make", "me", "design", "create", "i", "want", "need", "please"}
OPENSCAD_DEFAULT_COLORS = {"#f9d72c", "#9dcb51"}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
AGENT_TOOLS = "Read,Edit,MultiEdit,Write,Glob,Grep"
DEFAULT_SETTINGS = {
    "claude_path": "",
    "openscad_path": "",
    "claude_model": "",
    "claude_effort": "",
    "instructions": "",
    "open_on_start": True,
}

BASE_PROMPT = """You are the designer inside OrcaSlicer, a 3D printing slicer. People with no 3D design experience describe a part in everyday words and you turn it into a correct, printable model, doing the technical thinking for them.

The model is an OpenSCAD file, model.scad, in the current folder. The app renders it with OpenSCAD after you finish, shows the user a preview picture, and the user adds it to the print plate with one click.

Facts about the environment:
- Units are millimetres. Z points up. The print bed is the plane z = 0; printable parts must sit on it (lowest point at z = 0).
- Edit model.scad with your file tools. Do not create other model files unless asked.
- You cannot run commands. The app renders model.scad automatically after you finish and sends you any errors.
- When preview.png exists in the folder it shows the latest successful render. Read it when the request is about shape and you need to see the current result.
- Colours work: wrap pieces in color("name"), color("#rrggbb") or color([r, g, b]). Each colour becomes its own filament in the slicer, so the user can print it in several colours. Colour whole solid pieces; if colours are nested, the outermost one wins.
- For text or logos in a second colour, prefer a colour layer on top (for example 0.6 mm deep), so a single-filament printer can also print it with one filament change at that height.
- Keep the design to a small number of colours, at most the number of filaments the printer has loaded.

How to design:
- Think like an experienced maker: printable without supports where possible, walls at least 1.6 mm, clearance of 0.2 to 0.4 mm between parts that fit together, holes for screws sized for the screw (M3 clearance 3.4 mm), flat side down, no thin fragile spikes unless asked.
- Put every important size in a clearly named parameter at the top of the file (for example hook_length = 12;).
- When changing something, make the smallest change that does what the user asked and keep everything else the same.
- If a request is vague ("make it longer"), pick a sensible, clearly visible amount and say the number, instead of asking. Ask only when a wrong guess would waste a print, such as which side is the front.

How to reply:
- Use plain, friendly language. No jargon like "manifold", "boolean" or "extrude" unless the user uses it first.
- Keep it short: one or two sentences about what changed, with the important numbers in mm.
- When you need the user to choose, or when there are good next steps, end your reply with 2 to 4 short options, each on its own line in exactly this form:
[[option: Make it 2 mm thicker]]
[[option: Add two screw holes]]
The app shows these as buttons the user can click."""

PAGE = r"""
<style>
  html, body { height: 100%; }
  body { margin: 0; display: flex; flex-direction: column; font-size: 13px; overflow: hidden; }
  header { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--orca-border); }
  header h3 { margin: 0; font-size: 14px; flex: 1; }
  button.quiet { background: transparent; color: var(--orca-fg); border: 1px solid var(--orca-border); }
  #log { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
  .msg { max-width: 92%; padding: 7px 10px; border-radius: 10px; line-height: 1.45; word-wrap: break-word; }
  .msg.user { align-self: flex-end; background: var(--orca-accent); color: var(--orca-accent-fg); }
  .msg.assistant { align-self: flex-start; border: 1px solid var(--orca-border); }
  .msg.tool, .msg.info { align-self: flex-start; padding: 0 4px; color: var(--orca-muted); font-size: 12px; }
  .msg.error { align-self: flex-start; border: 1px solid #c62828; color: #c62828; }
  .msg.preview { align-self: stretch; max-width: 100%; padding: 0; }
  .msg.preview img { width: 100%; border-radius: 8px; border: 1px solid var(--orca-border); display: block; }
  .msg.preview .row { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
  .msg.preview .size { color: var(--orca-muted); font-size: 12px; flex: 1; }
  .msg code { font-family: Consolas, Menlo, monospace; font-size: 12px; }
  .options { display: flex; flex-wrap: wrap; gap: 6px; align-self: flex-start; }
  .options button { border-radius: 14px; font-size: 12px; }
  #empty { margin: auto; text-align: center; color: var(--orca-muted); padding: 16px; }
  #empty .options { justify-content: center; align-self: center; margin-top: 12px; }
  #working { padding: 0 12px 6px; color: var(--orca-muted); font-size: 12px; display: none; }
  footer { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid var(--orca-border); }
  footer textarea { flex: 1; resize: none; height: 54px; font-family: inherit; font-size: 13px; }
  footer button { align-self: stretch; min-width: 62px; }
</style>

<header>
  <h3>AI Designer</h3>
  <button type="button" id="fresh" class="quiet">New design</button>
</header>
<div id="log"></div>
<div id="working">Working…</div>
<footer>
  <textarea id="prompt" placeholder="Describe the part you want to print"></textarea>
  <button type="button" id="send">Send</button>
</footer>

<script>
(function () {
  var state = { messages: [], busy: false };
  var EXAMPLES = [
    "A wall hook for headphones, held by two screws",
    "A phone stand tilted 60 degrees",
    "A name tag that says Sara, white letters on blue"
  ];
  var log = document.getElementById("log");
  var promptBox = document.getElementById("prompt");
  var sendButton = document.getElementById("send");
  var working = document.getElementById("working");

  function escapeHtml(value) {
    var span = document.createElement("span");
    span.textContent = value;
    return span.innerHTML;
  }

  function rich(value) {
    return escapeHtml(value)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\n/g, "<br>");
  }

  function splitOptions(text) {
    var options = [];
    var body = text.replace(/\[\[option:\s*([^\]]+)\]\]/g, function (whole, label) {
      options.push(label.trim());
      return "";
    });
    return { body: body.trim(), options: options };
  }

  function optionRow(labels) {
    var row = document.createElement("div");
    row.className = "options";
    labels.forEach(function (label) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "quiet";
      button.textContent = label;
      button.addEventListener("click", function () { send(label); });
      row.appendChild(button);
    });
    return row;
  }

  function render() {
    log.innerHTML = "";
    if (!state.messages.length) {
      var empty = document.createElement("div");
      empty.id = "empty";
      empty.innerHTML = "Describe a part and it will be designed for you.<br>Try one of these:";
      empty.appendChild(optionRow(EXAMPLES));
      log.appendChild(empty);
    }
    var lastPreview = -1;
    var lastAssistant = -1;
    state.messages.forEach(function (message, index) {
      if (message.role === "preview") lastPreview = index;
      if (message.role === "assistant") lastAssistant = index;
      if (message.role === "user") lastAssistant = -1;
    });
    state.messages.forEach(function (message, index) {
      var bubble = document.createElement("div");
      bubble.className = "msg " + message.role;
      if (message.role === "preview") {
        var image = document.createElement("img");
        image.src = message.image;
        bubble.appendChild(image);
        var row = document.createElement("div");
        row.className = "row";
        var size = document.createElement("span");
        size.className = "size";
        size.textContent = message.text;
        row.appendChild(size);
        if (message.placed) {
          var badge = document.createElement("span");
          badge.className = "size";
          badge.style.flex = "0 0 auto";
          badge.textContent = "On the plate";
          row.appendChild(badge);
        } else if (index === lastPreview) {
          var add = document.createElement("button");
          add.type = "button";
          add.textContent = "Add to plate";
          add.disabled = state.busy;
          add.addEventListener("click", function () { orca.postMessage({ command: "add_to_plate" }); });
          row.appendChild(add);
        }
        bubble.appendChild(row);
        log.appendChild(bubble);
        return;
      }
      if (message.role === "assistant") {
        var parts = splitOptions(message.text);
        if (parts.body) {
          bubble.innerHTML = rich(parts.body);
          log.appendChild(bubble);
        }
        if (parts.options.length && index === lastAssistant && !state.busy) log.appendChild(optionRow(parts.options));
        return;
      }
      bubble.innerHTML = rich(message.text);
      log.appendChild(bubble);
    });
    working.style.display = state.busy ? "block" : "none";
    sendButton.textContent = state.busy ? "Stop" : "Send";
    log.scrollTop = log.scrollHeight;
  }

  function send(text) {
    var value = (text || "").trim();
    if (!value || state.busy) return;
    orca.postMessage({ command: "send", text: value });
  }

  orca.onMessage(function (message) {
    if (!message) return;
    if (message.type === "state") {
      state.messages = message.messages;
      state.busy = message.busy;
    } else if (message.type === "message") {
      state.messages.push(message.message);
    } else if (message.type === "busy") {
      state.busy = message.busy;
    }
    render();
  });

  sendButton.addEventListener("click", function () {
    if (state.busy) {
      orca.postMessage({ command: "stop" });
      return;
    }
    send(promptBox.value);
    promptBox.value = "";
  });
  promptBox.addEventListener("keydown", function (event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendButton.click();
    }
  });
  document.getElementById("fresh").addEventListener("click", function () {
    orca.postMessage({ command: "new" });
  });

  render();
  orca.postMessage({ command: "ready" });
})();
</script>
"""


def first_existing(candidates, fallback):
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return str(candidate)
    return shutil.which(fallback) or fallback


def detect_openscad():
    home = Path.home()
    candidates = []
    if sys.platform == "win32":
        local = Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local")
        candidates += sorted(local.glob("Programs/OpenSCAD-snapshot/*/openscad.com"), reverse=True)
        for root in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)")):
            if root:
                candidates += [Path(root) / "OpenSCAD (Nightly)" / "openscad.com", Path(root) / "OpenSCAD" / "openscad.com"]
    elif sys.platform == "darwin":
        candidates += ["/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD"]
    return first_existing(candidates, "openscad")


def detect_claude():
    home = Path.home()
    candidates = [
        home / ".local" / "bin" / "claude.exe",
        home / ".local" / "bin" / "claude",
        home / ".claude" / "local" / "claude",
        "/usr/local/bin/claude",
        "/opt/homebrew/bin/claude",
    ]
    return first_existing(candidates, "claude")


def run_quiet(args, cwd=None, timeout=900):
    return subprocess.run(
        args,
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        creationflags=NO_WINDOW,
    )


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


def colors_by_area(mesh):
    areas = Counter()
    vertices = mesh["vertices"]
    for (a, b, c), color in zip(mesh["triangles"], mesh["colors"]):
        ax, ay, az = vertices[a]
        ux, uy, uz = (vertices[b][0] - ax, vertices[b][1] - ay, vertices[b][2] - az)
        vx, vy, vz = (vertices[c][0] - ax, vertices[c][1] - ay, vertices[c][2] - az)
        cross = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        areas[color] += (cross[0] ** 2 + cross[1] ** 2 + cross[2] ** 2) ** 0.5 / 2
    return [color for color, _ in areas.most_common()]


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
    vertex_xml = "".join(
        f'<vertex x="{x - offset[0]:.5f}" y="{y - offset[1]:.5f}" z="{z - offset[2]:.5f}"/>' for x, y, z in mesh["vertices"]
    )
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


def render_design(openscad, folder, revision, should_stop=lambda: False):
    output = folder / "out"
    output.mkdir(exist_ok=True)
    raw = output / "render.3mf"
    raw.unlink(missing_ok=True)
    modern = is_modern_openscad(openscad)
    args = [openscad]
    if modern:
        args += ["--backend=manifold", "-O", "export-3mf/color-mode=model", "-O", "export-3mf/material-type=color"]
    args += ["-o", str(raw), SCAD_NAME]
    try:
        code, log = run_openscad(args, folder, raw, output / "render.log", 900, should_stop)
    except FileNotFoundError:
        return render_failure(f'OpenSCAD was not found at "{openscad}". Install OpenSCAD or set its path in the plugin Config tab.')
    errors, warnings = parse_openscad_log(log)
    if code == -1 and not should_stop():
        return render_failure("OpenSCAD took too long to render the model.")
    if code != 0 or not raw.is_file():
        return {"ok": False, "errors": errors or ["OpenSCAD could not render the model."], "warnings": warnings}
    mesh = read_3mf(raw)
    if not mesh["triangles"]:
        return {"ok": False, "errors": errors or ["The model is empty: nothing to print."], "warnings": warnings}
    low, high = mesh_bounds(mesh)
    preview = output / f"preview-{revision}.png"
    preview_args = [openscad]
    if modern:
        preview_args += ["--backend=manifold"]
    preview_args += ["-o", str(preview), "--render", "--imgsize=900,675", "--viewall", "--autocenter", SCAD_NAME]
    try:
        run_openscad(preview_args, folder, preview, output / "preview.log", 300, should_stop)
    except OSError:
        preview.unlink(missing_ok=True)
    if preview.is_file():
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
        "preview": preview if preview.is_file() else None,
    }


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
    else:
        lines.append("Render FAILED.")
    lines += [f"ERROR: {text}" for text in result["errors"]]
    lines += [f"WARNING: {text}" for text in result["warnings"][:20]]
    return "\n".join(lines)


def describe_tool_use(name, values):
    target = str(values.get("file_path") or values.get("path") or values.get("pattern") or "").replace("\\", "/").split("/")[-1]
    if name == "Read":
        return f"Reading {target}"
    if name in ("Edit", "MultiEdit"):
        return f"Editing {target}"
    if name == "Write":
        return f"Writing {target}"
    if name in ("Glob", "Grep"):
        return f"Searching {target}"
    return name


def run_claude(settings, folder, prompt, session_id, system_prompt, add_message, track_process):
    args = [
        settings["claude_path"],
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "acceptEdits",
        "--allowedTools",
        AGENT_TOOLS,
        "--append-system-prompt",
        system_prompt,
    ]
    if session_id:
        args += ["--resume", session_id]
    if settings["claude_model"]:
        args += ["--model", settings["claude_model"]]
    if settings["claude_effort"]:
        args += ["--effort", settings["claude_effort"]]
    output = folder / "out"
    output.mkdir(exist_ok=True)
    result = {"session_id": session_id, "is_error": False}
    with open(output / "agent-errors.log", "w", encoding="utf-8") as error_log:
        try:
            process = subprocess.Popen(
                args,
                cwd=folder,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=error_log,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=NO_WINDOW,
            )
        except FileNotFoundError:
            add_message("error", f'Claude Code was not found at "{settings["claude_path"]}". Install it or set its path in the plugin Config tab.')
            return {"session_id": session_id, "is_error": True}
        track_process(process)
        process.stdin.write(prompt)
        process.stdin.close()
        for line in process.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if event.get("session_id"):
                result["session_id"] = event["session_id"]
            content = (event.get("message") or {}).get("content")
            if event.get("type") == "assistant" and isinstance(content, list):
                for block in content:
                    if not isinstance(block, dict):
                        continue
                    if block.get("type") == "text" and (block.get("text") or "").strip():
                        add_message("assistant", block["text"].strip())
                    if block.get("type") == "tool_use":
                        add_message("tool", describe_tool_use(block.get("name") or "", block.get("input") or {}))
            if event.get("type") == "result":
                result["is_error"] = bool(event.get("is_error"))
                if event.get("is_error") and event.get("result"):
                    add_message("error", str(event["result"]))
        code = process.wait()
        track_process(None)
    if code != 0 and not result["is_error"]:
        result["is_error"] = True
        detail = (output / "agent-errors.log").read_text(encoding="utf-8", errors="replace").strip()
        add_message("error", detail[-1500:] or f"Claude Code exited with code {code}.")
    return result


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
    user32.SendMessageTimeoutW.argtypes = [
        wintypes.HWND,
        wintypes.UINT,
        wintypes.WPARAM,
        ctypes.c_void_p,
        wintypes.UINT,
        wintypes.UINT,
        ctypes.POINTER(ctypes.c_size_t),
    ]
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


def numbers_in(value):
    return [float(number) for number in re.findall(r"-?\d+(?:\.\d+)?", str(value))]


def printer_facts():
    facts = {"name": "", "bed": (250.0, 250.0), "center": (125.0, 125.0), "height": 250.0, "filaments": 1}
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
    return facts


def system_prompt(facts, instructions):
    printer = f"the user's printer ({facts['name']})" if facts["name"] else "the user's printer"
    plate = (
        f"The build volume of {printer} is {facts['bed'][0]:.0f} x {facts['bed'][1]:.0f} x {facts['height']:.0f} mm (X x Y x Z) "
        f"and it has {facts['filaments']} filament(s) loaded. Every printable piece must fit inside it; if a design is bigger, "
        "say so and suggest splitting it into pieces that join together."
    )
    custom = f"Instructions from the user:\n{instructions.strip()}" if instructions.strip() else ""
    return "\n\n".join(part for part in (BASE_PROMPT, plate, custom) if part)


def direct_plater():
    try:
        plater = orca.host.plater()
    except Exception:
        return None
    return plater if hasattr(plater, "replace_object") else None


def storage_root():
    try:
        return Path(orca.host.plugin.storage())
    except Exception:
        home = Path(__file__).resolve().parent
        return home.parent / "plugin_data" / home.name


def object_name(text):
    words = re.sub(r"[^\w\s-]", "", text).split()
    while words and words[0].lower() in FILLER_WORDS:
        words.pop(0)
    return " ".join(words[:5])[:40] or "AI design"


def file_stem(title):
    return re.sub(r"[^\w-]+", "-", title).strip("-") or "design"


class Session:
    def __init__(self):
        self.panel = None
        self.root = None
        self.folder = None
        self.messages = []
        self.claude_session = None
        self.revision = 0
        self.title = ""
        self.busy = False
        self.process = None
        self.stopping = False
        self.plate_file = None
        self.plate_colors = []
        self.object_ids = []
        self.placed_colors = []
        self.render_note = ""

    def open_panel(self):
        if self.panel is not None and self.panel.is_open():
            self.panel.show()
            return
        self.panel = orca.host.ui.create_dock_panel(
            html=PAGE,
            title=PLUGIN_TITLE,
            width=360,
            height=640,
            on_message=self.on_message,
            on_close=self.on_close,
            dock="right",
        )

    def on_close(self):
        self.panel = None

    def remember_root(self):
        if self.root is None:
            self.root = storage_root()

    def designs_root(self):
        self.remember_root()
        return self.root / "designs"

    def post(self, payload):
        panel = self.panel
        if panel is None:
            return
        try:
            panel.post(payload)
        except Exception:
            return

    def chat_file(self):
        return self.folder / "chat.json"

    def save(self):
        if self.folder is None:
            return
        state = {
            "messages": self.messages,
            "claude_session": self.claude_session,
            "revision": self.revision,
            "title": self.title,
            "plate_file": str(self.plate_file) if self.plate_file else "",
            "plate_colors": self.plate_colors,
            "render_note": self.render_note,
        }
        self.chat_file().write_text(json.dumps(state), encoding="utf-8")

    def ensure_folder(self):
        if self.folder is not None:
            return
        designs = self.designs_root()
        designs.mkdir(parents=True, exist_ok=True)
        existing = sorted((entry for entry in designs.iterdir() if (entry / "chat.json").is_file()), key=lambda entry: entry.name)
        if existing:
            self.folder = existing[-1]
            try:
                state = json.loads(self.chat_file().read_text(encoding="utf-8"))
            except (OSError, ValueError):
                state = {}
            self.messages = state.get("messages", [])
            self.claude_session = state.get("claude_session")
            self.revision = state.get("revision", 0)
            self.title = state.get("title", "")
            self.plate_file = Path(state["plate_file"]) if state.get("plate_file") else None
            self.plate_colors = state.get("plate_colors", [])
            self.render_note = state.get("render_note", "")
            return
        self.start_new_design(designs)

    def start_new_design(self, designs=None):
        designs = designs or self.designs_root()
        self.folder = designs / time.strftime("%Y%m%d-%H%M%S")
        self.folder.mkdir(parents=True, exist_ok=True)
        self.messages = []
        self.claude_session = None
        self.revision = 0
        self.title = ""
        self.plate_file = None
        self.plate_colors = []
        self.object_ids = []
        self.placed_colors = []
        self.render_note = ""
        self.save()

    def page_message(self, message):
        if message["role"] != "preview":
            return message
        try:
            data = base64.b64encode((self.folder / message["file"]).read_bytes()).decode("ascii")
        except OSError:
            return {"role": "info", "text": message["text"]}
        return {"role": "preview", "text": message["text"], "image": f"data:image/png;base64,{data}", "placed": bool(message.get("placed"))}

    def post_state(self):
        self.post({"type": "state", "messages": [self.page_message(message) for message in self.messages], "busy": self.busy})

    def add_message(self, role, text, file=None, placed=False):
        message = {"role": role, "text": text}
        if file:
            message["file"] = file
        if placed:
            message["placed"] = True
        self.messages.append(message)
        self.save()
        self.post({"type": "message", "message": self.page_message(message)})

    def set_busy(self, busy):
        self.busy = busy
        self.post({"type": "busy", "busy": busy})

    def track_process(self, process):
        self.process = process

    def settings(self, capability):
        settings = dict(DEFAULT_SETTINGS)
        try:
            settings.update(json.loads(capability.get_config() or "{}"))
        except Exception:
            settings = dict(DEFAULT_SETTINGS)
        settings["claude_path"] = settings["claude_path"] or detect_claude()
        settings["openscad_path"] = settings["openscad_path"] or detect_openscad()
        return settings

    def on_message(self, message):
        command = (message or {}).get("command")
        if command == "ready":
            self.ensure_folder()
            self.post_state()
        elif command == "send":
            self.start_turn(str(message.get("text") or ""))
        elif command == "stop":
            self.stop()
        elif command == "new":
            if not self.busy:
                self.start_new_design()
                self.post_state()
        elif command == "add_to_plate":
            self.add_to_plate()

    def stop(self):
        self.stopping = True
        process = self.process
        if process is not None:
            try:
                kill_tree(process)
            except OSError:
                return

    def start_turn(self, text):
        text = text.strip()
        if not text or self.busy:
            return
        self.ensure_folder()
        capability = AiDesignerPanel.instance
        settings = self.settings(capability)
        facts = printer_facts()
        if not self.title:
            self.title = object_name(text)
        self.stopping = False
        self.set_busy(True)
        self.add_message("user", text)
        threading.Thread(target=self.run_turn, args=(text, settings, facts), daemon=True).start()

    def run_turn(self, text, settings, facts):
        try:
            self.converse(text, settings, facts)
        except Exception as error:
            self.add_message("error", f"{type(error).__name__}: {error}")
        finally:
            if self.stopping:
                self.add_message("info", "Stopped.")
            self.process = None
            self.set_busy(False)
            self.post_state()

    def converse(self, text, settings, facts):
        scad = self.folder / SCAD_NAME
        if not scad.is_file():
            scad.write_text("", encoding="utf-8")
        start_code = scad.read_text(encoding="utf-8", errors="replace")
        prompt = f"{text}\n\n[State of the model before this request]\n{self.render_note}" if self.render_note else text
        instructions = system_prompt(facts, settings["instructions"])
        fixes = 0
        while True:
            result = run_claude(settings, self.folder, prompt, self.claude_session, instructions, self.add_message, self.track_process)
            self.claude_session = None if result["is_error"] else result["session_id"]
            self.save()
            if self.stopping or result["is_error"]:
                return
            code = scad.read_text(encoding="utf-8", errors="replace")
            if code == start_code:
                return
            if not code.strip():
                return
            self.add_message("tool", "Rendering the model")
            self.revision += 1
            rendered = render_design(settings["openscad_path"], self.folder, self.revision, lambda: self.stopping)
            if self.stopping:
                return
            self.render_note = describe_render(rendered)
            if rendered["ok"]:
                self.finish_render(rendered, facts)
                return
            if fixes == MAX_FIX_ROUNDS:
                self.add_message("error", f"The model still does not render:\n{self.render_note}")
                return
            fixes += 1
            self.add_message("info", "The model does not render yet; asking the assistant to fix it.")
            prompt = f"The model fails to render. Fix it.\n\n{self.render_note}"

    def finish_render(self, rendered, facts):
        size = rendered["size"]
        self.plate_file = self.folder / "out" / f"{file_stem(self.title)}-{self.revision}.3mf"
        self.plate_colors = write_plate_3mf(rendered["mesh"], self.plate_file, self.title or "AI design", facts["center"])
        summary = f"{size[0]:.1f} x {size[1]:.1f} x {size[2]:.1f} mm"
        if size[0] > facts["bed"][0] or size[1] > facts["bed"][1] or size[2] > facts["height"]:
            summary += " (bigger than the print volume)"
        earlier_colors = list(self.placed_colors)
        placed = self.place_on_plate()
        if rendered["preview"] is not None:
            self.add_message("preview", summary, file=f"out/{rendered['preview'].name}", placed=placed)
        elif placed:
            self.add_message("info", f"Updated on the plate: {summary}.")
        else:
            self.add_message("info", f"Model ready: {summary}. Press Add to plate to place it.")
        if placed and len(self.plate_colors) > 1 and self.plate_colors != earlier_colors:
            slots = ", ".join(f"filament {index + 1} = {color or 'default'}" for index, color in enumerate(self.plate_colors))
            self.add_message("info", f"Colours are painted on the model: {slots}.")
        self.save()

    def place_on_plate(self):
        plater = direct_plater()
        if plater is None:
            return False
        target = str(self.plate_file)
        if self.object_ids:
            placed_ids = list(plater.replace_object(self.object_ids[0], target))
            for leftover in self.object_ids[1:]:
                plater.delete_object(leftover)
        else:
            placed_ids = list(plater.import_model(target))
        if not placed_ids:
            raise RuntimeError("OrcaSlicer could not load the model onto the plate.")
        self.object_ids = placed_ids
        self.placed_colors = list(self.plate_colors)
        return True

    def add_to_plate(self):
        if self.busy or self.plate_file is None or not self.plate_file.is_file():
            return
        self.set_busy(True)
        threading.Thread(target=self.deliver, args=(self.plate_file, list(self.plate_colors)), daemon=True).start()

    def deliver(self, path, colors):
        try:
            delivered = send_to_running_orca(path)
            if not delivered:
                self.add_message("info", f"Could not hand the model to this window. It is saved at {path}; drag it onto the plate.")
            elif len(colors) > 1:
                slots = ", ".join(f"filament {index + 1} = {color or 'default'}" for index, color in enumerate(colors))
                self.add_message("info", f"Added to the plate. Colours are painted on the model: {slots}.")
            else:
                self.add_message("info", "Added to the plate.")
        except Exception as error:
            self.add_message("error", f"Could not add the model to the plate: {error}")
        finally:
            self.set_busy(False)
            self.post_state()


SESSION = Session()


class AiDesignerPanel(orca.script.ScriptPluginCapabilityBase):
    instance = None

    def get_name(self):
        return PLUGIN_TITLE

    def get_default_config(self):
        return dict(DEFAULT_SETTINGS)

    def on_load(self):
        AiDesignerPanel.instance = self
        SESSION.remember_root()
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
        SESSION.remember_root()
        SESSION.open_panel()
        return orca.ExecutionResult.success("AI Designer is open beside the 3D view.")


@orca.plugin
class AiDesignerPlugin(orca.base):
    def register_capabilities(self):
        orca.request_permissions(threading=True)
        orca.register_capability(AiDesignerPanel)
