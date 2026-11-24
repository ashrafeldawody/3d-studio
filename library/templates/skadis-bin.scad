use <lib/skadis.scad>

inner_width = 80;
inner_depth = 45;
inner_height = 60;
wall_thickness = 2;
floor_thickness = 2;
back_thickness = 3;
corner_radius = 6;
front_cutout_depth = 0;

wall = max(wall_thickness, 1.2);
floor = max(floor_thickness, 1.2);
back = max(back_thickness, 2.4);
inside = [max(inner_width, 15), max(inner_depth, 10), max(inner_height, 15)];
outside = [inside[0] + 2 * wall, inside[1] + wall + back, inside[2] + floor];
rounding = max(0.01, min(corner_radius, inside[0] / 2 - 0.5, inside[1] - 0.5));
cutout = min(max(front_cutout_depth, 0), inside[2] - 8);
hooks_below_top = 10 + 2;

module footprint(width, depth, front_rounding) {
  hull() {
    translate([-width / 2, -1]) square([width, 1]);
    for (side = [-1, 1])
      translate([side * (width / 2 - front_rounding), -depth + front_rounding])
        circle(r = front_rounding, $fn = 48);
  }
}

module bin_as_it_hangs() {
  difference() {
    translate([0, 0, -outside[2]]) linear_extrude(outside[2]) footprint(outside[0], outside[1], rounding + wall);
    translate([0, -back, -inside[2]]) linear_extrude(inside[2] + 1) footprint(inside[0], inside[1], rounding);
    if (cutout > 0)
      translate([0, -outside[1] - 1, -cutout])
        rotate([-90, 0, 0])
          linear_extrude(wall + 2)
            hull() {
              translate([-inside[0] / 4, -cutout - 1]) square([inside[0] / 2, 1]);
              for (side = [-1, 1]) translate([side * (inside[0] / 4 - 4), -4]) circle(r = 4, $fn = 32);
            }
  }
  translate([0, 0, -hooks_below_top])
    skadis_mount(skadis_columns_that_fit(outside[0] - 8), outside[2] - hooks_below_top >= skadis_spacing() + 10);
}

translate([0, 0, outside[2]]) bin_as_it_hangs();
