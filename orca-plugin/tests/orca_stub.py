import re
import struct
import sys
import types
import zipfile


class FakePanel:
    def __init__(self):
        self.posts = []
        self.open = True

    def post(self, payload):
        self.posts.append(payload)

    def show(self):
        self.open = True

    def close(self):
        self.open = False

    def is_open(self):
        return self.open


class FakePlater:
    def __init__(self):
        self.objects = {}
        self.next_id = 100
        self.calls = []
        self.sliced = False

    def add(self, name, size=(10.0, 10.0, 10.0), selected=False):
        object_id = self.next_id
        self.next_id += 1
        self.objects[object_id] = {"id": object_id, "name": name, "size": size, "copies": 1, "parts": 1, "triangles": 12, "selected": selected, "painted": False}
        return object_id

    def import_model(self, path):
        self.calls.append(("import_model", path))
        return [self.add(*describe_model(path))]

    def replace_object(self, object_id, path, keep_rotation_and_scale=True, shift=(0.0, 0.0)):
        self.calls.append(("replace_object", object_id, path, keep_rotation_and_scale, tuple(shift)))
        self.objects.pop(object_id, None)
        return [self.add(*describe_model(path))]

    def delete_object(self, object_id):
        self.calls.append(("delete_object", object_id))
        return self.objects.pop(object_id, None) is not None

    def plate_objects(self):
        return list(self.objects.values())

    def export_object_stl(self, object_id, path):
        self.calls.append(("export_object_stl", object_id, path))
        entry = self.objects.get(object_id)
        if entry is None:
            return None
        write_cube_stl(path, entry["size"])
        return {"name": entry["name"], "size": entry["size"], "triangles": 12}

    def start_slice(self):
        self.calls.append(("start_slice",))
        self.sliced = bool(self.objects)
        return self.sliced

    def slice_summary(self):
        return {
            "slicing": False,
            "ready": self.sliced,
            "print_seconds": 4320.0,
            "prepare_seconds": 300.0,
            "filament_grams": 23.4,
            "filament_mm": 7600.0,
            "cost": 0.0,
            "toolchanges": 0,
            "support_used": False,
            "model_mm3": 18000.0,
            "support_mm3": 0.0,
            "wipe_tower_mm3": 0.0,
            "toolpath_outside": False,
        }


def describe_model(path):
    with zipfile.ZipFile(path) as archive:
        model = archive.read("3D/3dmodel.model").decode("utf-8")
        settings = archive.read("Metadata/model_settings.config").decode("utf-8")
    points = [(float(x), float(y), float(z)) for x, y, z in re.findall(r'<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"', model)]
    size = tuple(max(point[axis] for point in points) - min(point[axis] for point in points) for axis in range(3))
    name = re.search(r'key="name" value="([^"]*)"', settings)
    return (name[1] if name else "imported"), size


def write_cube_stl(path, size):
    x, y, z = size[0] / 2, size[1] / 2, size[2]
    corners = [(-x, -y, 0), (x, -y, 0), (x, y, 0), (-x, y, 0), (-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z)]
    faces = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]
    with open(path, "wb") as target:
        target.write(b"\0" * 80)
        target.write(struct.pack("<I", len(faces)))
        for face in faces:
            target.write(struct.pack("<3f", 0.0, 0.0, 0.0))
            for index in face:
                target.write(struct.pack("<3f", *corners[index]))
            target.write(b"\0\0")


class FakePreset:
    name = "Test Printer 0.4 nozzle"


class FakeBundle:
    values = {"printable_area": "0x0,220x0,220x220,0x220", "printable_height": "250", "nozzle_diameter": "0.4", "layer_height": "0.2", "filament_type": "PLA;PETG"}

    def current_printer_preset(self):
        return FakePreset()

    def full_config_value(self, key):
        return self.values.get(key, "")

    def current_filament_preset_names(self):
        return ["Generic PLA", "Generic PETG"]


def install(storage, plater=None):
    orca = types.ModuleType("orca")
    script = types.ModuleType("orca.script")
    host = types.ModuleType("orca.host")
    ui = types.ModuleType("orca.host.ui")
    plugin = types.ModuleType("orca.host.plugin")

    class ScriptPluginCapabilityBase:
        def get_config(self):
            return "{}"

    class Base:
        pass

    class ExecutionResult:
        @staticmethod
        def success(text):
            return ("success", text)

    panels = []

    def create_dock_panel(**options):
        panel = FakePanel()
        panel.options = options
        panels.append(panel)
        return panel

    script.ScriptPluginCapabilityBase = ScriptPluginCapabilityBase
    orca.script = script
    orca.base = Base
    orca.plugin = lambda cls: cls
    orca.register_capability = lambda capability: None
    orca.request_permissions = lambda **permissions: None
    orca.ExecutionResult = ExecutionResult
    ui.create_dock_panel = create_dock_panel
    plugin.storage = lambda: str(storage)
    host.ui = ui
    host.plugin = plugin
    host.preset_bundle = lambda: FakeBundle()
    host.plater = lambda: plater
    orca.host = host
    orca.panels = panels
    for name, module in (("orca", orca), ("orca.script", script), ("orca.host", host), ("orca.host.ui", ui), ("orca.host.plugin", plugin)):
        sys.modules[name] = module
    return orca
