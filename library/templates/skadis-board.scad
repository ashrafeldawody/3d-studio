use <lib/skadis.scad>

board_width = 200;
board_height = 200;
board_thickness = 5;
edge_margin = 12;
corner_radius = 8;
with_wall_spacers = true;
spacer_height = 12;
screw_diameter = 4;

width = max(board_width, 60);
height = max(board_height, 60);
thickness = max(board_thickness, 3);
edge = max(edge_margin, 6);
spacer = max(spacer_height, 10);
screw = min(max(screw_diameter, 2), 6);
spacer_diameter = screw + 8;
spacer_inset = spacer_diameter / 2 + 1;

module spacer_positions() {
  for (x = [-1, 1])
    for (y = [-1, 1])
      translate([x * (width / 2 - spacer_inset), y * (height / 2 - spacer_inset), 0])
        children();
}

difference() {
  union() {
    rotate([90, 0, 0]) skadis_board(width, height, thickness, max(edge, with_wall_spacers ? spacer_diameter + 2 : edge), corner_radius);
    if (with_wall_spacers) spacer_positions() cylinder(d = spacer_diameter, h = thickness + spacer, $fn = 48);
  }
  if (with_wall_spacers) {
    spacer_positions() translate([0, 0, -1]) cylinder(d = screw + 0.5, h = thickness + spacer + 2, $fn = 32);
    spacer_positions() translate([0, 0, -0.01]) cylinder(d1 = 2 * screw + 0.5, d2 = screw + 0.5, h = screw / 2 + 0.3, $fn = 32);
  }
}
