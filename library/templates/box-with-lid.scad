part = "both";

inner_width = 80;
inner_depth = 50;
inner_height = 30;
wall_thickness = 2;
floor_thickness = 1.6;
corner_radius = 6;
lid_lip_height = 6;
lid_clearance = 0.2;
with_finger_notches = true;

cavity_width = max(inner_width, 10);
cavity_depth = max(inner_depth, 10);
cavity_height = max(inner_height, 5);
wall = max(wall_thickness, 1.2);
base = max(floor_thickness, 0.8);
outer_width = cavity_width + 2 * wall;
outer_depth = cavity_depth + 2 * wall;
outer_radius = min(max(corner_radius, 0.5), min(outer_width, outer_depth) / 2 - 0.1);
cavity_radius = max(outer_radius - wall, 0.4);
box_height = base + cavity_height;
lip_height = min(max(lid_lip_height, 2), cavity_height);
fit_gap = min(max(lid_clearance, 0), 1);
edge_chamfer = min(0.6, base / 2);
notch_width = min(22, cavity_width * 0.4);
notch_depth = min(5, lip_height - 0.5);
lid_offset = outer_depth + 10;

module rounded_rectangle(width, depth, radius) {
  safe_radius = max(min(radius, min(width, depth) / 2 - 0.05), 0.05);
  if (width > 0.2 && depth > 0.2)
    offset(r = safe_radius, $fn = 64)
      square([width - 2 * safe_radius, depth - 2 * safe_radius], center = true);
}

module slab_with_chamfered_bed_edge(width, depth, radius, height) {
  hull() {
    linear_extrude(0.01) rounded_rectangle(width - 2 * edge_chamfer, depth - 2 * edge_chamfer, radius - edge_chamfer);
    translate([0, 0, edge_chamfer]) linear_extrude(height - edge_chamfer) rounded_rectangle(width, depth, radius);
  }
}

module finger_notches() {
  translate([0, 0, box_height])
    rotate([90, 0, 0])
      scale([notch_width / 2, notch_depth, 1])
        cylinder(r = 1, h = outer_depth + 2, center = true, $fn = 64);
}

module box() {
  difference() {
    slab_with_chamfered_bed_edge(outer_width, outer_depth, outer_radius, box_height);
    translate([0, 0, base]) linear_extrude(cavity_height + 1) rounded_rectangle(cavity_width, cavity_depth, cavity_radius);
    if (with_finger_notches) finger_notches();
  }
}

module lid_lip() {
  lip_width = cavity_width - 2 * fit_gap;
  lip_depth = cavity_depth - 2 * fit_gap;
  lip_radius = cavity_radius - fit_gap;
  lead_in = min(0.5, wall / 3);
  difference() {
    hull() {
      linear_extrude(lip_height - lead_in) rounded_rectangle(lip_width, lip_depth, lip_radius);
      linear_extrude(lip_height) rounded_rectangle(lip_width - 2 * lead_in, lip_depth - 2 * lead_in, lip_radius - lead_in);
    }
    translate([0, 0, -1]) linear_extrude(lip_height + 2) rounded_rectangle(lip_width - 2 * wall, lip_depth - 2 * wall, lip_radius - wall);
  }
}

module lid() {
  slab_with_chamfered_bed_edge(outer_width, outer_depth, outer_radius, base);
  translate([0, 0, base]) lid_lip();
}

if (part == "box" || part == "both") box();
if (part == "lid") lid();
if (part == "both") translate([0, -lid_offset, 0]) lid();
