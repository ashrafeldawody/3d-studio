tray_width = 150;
tray_depth = 100;
tray_height = 28;
column_count = 3;
row_count = 2;
wall_thickness = 1.6;
floor_thickness = 1.2;
corner_radius = 8;
divider_height = 22;

width = max(tray_width, 20);
depth = max(tray_depth, 20);
wall = min(max(wall_thickness, 1.2), min(width, depth) / 6);
base = max(floor_thickness, 0.8);
height = max(tray_height, base + 3);
columns = max(1, round(column_count));
rows = max(1, round(row_count));
outer_radius = min(max(corner_radius, 0.5), min(width, depth) / 2 - 0.1);
cavity_radius = max(outer_radius - wall, 0.4);
divider_top = min(max(divider_height, 0), height - base);
edge_chamfer = min(0.6, base / 2);
column_pitch = (width - wall) / columns;
row_pitch = (depth - wall) / rows;

module rounded_rectangle(size_x, size_y, radius) {
  safe_radius = max(min(radius, min(size_x, size_y) / 2 - 0.05), 0.05);
  offset(r = safe_radius, $fn = 64)
    square([size_x - 2 * safe_radius, size_y - 2 * safe_radius], center = true);
}

module tray_shell() {
  difference() {
    hull() {
      linear_extrude(0.01) rounded_rectangle(width - 2 * edge_chamfer, depth - 2 * edge_chamfer, outer_radius - edge_chamfer);
      translate([0, 0, edge_chamfer]) linear_extrude(height - edge_chamfer) rounded_rectangle(width, depth, outer_radius);
    }
    translate([0, 0, base]) linear_extrude(height) rounded_rectangle(width - 2 * wall, depth - 2 * wall, cavity_radius);
  }
}

module dividers() {
  intersection() {
    translate([0, 0, base - 0.01]) linear_extrude(divider_top + 0.01) rounded_rectangle(width - wall, depth - wall, cavity_radius);
    union() {
      if (columns > 1)
        for (index = [1 : columns - 1])
          translate([-width / 2 + index * column_pitch, -depth / 2, 0])
            cube([wall, depth, height]);
      if (rows > 1)
        for (index = [1 : rows - 1])
          translate([-width / 2, -depth / 2 + index * row_pitch, 0])
            cube([width, wall, height]);
    }
  }
}

tray_shell();
if (divider_top > 0.2) dividers();
