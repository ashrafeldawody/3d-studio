use <lib/skadis.scad>

shelf_width = 120;
shelf_depth = 60;
shelf_thickness = 4;
plate_height = 62;
plate_thickness = 4;
rib_thickness = 4;
tool_hole_count = 0;
tool_hole_diameter = 12;

width = max(shelf_width, 30);
depth = max(shelf_depth, 15);
shelf = max(shelf_thickness, 2.4);
plate = max(plate_thickness, 2.4);
rib = min(max(rib_thickness, 2), width / 4);
tall = max(plate_height, shelf + 24);
hooks_below_top = shelf + 10;
hole_count = max(0, round(tool_hole_count));
hole = min(max(tool_hole_diameter, 3), depth - 8, hole_count > 0 ? width / hole_count - 4 : depth);
rib_reach = min(depth, tall - shelf) * 0.85;

module shelf_plate() {
  difference() {
    translate([-width / 2, -plate - depth, -shelf]) cube([width, depth + plate, shelf]);
    if (hole_count > 0)
      for (index = [0 : hole_count - 1])
        translate([(index + 0.5) * width / hole_count - width / 2, -plate - depth / 2, -shelf - 1])
          cylinder(d = hole, h = shelf + 2, $fn = 48);
  }
}

module rib(at_x) {
  translate([at_x, 0, 0])
    rotate([90, 0, 90])
      linear_extrude(rib)
        polygon([[-plate, -shelf], [-plate - rib_reach, -shelf], [-plate, -shelf - rib_reach]]);
}

module shelf_as_it_hangs() {
  translate([0, 0, 0]) skadis_back_plate(width, tall, plate, hooks_below_top, 0);
  shelf_plate();
  if (hole_count == 0) {
    rib(-width / 2);
    rib(width / 2 - rib);
  }
}

rotate([180, 0, 0]) shelf_as_it_hangs();
