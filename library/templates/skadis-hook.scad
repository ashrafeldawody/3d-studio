use <lib/skadis.scad>

hook_reach = 35;
hook_tip_height = 15;
hook_width = 16;
hook_thickness = 5;
plate_height = 62;
plate_thickness = 4;
with_lower_peg = false;

width = max(hook_width, 6);
arm = max(hook_thickness, 3);
plate = max(plate_thickness, 2.4);
reach = max(hook_reach, 5);
tip = max(hook_tip_height, 3);
hooks_below_top = 10 + 2;
height_for_lower_peg = hooks_below_top + skadis_spacing() + skadis_slot_size()[1] / 2 + 2;
tall = max(plate_height, with_lower_peg ? height_for_lower_peg : 26, arm + 12);
slot_column = skadis_hook_size()[0] / 2;

module rounded_bar_end(at_depth, at_height) {
  translate([0, at_depth, at_height])
    rotate([0, 90, 0])
      cylinder(d = arm, h = width, $fn = 48);
}

module hook_body() {
  translate([0, -plate, -tall]) cube([width, plate, tall]);
  hull() {
    translate([0, -plate, -tall]) cube([width, plate, arm]);
    rounded_bar_end(-plate - reach - arm / 2, -tall + arm / 2);
  }
  hull() {
    rounded_bar_end(-plate - reach - arm / 2, -tall + arm / 2);
    rounded_bar_end(-plate - reach - arm / 2, -tall + arm / 2 + tip);
  }
}

module hook_as_it_hangs() {
  hook_body();
  translate([slot_column, 0, -hooks_below_top]) {
    skadis_hook();
    if (with_lower_peg) translate([0, 0, -skadis_spacing()]) skadis_peg();
  }
}

rotate([0, -90, 0]) hook_as_it_hangs();
