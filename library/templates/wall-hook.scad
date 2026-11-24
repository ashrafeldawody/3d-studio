use <lib/hardware.scad>

hook_opening = 25;
hook_width = 20;
hook_thickness = 6;
tip_height = 14;
plate_height = 80;
plate_thickness = 5;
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

opening_radius = max(hook_opening, 5) / 2;
arm = max(hook_thickness, 3);
outer_radius = opening_radius + arm;
plate = max(plate_thickness, 3, with_countersunk_screws ? countersink_depth + 1.6 : 0);
width = max(hook_width, head_diameter + 5);
tip = max(tip_height, 0);
edge_margin = max(8, head_diameter / 2 + 4);
driver_room = head_diameter / 2 + 3;

lower_hole_y = edge_margin;
hook_center_x = plate + opening_radius;
hook_center_y = lower_hole_y + driver_room + outer_radius;
tip_top_y = hook_center_y + tip + arm / 2;
upper_hole_y = max(max(plate_height, 20) - edge_margin, tip_top_y + driver_room);
plate_top_y = upper_hole_y + edge_margin;
profile_rounding = min(1.5, plate / 2 - 0.2);

module wall_plate_profile() {
  offset(r = profile_rounding, $fn = 32)
    offset(delta = -profile_rounding)
      square([plate, plate_top_y]);
}

module lower_half_disc(radius) {
  intersection() {
    circle(r = radius, $fn = 96);
    translate([-radius, -radius]) square([2 * radius, radius]);
  }
}

module hook_root_profile() {
  hull() {
    intersection() {
      lower_half_disc(outer_radius);
      translate([-outer_radius, -outer_radius]) square([outer_radius, outer_radius]);
    }
    translate([-opening_radius - 0.01, -outer_radius]) square([0.01, outer_radius]);
  }
}

module hook_tip_profile() {
  translate([opening_radius, 0]) square([arm, tip + 0.01]);
  translate([opening_radius + arm / 2, tip]) circle(d = arm, $fn = 48);
}

module hook_profile() {
  translate([hook_center_x, hook_center_y]) {
    difference() {
      union() {
        lower_half_disc(outer_radius);
        hook_root_profile();
      }
      circle(r = opening_radius, $fn = 96);
    }
    hook_tip_profile();
  }
}

module hook_body() {
  linear_extrude(width)
    intersection() {
      union() {
        wall_plate_profile();
        hook_profile();
      }
      square([hook_center_x + outer_radius + 1, plate_top_y + 1]);
    }
}

module screw_hole_through_plate(height_on_plate) {
  translate([plate, height_on_plate, width / 2])
    rotate([0, 90, 0])
      screw_hole(screw_size, plate + 1, head = screw_head);
}

difference() {
  hook_body();
  screw_hole_through_plate(lower_hole_y);
  screw_hole_through_plate(upper_hole_y);
}
