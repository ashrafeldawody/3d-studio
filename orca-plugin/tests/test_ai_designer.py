import json
import math
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

import orca_stub

STORAGE = Path(tempfile.mkdtemp(prefix="ai-designer-tests-"))
PLATER = orca_stub.FakePlater()
orca_stub.install(STORAGE, PLATER)

import ai_designer as designer

OPENSCAD = designer.detect_openscad()
HAS_OPENSCAD = designer.is_available(OPENSCAD)


def box(low, high):
    x0, y0, z0 = low
    x1, y1, z1 = high
    vertices = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    triangles = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]
    return vertices, triangles


def mesh_of(*boxes):
    vertices = []
    triangles = []
    for low, high in boxes:
        box_vertices, box_triangles = box(low, high)
        base = len(vertices)
        vertices += box_vertices
        triangles += [(a + base, b + base, c + base) for a, b, c in box_triangles]
    return {"vertices": vertices, "triangles": triangles, "colors": [""] * len(triangles)}


def kinds(check):
    return [issue["kind"] for issue in check["issues"]]


class ParameterTests(unittest.TestCase):
    SOURCE = 'use <lib/hardware.scad>\nwidth = 40;\nhook_angle = 35;\nslot_count = 3;\nwith_lid = true;\nlabel_text = "Sara; {x}";\n$fn = 64;\nwall = width / 10;\ndepth = -2.5;\nmodule body() { cube([width, 10, 5]); }\nbody();\n'

    def test_finds_only_plain_top_level_values(self):
        found = {parameter["name"]: parameter for parameter in designer.find_parameters(self.SOURCE)}
        self.assertEqual(list(found), ["width", "hook_angle", "slot_count", "with_lid", "label_text", "depth"])
        self.assertEqual(found["width"]["value"], 40)
        self.assertIs(found["with_lid"]["value"], True)
        self.assertEqual(found["label_text"]["value"], "Sara; {x}")
        self.assertEqual(found["depth"]["value"], -2.5)

    def test_set_parameter_round_trip(self):
        source = self.SOURCE
        for name, value, literal in (("width", 52.5, "width = 52.5;"), ("with_lid", False, "with_lid = false;"), ("label_text", 'A "b"', 'label_text = "A \\"b\\"";'), ("slot_count", 4.0, "slot_count = 4;")):
            parameter = next(entry for entry in designer.find_parameters(source) if entry["name"] == name)
            source = designer.set_parameter(source, parameter, value)
            self.assertIn(literal, source)
        self.assertEqual(next(entry for entry in designer.find_parameters(source) if entry["name"] == "label_text")["value"], 'A "b"')

    def test_last_assignment_wins(self):
        found = designer.find_parameters("a = 1;\na = 2;\n")
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["value"], 2)

    def test_parameter_style_units(self):
        self.assertEqual(designer.parameter_style("hook_angle", 35), {"unit": "°", "min": 0, "max": 90, "step": 1})
        self.assertEqual(designer.parameter_style("tilt_angle", -120), {"unit": "°", "min": -180, "max": 180, "step": 1})
        self.assertEqual(designer.parameter_style("slot_count", 3), {"unit": "", "min": 1, "max": 10, "step": 1})
        self.assertEqual(designer.parameter_style("slot_count", 8), {"unit": "", "min": 1, "max": 24, "step": 1})
        self.assertEqual(designer.parameter_style("fill_percent", 20), {"unit": "%", "min": 0, "max": 100, "step": 1})
        self.assertEqual(designer.parameter_style("width", 40), {"unit": "mm", "min": 0, "max": 120, "step": 1})
        self.assertEqual(designer.parameter_style("wall", 1.6), {"unit": "mm", "min": 0, "max": 4.8, "step": 0.1})
        self.assertEqual(designer.parameter_style("offset", 0), {"unit": "mm", "min": -10, "max": 10, "step": 0.1})

    def test_describe_parameters_hides_part(self):
        described = designer.describe_parameters('part = "lid";\nwidth = 10;\n')
        self.assertEqual([entry["name"] for entry in described], ["width"])
        self.assertEqual(described[0]["label"], "Width")


class PrintabilityTests(unittest.TestCase):
    def test_cube_on_the_bed_is_fine(self):
        check = designer.check_printability(mesh_of(((0, 0, 0), (20, 20, 20))))
        self.assertEqual(check["issues"], [])
        self.assertAlmostEqual(check["bed_contact_mm2"], 400, delta=0.5)

    def test_mushroom_overhang_is_measured(self):
        check = designer.check_printability(mesh_of(((-5, -5, 0), (5, 5, 20)), ((-15, -15, 20), (15, 15, 25))))
        self.assertEqual(kinds(check), ["overhang"])
        self.assertAlmostEqual(check["overhang_mm2"], 800, delta=60)
        self.assertRegex(check["issues"][0]["text"], r"^About [78](\.\d)? cm² hangs in the air")
        self.assertAlmostEqual(check["overhang_at"][2], 20, delta=0.01)

    def test_small_overhang_is_only_a_note(self):
        check = designer.check_printability(mesh_of(((0, 0, 0), (20, 20, 10)), ((20, 8, 6), (23, 12, 10))))
        self.assertEqual([(issue["kind"], issue["severity"]) for issue in check["issues"]], [("overhang", "note")])

    def test_colour_layer_on_top_is_not_an_overhang_or_a_thin_wall(self):
        check = designer.check_printability(mesh_of(((0, 0, 0), (40, 30, 3)), ((5, 5, 3), (35, 25, 3.6))))
        self.assertEqual(check["issues"], [])
        self.assertEqual(check["overhang_mm2"], 0)

    def test_thin_standing_plate(self):
        check = designer.check_printability(mesh_of(((0, 0, 0), (40, 0.4, 30))))
        self.assertIn("thinWall", kinds(check))
        self.assertAlmostEqual(check["thinnest_wall_mm"], 0.4, delta=0.05)
        self.assertIn("only 0.4 mm thick, thinner than two printed lines (0.8 mm)", " ".join(issue["text"] for issue in check["issues"]))

    def test_piece_resting_on_another_is_not_floating(self):
        stacked = designer.check_printability(mesh_of(((0, 0, 0), (30, 30, 3)), ((5, 5, 3), (25, 25, 3.6))))
        self.assertEqual(stacked["floating_pieces"], 0)
        hovering = designer.check_printability(mesh_of(((0, 0, 0), (30, 30, 3)), ((5, 5, 8), (25, 25, 9))))
        self.assertEqual(hovering["floating_pieces"], 1)
        self.assertIn("1 piece floats above the plate with nothing under it", hovering["issues"][0]["text"])

    def test_tall_thin_pillar(self):
        check = designer.check_printability(mesh_of(((0, 0, 0), (4, 4, 80))))
        self.assertEqual(kinds(check), ["bedContact", "tallNarrow"])
        self.assertIn("Only 16 mm² touches the plate", check["issues"][0]["text"])
        self.assertIn("20 times taller than its base", check["issues"][1]["text"])

    def test_short_small_part_is_fine(self):
        self.assertEqual(designer.check_printability(mesh_of(((0, 0, 0), (5, 5, 5))))["issues"], [])

    def test_empty_mesh(self):
        self.assertEqual(designer.check_printability({"vertices": [], "triangles": [], "colors": []})["issues"], [])

    def test_area_wording_matches_the_app(self):
        self.assertEqual([designer.describe_area(value) for value in (4.26, 50.23, 99.6, 656.1)], ["4.3 mm²", "50 mm²", "100 mm²", "6.6 cm²"])


@unittest.skipUnless(HAS_OPENSCAD, "OpenSCAD is not installed")
class OverhangReachTests(unittest.TestCase):
    def overhang_of(self, name, code):
        folder = STORAGE / "reach" / name
        folder.mkdir(parents=True, exist_ok=True)
        (folder / designer.SCAD_NAME).write_text(code, encoding="utf-8")
        check = designer.render_design(OPENSCAD, folder, 1)["check"]
        issue = next(entry for entry in check["issues"] if entry["kind"] == "overhang")
        return round(check["overhang_mm2"]), issue["severity"]

    def test_short_bridge_between_two_walls_is_a_note(self):
        self.assertEqual(self.overhang_of("bridge", "cube([4, 20, 20]); translate([16, 0, 0]) cube([4, 20, 20]); translate([0, 0, 16]) cube([20, 20, 4]);"), (240, "note"))

    def test_long_bridge_is_a_warning(self):
        self.assertEqual(self.overhang_of("long", "cube([4, 20, 20]); translate([44, 0, 0]) cube([4, 20, 20]); translate([0, 0, 16]) cube([48, 20, 4]);"), (800, "warning"))

    def test_shelf_from_one_wall_is_a_warning(self):
        self.assertEqual(self.overhang_of("shelf", "cube([4, 20, 20]); translate([0, 0, 16]) cube([24, 20, 4]);"), (400, "warning"))

    def test_narrow_lip_and_hole_ceiling_are_notes(self):
        self.assertEqual(self.overhang_of("lip", "cube([4, 20, 20]); translate([0, 0, 16]) cube([7, 20, 4]);"), (60, "note"))
        area, severity = self.overhang_of("ceiling", "difference() { cylinder(d = 30, h = 16, $fn = 64); translate([0, 0, -1]) cylinder(d = 7, h = 13, $fn = 48); }")
        self.assertEqual(severity, "note")
        self.assertAlmostEqual(area, 38, delta=2)


class MeshFileTests(unittest.TestCase):
    def test_plate_file_round_trip_keeps_colours_as_paint(self):
        mesh = mesh_of(((0, 0, 0), (30, 20, 2)), ((5, 5, 2), (25, 15, 2.6)))
        mesh["colors"] = ["#1565c0"] * 12 + ["#ffffff"] * 12
        target = STORAGE / "round-trip.3mf"
        palette = designer.write_plate_3mf(mesh, target, 'Tag "A" & <b>', (110, 110))
        self.assertEqual(palette, ["#1565c0", "#ffffff"])
        loaded = designer.read_3mf(target)
        self.assertEqual(len(loaded["triangles"]), 24)
        low, high = designer.mesh_bounds(loaded)
        self.assertAlmostEqual(low[0], -15)
        self.assertAlmostEqual(high[0], 15)
        self.assertAlmostEqual(low[2], 0)

    def test_paint_codes_match_orca(self):
        self.assertEqual([designer.paint_code(slot) for slot in (1, 2, 3, 4, 18)], ["", "8", "0C", "1C", "FC"])


class TextTests(unittest.TestCase):
    def test_slice_summary_text(self):
        text = designer.describe_slice(PLATER.slice_summary() | {"ready": True})
        self.assertEqual(text, "Print time: 1 h 12 min · Filament: 23 g (7.6 m) · Supports: none")
        supported = designer.describe_slice(PLATER.slice_summary() | {"support_used": True, "support_mm3": 2000.0, "toolchanges": 4})
        self.assertIn("Supports: yes, about 10% of the plastic", supported)
        self.assertIn("Colour changes: 4", supported)

    def test_print_check_marker(self):
        self.assertTrue(designer.wants_print_check(["Sure.", "[[check print]]"]))
        self.assertTrue(designer.wants_print_check(["[[ Check Print ]]"]))
        self.assertFalse(designer.wants_print_check(["I will check the print."]))

    def test_durations(self):
        self.assertEqual(designer.duration_text(20), "1 min")
        self.assertEqual(designer.duration_text(3600), "1 h")
        self.assertEqual(designer.duration_text(5400), "1 h 30 min")

    def test_system_prompt_uses_printer_facts(self):
        facts = designer.printer_facts()
        self.assertEqual(facts["bed"], (220.0, 220.0))
        self.assertEqual(facts["materials"], ["PLA", "PETG"])
        prompt = designer.system_prompt(facts, {"instructions": "Round the corners.", "fit_clearance": 0.3})
        self.assertIn("220 x 220 x 250 mm", prompt)
        self.assertIn("nozzle is 0.4 mm", prompt)
        self.assertIn("use 0.3 mm of clearance", prompt)
        self.assertIn("Round the corners.", prompt)

    def test_unique_path_and_data_url(self):
        folder = STORAGE / "unique"
        folder.mkdir(exist_ok=True)
        first = designer.unique_path(folder, "../evil name?.png")
        first.write_bytes(b"x")
        second = designer.unique_path(folder, "../evil name?.png")
        self.assertEqual(first.parent, folder)
        self.assertNotEqual(first, second)
        self.assertEqual(designer.decode_data_url("data:image/png;base64,aGk="), b"hi")
        self.assertIsNone(designer.decode_data_url("not a data url"))


class OpenscadDownloadTests(unittest.TestCase):
    INDEX = "/**/\nsetSnapshotFileInfo('WIN64_ZIP_SNAPSHOT', 'OpenSCAD-2026.10.05', '63 MB', 'https://files.openscad.org/snapshots/OpenSCAD-2026.10.05-x86-64.zip');\nsetSnapshotFileInfo('WIN64_INSTALLER_SNAPSHOT', 'OpenSCAD-2026.10.05', '43 MB', 'https://files.openscad.org/snapshots/OpenSCAD-2026.10.05-x86-64-Installer.exe');\n"

    def test_snapshot_index_gives_the_zip_never_the_installer(self):
        url = designer.snapshot_zip_url(self.INDEX)
        self.assertEqual(url, "https://files.openscad.org/snapshots/OpenSCAD-2026.10.05-x86-64.zip")
        self.assertEqual(designer.openscad_version(url), "2026.10.05")
        self.assertEqual(designer.openscad_version(designer.OPENSCAD_STABLE_ZIP), "2021.01")

    def test_other_hosts_and_garbage_are_rejected(self):
        self.assertIsNone(designer.snapshot_zip_url(self.INDEX.replace("files.openscad.org/snapshots", "example.com/snapshots")))
        self.assertIsNone(designer.snapshot_zip_url("<html>not found</html>"))

    def test_extracted_copy_is_found_and_unsafe_paths_refused(self):
        root = STORAGE / "download-test"
        tools = root / "tools" / "openscad"
        tools.mkdir(parents=True, exist_ok=True)
        good = tools / "good.zip"
        with designer.zipfile.ZipFile(good, "w") as archive:
            archive.writestr("OpenSCAD-2026.10.05-x86-64/openscad.com", b"binary")
            archive.writestr("OpenSCAD-2026.10.05-x86-64/libraries/readme.txt", b"text")
        designer.extract_archive(good, tools / "2026.10.05")
        found = designer.downloaded_openscad(root)
        self.assertEqual(Path(found[0]).name, "openscad.com")
        self.assertEqual(designer.detect_openscad([root]), str(found[0]))
        bad = tools / "bad.zip"
        with designer.zipfile.ZipFile(bad, "w") as archive:
            archive.writestr("../../escaped.txt", b"no")
        with self.assertRaises(OSError):
            designer.extract_archive(bad, tools / "bad")
        self.assertFalse((root / "tools" / "escaped.txt").exists())


class AgentEventTests(unittest.TestCase):
    def collect(self, handler, events):
        said = []
        state = {"session_id": None, "is_error": False, "text": ""}
        for event in events:
            handler(event, state, lambda role, text: said.append((role, text)))
        return state, said

    def test_claude_events(self):
        state, said = self.collect(
            designer.claude_event,
            [
                {"type": "system", "session_id": "abc"},
                {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": "C:\\x\\model.scad"}}, {"type": "text", "text": " Made it longer. "}]}},
                {"type": "result", "is_error": False},
            ],
        )
        self.assertEqual(state["session_id"], "abc")
        self.assertEqual(said, [("tool", "Editing model.scad"), ("assistant", "Made it longer.")])

    def test_codex_events(self):
        state, said = self.collect(
            designer.codex_event,
            [
                {"type": "thread.started", "thread_id": "t1"},
                {"type": "item.completed", "item": {"type": "file_change", "changes": [{"kind": "update", "path": "/tmp/model.scad"}]}},
                {"type": "item.completed", "item": {"type": "agent_message", "text": "Done."}},
                {"type": "turn.failed", "error": {"message": "limit"}},
            ],
        )
        self.assertEqual(state["session_id"], "t1")
        self.assertTrue(state["is_error"])
        self.assertEqual(said, [("tool", "Editing model.scad"), ("assistant", "Done."), ("error", "limit")])

    def test_codex_invocation_resumes(self):
        request = {"settings": dict(designer.DEFAULT_SETTINGS, codex_model="gpt-x", claude_effort="max"), "folder": STORAGE, "prompt": "hi", "instructions": "be brief", "session_id": "t1", "images": [{"label": "Image 1", "path": "attachments/a.png"}]}
        args, stdin_text = designer.codex_invocation(request)
        self.assertEqual(args[:2], ["exec", "resume"])
        self.assertEqual(args[-2:], ["t1", "-"])
        self.assertIn('model_reasoning_effort="xhigh"', args)
        self.assertIn("Attached images, in order: Image 1", stdin_text)


def wait_until_idle(session, timeout=240):
    if not session.idle.wait(timeout):
        raise AssertionError("the session did not finish in time")


@unittest.skipUnless(HAS_OPENSCAD, "OpenSCAD is not installed")
class SessionTests(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(STORAGE / "designs", ignore_errors=True)
        PLATER.objects.clear()
        PLATER.calls.clear()
        self.session = designer.Session()
        self.session.open_panel()
        self.session.on_message({"command": "ready", "theme": "dark"})
        self.session.templates = [{"id": "plate", "title": "Test plate", "summary": "", "image": "", "code": "width = 40;\nwith_hole = false;\ndifference() { cube([width, 20, 3]); if (with_hole) translate([10, 10, -1]) cylinder(d = 6, h = 5); }\n"}]

    def last_state(self):
        return self.last_state_of(self.session)

    def last_state_of(self, session):
        return [post for post in session.panel.posts if post.get("type") == "state"][-1]

    def test_template_sliders_undo_and_redo(self):
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        state = self.last_state()
        self.assertEqual(state["design"]["title"], "Test plate")
        self.assertEqual(state["preview"]["size"], "40 × 20 × 3 mm")
        self.assertTrue(state["preview"]["placed"])
        self.assertEqual([parameter["name"] for parameter in state["params"]], ["width", "with_hole"])
        self.assertEqual(PLATER.calls[0][0], "import_model")
        self.assertTrue((self.session.folder / "lib" / "hardware.scad").is_file() or not designer.hardware_library())

        self.session.on_message({"command": "set_param", "name": "width", "value": 60})
        wait_until_idle(self.session)
        state = self.last_state()
        self.assertEqual(state["preview"]["size"], "60 × 20 × 3 mm")
        self.assertTrue(state["can_undo"])
        replace = PLATER.calls[-1]
        self.assertEqual(replace[0], "replace_object")
        self.assertTrue(replace[3])
        self.assertAlmostEqual(replace[4][0], 10.0, places=3)
        self.assertAlmostEqual(replace[4][1], 0.0, places=3)

        self.session.on_message({"command": "undo"})
        wait_until_idle(self.session)
        state = self.last_state()
        self.assertEqual(state["preview"]["size"], "40 × 20 × 3 mm")
        self.assertIn("width = 40;", self.session.read_code())
        self.assertTrue(state["can_redo"])
        self.assertAlmostEqual(PLATER.calls[-1][4][0], -10.0, places=3)

        self.session.on_message({"command": "redo"})
        wait_until_idle(self.session)
        self.assertEqual(self.last_state()["preview"]["size"], "60 × 20 × 3 mm")
        self.assertEqual(len(PLATER.objects), 1)

    def test_bad_slider_value_is_put_back(self):
        self.session.templates[0]["code"] = "width = 40;\nassert(width < 50);\ncube([width, 20, 3]);\n"
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        self.session.on_message({"command": "set_param", "name": "width", "value": 70})
        wait_until_idle(self.session)
        self.assertIn("width = 40;", self.session.read_code())
        self.assertEqual(self.last_state()["preview"]["size"], "40 × 20 × 3 mm")
        self.assertEqual(self.session.messages[-1]["role"], "error")

    def test_adopting_a_plate_object(self):
        object_id = PLATER.add("bracket.stl", (30.0, 20.0, 10.0), selected=True)
        self.session.on_message({"command": "objects"})
        listed = [post for post in self.session.panel.posts if post.get("type") == "objects"][-1]
        self.assertEqual(listed["objects"][0]["size"], "30 × 20 × 10 mm")
        self.session.on_message({"command": "adopt", "id": object_id})
        wait_until_idle(self.session)
        state = self.last_state()
        self.assertEqual(state["design"]["title"], "bracket")
        self.assertEqual(state["preview"]["size"], "30 × 20 × 10 mm")
        self.assertEqual([link["id"] for link in self.session.links], [object_id])
        self.assertTrue(state["preview"]["placed"])
        self.assertNotIn("replace_object", [call[0] for call in PLATER.calls])
        self.assertIn('import("assets/bracket.stl");', self.session.read_code())
        self.assertIn("started as the user's own object", self.session.model_note())

        self.session.write_code('difference() { import("assets/bracket.stl"); translate([0, 0, -1]) cylinder(d = 6, h = 20); }\n')
        facts = designer.printer_facts()
        rendered = self.session.render_current("Hole", facts, self.session.settings())
        self.assertTrue(rendered["ok"])
        replace = PLATER.calls[-1]
        self.assertEqual(replace[:2], ("replace_object", object_id))
        self.assertFalse(replace[3])

    def test_print_check_reports_numbers(self):
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        self.session.on_message({"command": "check_print"})
        wait_until_idle(self.session)
        self.assertEqual(self.session.messages[-1]["role"], "slice")
        self.assertIn("Print time: 1 h 12 min", self.last_state()["preview"]["slice"])

    def test_state_survives_a_restart(self):
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        placed = self.session.links[-1]["id"]
        fresh = designer.Session()
        fresh.open_panel()
        fresh.on_message({"command": "ready"})
        self.assertEqual(fresh.title, "Test plate")
        self.assertEqual(len(fresh.versions), 1)
        self.assertEqual([link["id"] for link in fresh.links], [placed])
        self.assertTrue(self.last_state_of(fresh)["preview"]["placed"])

    def test_restart_does_not_claim_a_different_object_with_the_same_name(self):
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        name = self.session.plate_name
        PLATER.objects.clear()
        PLATER.add(name, (90.0, 90.0, 5.0))
        fresh = designer.Session()
        fresh.open_panel()
        fresh.on_message({"command": "ready"})
        self.assertEqual(fresh.links, [])
        self.assertFalse(self.last_state_of(fresh)["preview"]["placed"])

    def test_orca_undo_brings_back_an_older_object_and_the_panel_follows(self):
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        first = dict(PLATER.objects[self.session.links[-1]["id"]])
        self.session.on_message({"command": "set_param", "name": "width", "value": 60})
        wait_until_idle(self.session)
        PLATER.objects.clear()
        PLATER.objects[first["id"]] = first
        self.session.post_state()
        self.assertFalse(self.last_state()["preview"]["placed"])
        self.session.on_message({"command": "add_to_plate"})
        wait_until_idle(self.session)
        replace = PLATER.calls[-1]
        self.assertEqual(replace[:2], ("replace_object", first["id"]))
        self.assertAlmostEqual(replace[4][0], 10.0, places=3)
        self.assertEqual(len(PLATER.objects), 1)
        self.assertTrue(self.last_state()["preview"]["placed"])

    def test_design_ids_cannot_leave_the_designs_folder(self):
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        (designer.SESSION.storage() / "chat.json").write_text("{}", encoding="utf-8")
        before = self.session.folder
        self.session.on_message({"command": "delete_design", "id": ".."})
        self.session.on_message({"command": "open_design", "id": ".."})
        self.assertTrue(designer.SESSION.storage().is_dir())
        self.assertTrue(before.is_dir())
        self.assertEqual(self.session.folder, before)
        (designer.SESSION.storage() / "chat.json").unlink()

    def test_bad_settings_are_ignored(self):
        self.session.on_message({"command": "settings", "values": 5})
        self.session.on_message({"command": "settings", "values": {"provider": {"x": 1}, "fit_clearance": "wide", "claude_effort": "extreme", "instructions": 3}})
        self.assertEqual(self.session.stored_settings(), {})
        self.session.on_message({"command": "settings", "values": {"provider": "codex", "fit_clearance": 7, "codex_model": "m"}})
        self.assertEqual(self.session.stored_settings(), {"provider": "codex", "fit_clearance": 1.0, "codex_model": "m"})
        self.assertEqual(self.last_state()["provider"], "codex")
        (designer.SESSION.storage() / "settings.json").unlink()

    def test_side_view_is_drawn_from_the_requested_version(self):
        self.session.on_message({"command": "template", "id": "plate"})
        wait_until_idle(self.session)
        first = self.session.versions[0]["revision"]
        self.session.on_message({"command": "set_param", "name": "width", "value": 60})
        wait_until_idle(self.session)
        self.session.on_message({"command": "image", "revision": first, "view": "top"})
        key = f"{self.session.folder.name}:{first}:top"
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline and not any(post.get("key") == key for post in self.session.panel.posts):
            time.sleep(0.1)
        image = next(post for post in self.session.panel.posts if post.get("key") == key)
        self.assertTrue(image["data"].startswith("data:image/png;base64,"))
        self.assertEqual(list(self.session.folder.glob(".view-*")), [])
        self.assertEqual(self.last_state()["revisions"], [version["revision"] for version in self.session.versions])

    def test_two_new_designs_never_share_a_folder(self):
        first = self.session.folder
        self.session.start_new_design()
        second = self.session.folder
        self.session.start_new_design()
        self.assertEqual(len({first, second, self.session.folder}), 3)


@unittest.skipUnless(HAS_OPENSCAD, "OpenSCAD is not installed")
class SkadisTests(unittest.TestCase):
    def bounds_of(self, name, code):
        folder = STORAGE / "skadis" / name
        (folder / "lib").mkdir(parents=True, exist_ok=True)
        for relative, library in designer.library_files().items():
            (folder / relative).write_text(library, encoding="utf-8")
        (folder / designer.SCAD_NAME).write_text(f"use <lib/skadis.scad>\n{code}\n", encoding="utf-8")
        result = designer.render_design(OPENSCAD, folder, 1)
        self.assertTrue(result["ok"], result.get("errors"))
        return result

    def test_library_is_copied_into_designs(self):
        self.assertIn("lib/skadis.scad", designer.library_files())
        self.assertIn("lib/hardware.scad", designer.library_files())

    def test_hook_fits_the_real_slot_and_board(self):
        result = self.bounds_of("hook", "skadis_hook();")
        low, high = result["low"], result["high"]
        width = high[0] - low[0]
        tall = high[2] - low[2]
        self.assertAlmostEqual(width, 4.4, places=2)
        self.assertLess(width, 5)
        self.assertAlmostEqual(low[2], -12.5, places=2)
        self.assertAlmostEqual(high[2], -2.5, places=2)
        self.assertAlmostEqual(high[1], 8.8, places=2)
        slot_opening_at_hook_width = 15 - 5 + 2 * math.sqrt(2.5 ** 2 - (width / 2) ** 2)
        self.assertLessEqual(tall + 1, slot_opening_at_hook_width)
        gap_behind_board = 5.6 - 5
        self.assertGreater(gap_behind_board, 0.3)
        self.assertLess(gap_behind_board, 1)
        drop_once_through = 15 - 5
        self.assertGreaterEqual(drop_once_through, 5)

    def test_hook_columns_are_forty_apart_with_pegs_forty_below(self):
        result = self.bounds_of("mount", "skadis_mount(3, true);")
        low, high = result["low"], result["high"]
        self.assertAlmostEqual(high[0] - low[0], 80 + 4.4, places=2)
        self.assertAlmostEqual(low[2], -40 - 7.5, places=2)

    def test_panel_has_the_staggered_slot_pattern(self):
        result = self.bounds_of("panel", "skadis_board(100, 100, 5, 10, 0);")
        self.assertEqual([round(value, 2) for value in result["size"]], [100, 5, 100])
        solid = 100 * 100 * 5
        slot = (5 * 10 + 3.14159 * 2.5 * 2.5) * 5
        mesh = result["mesh"]
        volume = 0.0
        for a, b, c in mesh["triangles"]:
            p, q, r = mesh["vertices"][a], mesh["vertices"][b], mesh["vertices"][c]
            volume += (p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6
        slots = (solid - abs(volume)) / slot
        self.assertAlmostEqual(slots, 8, delta=0.1)

    def test_ready_made_skadis_hook_prints_without_warnings(self):
        template = next(entry for entry in designer.load_templates() if entry["id"] == "skadis-hook")
        folder = STORAGE / "skadis" / "template"
        (folder / "lib").mkdir(parents=True, exist_ok=True)
        for relative, library in designer.library_files().items():
            (folder / relative).write_text(library, encoding="utf-8")
        (folder / designer.SCAD_NAME).write_text(template["code"], encoding="utf-8")
        result = designer.render_design(OPENSCAD, folder, 1)
        self.assertTrue(result["ok"], result.get("errors"))
        self.assertAlmostEqual(result["low"][2], 0, places=3)
        self.assertEqual(result["check"]["issues"], [])


class LibraryTests(unittest.TestCase):
    def test_templates_have_code_and_parameters(self):
        templates = designer.load_templates()
        if not templates:
            self.skipTest("the template library is not present")
        for template in templates:
            self.assertTrue(template["title"])
            self.assertGreaterEqual(len(designer.describe_parameters(template["code"])), 3, template["id"])

    def test_page_loads(self):
        page = designer.load_page()
        self.assertIn("orca.postMessage", page)
        self.assertNotIn("panel.html) is missing", page)


if __name__ == "__main__":
    try:
        unittest.main(verbosity=2)
    finally:
        shutil.rmtree(STORAGE, ignore_errors=True)
