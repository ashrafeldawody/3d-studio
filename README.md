# 3D Studio

An open source desktop app for creating and editing 3D-printable models, by hand or by chatting with an AI, with a live 3D preview. It is built for people who do not know 3D design: describe what you want, point at the part, and the AI does the technical work.

## Simple mode (default)

- **Start by describing it**: "What do you want to make?" plus an optional photo or sketch. The project is created for you in `Documents/3D Studio`.
- **Click the part to change it**: a click drops a numbered pin and opens quick actions (Thicker, Thinner, Longer, Shorter, Wider, Add hole, Round edges, Remove this, Make stronger) with an amount in mm. The AI gets the exact spot and an annotated picture.
- **Draw on the view** with a pen, attach **photos** (paste, drop or pick), and add notes to pins to explain anything more complex.
- **The AI answers in plain language** and offers clickable next steps.
- **Adjust sizes** with sliders for every named size in the design, with the right unit for lengths, angles and counts.
- **Start from a ready-made design**: fourteen parametric starters (box with lid, wall hook, phone stand, name tag, IKEA SKÅDIS hook, shelf, bin and panel, and more) open with sliders and need no AI.
- **Print check**: every render says in plain words whether the part will print well (parts hanging in the air, too little touching the plate, walls too thin, floating pieces) and each warning has a "Fix with AI" button.
- **Undo** any change with one click, and **Save for printing** to a file any of the common slicers opens ready to slice.

Switch to **Expert** for the code editor, the operations stack with 3D handles, history and render logs.

- **Code-based modelling** with [OpenSCAD](https://openscad.org): parametric, precise, and easy for AI to edit.
- **Live preview** in a 3D viewer with print-bed grid, standard views, measuring tool, size/volume/watertight stats.
- **Manual editing**: code editor with syntax highlighting and inline errors, plus a non-destructive operations stack (move, rotate, scale, mirror, cut with a plane, add or remove boxes, place or center on the bed) that you can bake into the code.
- **AI chat** with two providers:
  - **OpenRouter**: any model, including the free ones (marked "free" in the picker, with a "Free models only" filter). The assistant reads the model, edits it, renders it, and looks at screenshots of the preview (vision models). Models without tool support work too: they send their designs as text and the app builds them.
  - **Local models**: Ollama, LM Studio or any OpenAI-compatible server on your computer, found automatically.
  - **Building blocks for small models**: free, local and other weak models do not write OpenSCAD. They describe the part as a short list of shapes (container, cylinder, hole, text, hook, tray and more) placed on each other's faces, and the app turns that into correct, slider-ready OpenSCAD: the 3D maths, rotations, holes through walls, colours and separate pieces are done for them. They can also start from a ready-made design and just change its sizes. Every change is rendered and print-checked automatically, and busy free models are retried. Choose the mode under Settings, "How the AI builds models".
  - **Claude Code CLI**: runs `claude` in the project folder, streams its steps into the chat, and resumes the same session for follow-ups.
  - If an AI change leaves the model broken, the errors are sent back automatically for a fix.
  - **Questions as cards**: when the AI needs something from you it asks with clickable multiple-choice cards (pick one, pick several, or type a size), marks its best guess, and can turn the 3D view to show what it changed.
  - **Keep typing while it works**: Enter queues the next message and it sends when the AI finishes; Esc stops the AI and puts queued messages back in the box; Up arrow brings back earlier messages.
- **Import** STL and 3MF (PrusaSlicer, Bambu Studio, Orca multi-object files) and existing `.scad` files.
- **Save for printing**: one 3MF that opens in Bambu Studio, OrcaSlicer and Snapmaker Orca with your colours, supports and brim already set, while the slicer keeps its own printer and filament. Pick what the print is for (Standard, Strong, Fast or Fine), the copies and, for multi-part designs, which parts go on the plate. The file is built in the background, so the app stays responsive.
  - **Supports and brim per object**: each object is checked on its own. Supports are switched on for any object with something hanging over or starting in mid-air, and the slicer then places them only where they are needed. A brim is added for objects with a small footprint or a tall, narrow shape. The dialog shows what it decided for each object and why, and Auto, On or Off overrides it. The file only ever switches supports or a brim on, never off, so the slicer's own switches keep working.
  - **Advanced**: include a printer profile from Bambu Studio, OrcaSlicer or Snapmaker Orca installed on your computer, and add any other slicer setting (for example `layer_height = 0.16`).
- **Export** a plain STL or 3MF (shape and colours only) from the Export menu in Expert mode.
- **History**: every save and every AI change is kept as a version you can restore.
- **Shape library**: every project gets `lib/shapes.scad` with ready shapes that stand on the bed (rounded and chamfered boxes, containers and lids, trays, tubes, cones, domes, standoffs, hooks, key-ring tabs, raised and engraved text) and cutters (holes, slots, pockets, hole grids), so short code gives clean parts.
- **Hardware library**: every project gets `lib/hardware.scad` with correctly sized cut-outs for screws, nuts, heat-set inserts, magnets and bearings, and the AI is told to use them instead of guessing hole sizes.
- **IKEA SKÅDIS pegboard**: every project also gets `lib/skadis.scad` with the real board measurements (5 mm board, 5 x 15 mm slots, 40 mm apart with every other row shifted 20 mm) and hooks that fit, so you can ask for any SKÅDIS accessory, or a holder for a specific object, and it hangs on the board.
- **Fit-test piece**: one click asks for just the part that has to fit, so it prints in minutes before the whole thing.

## Requirements

- [Node.js](https://nodejs.org) 20 or newer
- [OpenSCAD](https://openscad.org/downloads.html) (2021.01 or newer). On Windows the app downloads it by itself the first time, into its own data folder; on macOS and Linux install it yourself.
- Optional: an [OpenRouter API key](https://openrouter.ai/keys)
- Optional: [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and signed in
- Optional: Bambu Studio, OrcaSlicer or Snapmaker Orca, to slice the saved file

## Getting started

```bash
npm install
npm run dev
```

If Electron fails to start after install because its binary was not downloaded (npm may block install scripts), run:

```bash
node node_modules/electron/install.js
```

Build a Windows installer:

```bash
npm run dist
```

After `npm run build` you can open a project directly with `npx electron . "path/to/project"`.

## OrcaSlicer panel (AI Designer)

`orca-plugin/` holds the same designer as a panel docked inside OrcaSlicer, for people who would rather stay in the slicer:

- Describe a part and it lands on the plate; each change replaces it in the same spot.
- **Change an object that is already on the plate**: pick any loaded model and say what to change.
- **Sizes** tab with sliders that update the plate with no AI call, **Print check** tab, and real **print time, filament and supports** from a background slice, which the AI can also ask for.
- The same chat features as the app: question cards, a message queue, Esc to stop and Up arrow for earlier messages.
- Photos, files and drawings made on a picture of the model; undo, redo, "go back" to any version; a list of past designs; the ready-made designs; Claude Code, Codex, Grok or Antigravity as the assistant.

It needs a few extra plater calls that stock OrcaSlicer 2.5.2 does not have. They are in `orca-plugin/host/orcaslicer-2.5.2-plater.patch`:

```bash
git clone --depth 1 --branch v2.5.2 https://github.com/OrcaSlicer/OrcaSlicer orca
cd orca && git apply /path/to/3d-studio/orca-plugin/host/orcaslicer-2.5.2-plater.patch
build_win.bat -d && build_win.bat -s
npm run plugin:install -- "<OrcaSlicer data folder>/orca_plugins/ai_designer"
```

On a stock build the panel still designs parts and hands them to the plate, without plate editing and slice numbers.

`npm run plugin:test` runs the panel's tests without OrcaSlicer, and `npm run plugin:preview` writes screenshots of every panel screen in both themes.

## How projects work

A project is a folder:

```
my-part/
  model.scad          the model (edit by hand or with AI)
  assets/             imported meshes (STL), used with import("assets/name.stl")
  lib/hardware.scad   screw, nut, insert, magnet and bearing cut-outs
  lib/skadis.scad     IKEA SKÅDIS pegboard hooks, plates and panels
  .studio/
    project.json      operations stack and selected part
    history/          saved versions
    chat.json         chat history and Claude Code session
```

If `model.scad` defines `part = "...";` and checks it with `part == "lid"` style conditions, the app shows a **Part** picker and renders one part at a time. Imported multi-object 3MF files get this automatically.

Operations from the **Operations** tab are applied on top of the code when rendering and exporting. **Bake** writes them into `model.scad`.

## Settings

- **OpenSCAD program**: detected automatically on common install paths. If none is found on Windows, the official portable build is downloaded from openscad.org, checked against its published checksum and unzipped; **Download it again** fetches the newest one.
- **Gap between parts that fit together**: once you know what fits on your printer, the assistant uses that gap instead of guessing.
- **OpenRouter API key**: stored encrypted with the operating system's key store.
- **Local models**: the model server address. Leave it empty to find Ollama (port 11434) or LM Studio (port 1234) by itself. Give Ollama a context of at least 16k (`OLLAMA_CONTEXT_LENGTH=16384`).
- **How the AI builds models**: Automatic (building blocks for free and local models, code for the others), always building blocks, or always OpenSCAD code.
- **Claude Code program**: detected automatically (`~/.local/bin/claude`). Use the native executable rather than an npm `.cmd` shim on Windows.
- **Let Claude Code run commands**: allows its `Bash` tool so it can render and check its own work. Off by default; file edits are always allowed in the project folder.
- **Extra instructions**: added to every AI request (for example "Never write comments in code").

## Keyboard

- `Ctrl+S` save
- `F5` or `Ctrl+Enter` render
- `F12` developer tools

## Project layout

```
src/main        Electron main process: projects, OpenSCAD runner, mesh I/O, slicer export, AI providers
src/preload     safe bridge between the window and the main process
src/renderer    React UI: code editor, three.js viewer, chat, operations, dialogs
src/shared      types and the OpenSCAD source tools shared by both sides
library         hardware.scad, skadis.scad and the ready-made designs, shared with the OrcaSlicer panel
orca-plugin     the AI Designer panel for OrcaSlicer, its host patch and tests
tests           vitest tests for the pure code (npm test)
```

## License

MIT
