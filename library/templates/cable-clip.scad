cable_count = 4;
cable_diameter = 5;
cable_spacing = 5;
opening_gap = 3.5;
wall_thickness = 1.8;
base_thickness = 2.4;
clip_width = 12;

count = max(1, round(cable_count));
cable = max(cable_diameter, 2);
wall = max(wall_thickness, 1.2);
base = max(base_thickness, wall);
width = max(clip_width, 3);
spacing = max(cable_spacing, wall);
gap = min(max(opening_gap, 1), cable - 0.4);
inner_radius = cable / 2 + 0.1;
outer_radius = inner_radius + wall;
middle_radius = inner_radius + wall / 2;
pitch = 2 * inner_radius + spacing;
body_length = (count - 1) * pitch + 2 * outer_radius;
ring_center_y = base + inner_radius;
bar_height = base + inner_radius * 0.4;
opening_half_angle = asin(min(1, (gap + wall) / (2 * middle_radius)));
corner_rounding = min(0.8, base / 2 - 0.1);

function ring_center_x(index) = (index - (count - 1) / 2) * pitch;

module at_each_ring() {
  for (index = [0 : count - 1])
    translate([ring_center_x(index), ring_center_y])
      children();
}

module base_bar_profile() {
  offset(r = corner_rounding, $fn = 24)
    offset(delta = -corner_rounding)
      translate([-body_length / 2, 0])
        square([body_length, bar_height]);
}

module opening_wedge() {
  reach = 3 * outer_radius;
  polygon([
    [0, 0],
    [reach * sin(opening_half_angle), reach * cos(opening_half_angle)],
    [-reach * sin(opening_half_angle), reach * cos(opening_half_angle)]
  ]);
}

module rounded_opening_tips() {
  for (side = [-1, 1])
    translate([side * middle_radius * sin(opening_half_angle), middle_radius * cos(opening_half_angle)])
      circle(d = wall, $fn = 32);
}

module clip_profile() {
  difference() {
    union() {
      base_bar_profile();
      at_each_ring() circle(r = outer_radius, $fn = 72);
    }
    at_each_ring() circle(r = inner_radius, $fn = 72);
    at_each_ring() opening_wedge();
  }
}

linear_extrude(width) clip_profile();
linear_extrude(width) at_each_ring() rounded_opening_tips();
