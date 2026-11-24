part = "both";

pot_top_diameter = 80;
pot_bottom_diameter = 56;
pot_height = 68;
wall_thickness = 2;
drain_hole_count = 5;
drain_hole_diameter = 6;
with_rim = true;
saucer_height = 12;
saucer_gap = 6;

wall = max(wall_thickness, 1.2);
base = max(wall, 1.6);
height = max(pot_height, 15);
bottom_radius = max(pot_bottom_diameter / 2, 12);
top_radius = min(max(pot_top_diameter / 2, bottom_radius - height * 0.7, 12), bottom_radius + height * 0.7);
rim_bulge = with_rim ? 1.6 : 0;
rim_height = min(6, height / 4);
drain_holes = max(0, round(drain_hole_count));
drain_diameter = min(max(drain_hole_diameter, 0), (bottom_radius - wall) * 0.4);
drain_ring_radius = (bottom_radius - wall) * 0.58;

saucer_wall = max(wall, 1.6);
saucer_rise = max(saucer_height, 4);
saucer_flare = saucer_rise * 0.3;
saucer_inner_radius = bottom_radius + max(saucer_gap, 1.5);
saucer_outer_radius = saucer_inner_radius + saucer_wall;
saucer_offset = top_radius + rim_bulge + 8 + saucer_outer_radius + saucer_flare;

function pot_radius_at(z) = bottom_radius + (top_radius - bottom_radius) * z / height;

module pot_wall_profile() {
  polygon([
    [0, 0],
    [bottom_radius, 0],
    [top_radius, height],
    [top_radius - wall, height],
    [pot_radius_at(base) - wall, base],
    [0, base]
  ]);
}

module pot_rim_profile() {
  rim_bottom = height - rim_height - rim_bulge;
  polygon([
    [pot_radius_at(rim_bottom) - 0.01, rim_bottom],
    [top_radius + rim_bulge, height - rim_height],
    [top_radius + rim_bulge, height],
    [top_radius - 0.01, height]
  ]);
}

module drain_hole_cuts() {
  if (drain_holes > 0 && drain_diameter > 0.5) {
    translate([0, 0, -1]) cylinder(d = drain_diameter, h = base + 2, $fn = 32);
    if (drain_holes > 1)
      for (index = [0 : drain_holes - 2])
        rotate([0, 0, index * 360 / (drain_holes - 1)])
          translate([drain_ring_radius, 0, -1])
            cylinder(d = drain_diameter, h = base + 2, $fn = 32);
  }
}

module pot() {
  difference() {
    rotate_extrude($fn = 128) {
      pot_wall_profile();
      if (with_rim) pot_rim_profile();
    }
    drain_hole_cuts();
  }
}

module saucer_dish_profile() {
  polygon([
    [0, 0],
    [saucer_outer_radius, 0],
    [saucer_outer_radius + saucer_flare, saucer_rise],
    [saucer_inner_radius + saucer_flare, saucer_rise],
    [saucer_inner_radius, base],
    [0, base]
  ]);
}

module saucer_ribs() {
  rib_count = 4;
  rib_height = 2;
  rib_width = 2.4;
  rib_start = bottom_radius * 0.25;
  rib_end = bottom_radius * 0.9;
  for (index = [0 : rib_count - 1])
    rotate([0, 0, 45 + index * 360 / rib_count])
      translate([rib_start, -rib_width / 2, base - 0.01])
        cube([rib_end - rib_start, rib_width, rib_height + 0.01]);
}

module saucer() {
  rotate_extrude($fn = 128) saucer_dish_profile();
  saucer_ribs();
}

if (part == "pot" || part == "both") pot();
if (part == "saucer") saucer();
if (part == "both") translate([saucer_offset, 0, 0]) saucer();
