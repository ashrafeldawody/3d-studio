# /// script
# requires-python = ">=3.12"
# dependencies = []
#
# [tool.orcaslicer.plugin]
# name = "AI Designer host self-test"
# description = "Development only: exercises the plater calls the AI Designer panel relies on and writes a report."
# author = "Ashraf Eldawody"
# version = "0.1.0"
# ///
import json
import struct
import threading
import time
import traceback
from pathlib import Path

import orca

FACES = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]


def write_box(path, low, high):
    x0, y0, z0 = low
    x1, y1, z1 = high
    corners = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    with open(path, "wb") as target:
        target.write(b"\0" * 80)
        target.write(struct.pack("<I", len(FACES)))
        for face in FACES:
            target.write(struct.pack("<3f", 0.0, 0.0, 0.0))
            for index in face:
                target.write(struct.pack("<3f", *corners[index]))
            target.write(b"\0\0")


def read_box(path):
    data = Path(path).read_bytes()
    count = struct.unpack_from("<I", data, 80)[0]
    points = [struct.unpack_from("<3f", data, 84 + index * 50 + 12 + corner * 12) for index in range(count) for corner in range(3)]
    low = [min(point[axis] for point in points) for axis in range(3)]
    high = [max(point[axis] for point in points) for axis in range(3)]
    return {"triangles": count, "low": low, "high": high}


def find(objects, object_id):
    return next((dict(entry) for entry in objects if entry["id"] == object_id), None)


def wait_for_plater(deadline):
    while time.monotonic() < deadline:
        try:
            plater = orca.host.plater()
            if orca.host.gl_info() is not None:
                return plater
        except Exception:
            plater = None
        time.sleep(1)
    return None


def exercise(storage):
    report = {"steps": []}

    def step(name, value):
        report["steps"].append({"name": name, "value": value})

    plater = wait_for_plater(time.monotonic() + 900)
    if plater is None:
        report["error"] = "the plater never became available"
        return report
    time.sleep(6)
    step("abilities", {name: hasattr(plater, name) for name in ("import_model", "replace_object", "delete_object", "plate_objects", "export_object_stl", "start_slice", "slice_summary")})
    first = storage / "selftest-a.stl"
    write_box(first, (0, 0, 0), (20, 20, 10))
    ids = list(plater.import_model(str(first)))
    step("import_model", ids)
    before = find(plater.plate_objects(), ids[0])
    step("plate_objects after import", before)
    exported = plater.export_object_stl(ids[0], str(storage / "selftest-export.stl"))
    step("export_object_stl", {"result": dict(exported) if exported else None, "file": read_box(storage / "selftest-export.stl")})
    step("export unknown id", plater.export_object_stl(999999999, str(storage / "selftest-missing.stl")))
    grown = storage / "selftest-b.stl"
    write_box(grown, (0, 0, 0), (40, 20, 10))
    replaced = list(plater.replace_object(ids[0], str(grown), True, [10.0, 0.0]))
    step("replace_object keeping placement", replaced)
    after = find(plater.plate_objects(), replaced[0])
    step("plate_objects after replace", after)
    step("old id gone", find(plater.plate_objects(), ids[0]) is None)
    again = list(plater.replace_object(replaced[0], str(first), False, [0.0, 0.0]))
    step("replace_object position only", again)
    step("plate_objects after position-only replace", find(plater.plate_objects(), again[0]))
    started = plater.start_slice()
    step("start_slice", started)
    summary = dict(plater.slice_summary())
    deadline = time.monotonic() + 240
    while started and not summary["ready"] and time.monotonic() < deadline:
        time.sleep(0.5)
        summary = dict(plater.slice_summary())
    step("slice_summary", summary)
    step("delete_object", plater.delete_object(again[0]))
    step("objects left", len([entry for entry in plater.plate_objects() if entry["id"] in again]))
    return report


def run(storage):
    try:
        report = exercise(storage)
    except Exception:
        report = {"error": traceback.format_exc()}
    (storage / "selftest-report.json").write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")


class HostSelfTest(orca.script.ScriptPluginCapabilityBase):
    def get_name(self):
        return "AI Designer host self-test"

    def get_default_config(self):
        return {}

    def on_load(self):
        storage = Path(orca.host.plugin.storage())
        storage.mkdir(parents=True, exist_ok=True)
        (storage / "selftest-report.json").unlink(missing_ok=True)
        threading.Thread(target=run, args=(storage,), daemon=True).start()

    def on_unload(self):
        return

    def execute(self):
        return orca.ExecutionResult.success("The self-test runs when the plugin loads.")


@orca.plugin
class HostSelfTestPlugin(orca.base):
    def register_capabilities(self):
        orca.request_permissions(threading=True)
        orca.register_capability(HostSelfTest)
