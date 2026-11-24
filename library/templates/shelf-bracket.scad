use <lib/hardware.scad>

shelf_arm_length = 90;
wall_arm_length = 110;
bracket_width = 36;
plate_thickness = 5;
rib_thickness = 4;
corner_radius = 6;
screw_diameter = 4;
with_countersunk_screws = true;

supported_screw_diameters = [2, 2.5, 3, 4, 5, 6, 8];

function nearest_supported_screw_diameter(diameter, index = 0, best = 0) =
  index >= len(supported_screw_diameters) ? supported_screw_diameters[best]
  : nearest_supported_screw_diameter(
      diameter,
      index + 1,
      abs(supported_screw_diameters[index] - diameter) < abs(supported_screw_diameters[best] - diameter) ? index : best
    );

screw_size = str("M", nearest_supported_screw_diameter(screw_diameter));
screw_head = with_countersunk_screws ? "countersunk" : "none";
head_diameter = screw_head_diameter(screw_size, "countersunk");
countersink_depth = (head_diameter - screw_clearance_diameter(screw_size)) / 2;

plate = max(plate_thickness, 3, with_countersunk_screws ? countersink_depth + 1.6 : 0);
rib = max(rib_thickness, 1.6);
width = max(bracket_width, 2 * rib + head_diameter + 8);
wall_arm = max(wall_arm_length, plate + 3 * head_diameter + 12);
shelf_arm = max(shelf_arm_length, plate + 3 * head_diameter + 12);
rounding = min(max(corner_radius, 0.5), width / 2 - 0.1);
hole_end_margin = max(rounding, head_diameter / 2 + 4);
hole_corner_margin = plate + head_diameter / 2 + 6;
rib_end_margin = rounding + 2;

module plate_outline(length) {
  hull() {
    translate([-width / 2, 0]) square([width, 0.01]);
    for (side = [-1, 1])
      translate([side * (width / 2 - rounding), length - rounding])
        circle(r = rounding, $fn = 48);
  }
}

module wall_arm_plate() {
  linear_extrude(plate) plate_outline(wall_arm);
}

module shelf_arm_plate() {
  translate([0, plate, 0])
    rotate([90, 0, 0])
      linear_extrude(plate) plate_outline(shelf_arm);
}

module side_rib() {
  rotate([90, 0, 90])
    linear_extrude(rib, center = true)
      polygon([
        [plate - 0.01, plate - 0.01],
        [wall_arm - rib_end_margin, plate - 0.01],
        [plate - 0.01, shelf_arm - rib_end_margin]
      ]);
}

module side_ribs() {
  for (side = [-1, 1])
    translate([side * (width / 2 - rib / 2), 0, 0])
      side_rib();
}

module wall_arm_screw_holes() {
  for (distance = [hole_corner_margin, wall_arm - hole_end_margin])
    translate([0, distance, plate])
      screw_hole(screw_size, plate + 1, head = screw_head);
}

module shelf_arm_screw_holes() {
  for (distance = [hole_corner_margin, shelf_arm - hole_end_margin])
    translate([0, plate, distance])
      rotate([-90, 0, 0])
        screw_hole(screw_size, plate + 1, head = screw_head);
}

difference() {
  union() {
    wall_arm_plate();
    shelf_arm_plate();
    side_ribs();
  }
  wall_arm_screw_holes();
  shelf_arm_screw_holes();
}
