shape_overshoot = 0.01;
shape_facets = 64;
shape_text_font = "Liberation Sans:style=Bold";

function shape_limit_radius(radius, width, depth) = max(min(radius, min(width, depth) / 2 - 0.05), 0);

module rounded_square(size, radius = 2) {
  safe = shape_limit_radius(radius, size[0], size[1]);
  if (safe <= 0) square([size[0], size[1]], center = true);
  else offset(r = safe, $fn = shape_facets) square([size[0] - 2 * safe, size[1] - 2 * safe], center = true);
}

module rounded_box(size, radius = 2) {
  linear_extrude(size[2]) rounded_square(size, radius);
}

module chamfered_box(size, chamfer = 1) {
  edge = max(min(chamfer, min(size[0], size[1], size[2]) / 2 - 0.05), 0);
  hull() {
    translate([0, 0, edge]) linear_extrude(size[2] - 2 * edge) square([size[0], size[1]], center = true);
    linear_extrude(size[2]) square([size[0] - 2 * edge, size[1] - 2 * edge], center = true);
  }
}

module tube(outer_diameter, inner_diameter, height) {
  difference() {
    cylinder(d = outer_diameter, h = height, $fn = shape_facets);
    translate([0, 0, -shape_overshoot]) cylinder(d = inner_diameter, h = height + 2 * shape_overshoot, $fn = shape_facets);
  }
}

module prism(sides, diameter, height) {
  cylinder(d = diameter, h = height, $fn = max(3, round(sides)));
}

module container(size, wall = 2, floor = 1.6, radius = 3) {
  difference() {
    rounded_box(size, radius);
    translate([0, 0, floor]) rounded_box([size[0] - 2 * wall, size[1] - 2 * wall, size[2]], max(radius - wall, 0.5));
  }
}

module container_lid(size, wall = 2, top = 1.6, lip = 4, radius = 3, clearance = 0.2) {
  inner = [size[0] - 2 * wall - 2 * clearance, size[1] - 2 * wall - 2 * clearance];
  inner_radius = max(radius - wall - clearance, 0.5);
  rounded_box([size[0], size[1], top], radius);
  translate([0, 0, top - shape_overshoot])
    difference() {
      rounded_box([inner[0], inner[1], lip], inner_radius);
      translate([0, 0, -shape_overshoot]) rounded_box([inner[0] - 2 * wall, inner[1] - 2 * wall, lip + 2 * shape_overshoot], max(inner_radius - wall, 0.5));
    }
}

module tray(size, columns = 2, rows = 1, wall = 1.6, floor = 1.2, radius = 3) {
  column_count = max(1, round(columns));
  row_count = max(1, round(rows));
  container(size, wall, floor, radius);
  inner = [size[0] - 2 * wall, size[1] - 2 * wall];
  if (column_count > 1)
    for (index = [1 : column_count - 1])
      translate([-inner[0] / 2 + index * inner[0] / column_count, 0, 0]) linear_extrude(size[2]) square([wall, inner[1]], center = true);
  if (row_count > 1)
    for (index = [1 : row_count - 1])
      translate([0, -inner[1] / 2 + index * inner[1] / row_count, 0]) linear_extrude(size[2]) square([inner[0], wall], center = true);
}

module standoff(height, outer_diameter = 7, hole_diameter = 2.6) {
  tube(outer_diameter, hole_diameter, height);
}

module wedge(width, depth, height) {
  translate([-width / 2, -depth / 2, 0])
    rotate([90, 0, 90])
      linear_extrude(width) polygon([[0, 0], [depth, 0], [0, height]]);
}

module raised_text(text, size = 10, height = 1, font = shape_text_font) {
  linear_extrude(height) text(text, size = size, font = font, halign = "center", valign = "center");
}

module keyring_tab(hole_diameter = 5, thickness = 3, wall = 3) {
  outer = hole_diameter + 2 * wall;
  difference() {
    hull() {
      translate([0, outer / 4, 0]) cylinder(d = outer, h = thickness, $fn = shape_facets);
      translate([0, -outer / 4, 0]) cylinder(d = outer, h = thickness, $fn = shape_facets);
    }
    translate([0, outer / 4, -shape_overshoot]) cylinder(d = hole_diameter, h = thickness + 2 * shape_overshoot, $fn = shape_facets);
  }
}

module cone(bottom_diameter, top_diameter, height) {
  cylinder(d1 = bottom_diameter, d2 = top_diameter, h = height, $fn = shape_facets);
}

module dome(diameter) {
  intersection() {
    sphere(d = diameter, $fn = shape_facets);
    translate([0, 0, diameter / 4]) cube([diameter + 1, diameter + 1, diameter / 2], center = true);
  }
}

module ball(diameter) {
  translate([0, 0, diameter / 2]) sphere(d = diameter, $fn = shape_facets);
}

module hook(width, reach = 25, height = 40, thickness = 4, lip = 10) {
  translate([-width / 2, 0, 0])
    rotate([90, 0, 90])
      linear_extrude(width)
        translate([-(reach + thickness) / 2, 0])
          union() {
            translate([reach, 0]) square([thickness, height]);
            square([reach + thickness, thickness]);
            square([thickness, min(lip, height)]);
          }
}

module hole(diameter, depth) {
  translate([0, 0, -depth]) cylinder(d = diameter, h = depth + shape_overshoot, $fn = shape_facets);
}

module slot_hole(length, width, depth) {
  translate([0, 0, -depth])
    linear_extrude(depth + shape_overshoot)
      hull() {
        for (side = [-1, 1]) translate([side * max(length - width, 0) / 2, 0]) circle(d = width, $fn = shape_facets);
      }
}

module box_cut(size, radius = 0) {
  translate([0, 0, -size[2]]) linear_extrude(size[2] + shape_overshoot) rounded_square(size, radius);
}

module hole_grid(columns, rows, spacing, diameter, depth) {
  place_grid(columns, rows, spacing) hole(diameter, depth);
}

module text_cut(text, size = 10, depth = 1, font = shape_text_font) {
  translate([0, 0, -depth]) linear_extrude(depth + shape_overshoot) text(text, size = size, font = font, halign = "center", valign = "center");
}

module place_grid(columns, rows, spacing) {
  step = is_list(spacing) ? spacing : [spacing, spacing];
  column_count = max(1, round(columns));
  row_count = max(1, round(rows));
  for (column = [0 : column_count - 1], row = [0 : row_count - 1])
    translate([(column - (column_count - 1) / 2) * step[0], (row - (row_count - 1) / 2) * step[1], 0]) children();
}

module place_circle(count, radius, start_angle = 0) {
  total = max(1, round(count));
  for (index = [0 : total - 1])
    rotate([0, 0, start_angle + index * 360 / total]) translate([radius, 0, 0]) children();
}

module mirror_copy(axis = [1, 0, 0]) {
  children();
  mirror(axis) children();
}
