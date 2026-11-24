knob_diameter = 30;
knob_height = 16;
shaft_diameter = 6;
shaft_flat_thickness = 4.5;
shaft_depth = 12;
shaft_clearance = 0.15;
grip_count = 12;
grip_depth = 1.4;
top_chamfer = 2;
with_pointer = true;

shaft = max(shaft_diameter, 2);
fit_gap = min(max(shaft_clearance, 0), 1);
flutes = max(0, round(grip_count));
flute_depth = min(max(grip_depth, 0), 4);
radius = max(knob_diameter / 2, shaft / 2 + fit_gap + flute_depth + 2.4);
height = max(knob_height, 6);
chamfer = min(max(top_chamfer, 0), height / 2, radius / 3);
hole_depth = min(max(shaft_depth, 3), height - 1.6);
flat_thickness = min(max(shaft_flat_thickness, shaft / 2), shaft);
flute_pitch = flutes > 0 ? 2 * PI * radius / flutes : 0;
flute_chord = 0.6 * flute_pitch;
flute_radius = flute_depth > 0 ? (flute_chord * flute_chord / 4 + flute_depth * flute_depth) / (2 * flute_depth) : 0;

module knob_body() {
  bed_chamfer = 0.6;
  rotate_extrude($fn = 120)
    polygon([
      [0, 0],
      [radius - bed_chamfer, 0],
      [radius, bed_chamfer],
      [radius, height - chamfer],
      [radius - chamfer, height],
      [0, height]
    ]);
}

module grip_flutes() {
  if (flutes > 0 && flute_depth > 0)
    for (index = [0 : flutes - 1])
      rotate([0, 0, (index + 0.5) * 360 / flutes])
        translate([radius + flute_radius - flute_depth, 0, -1])
          cylinder(r = flute_radius, h = height + 2, $fn = 48);
}

module d_shaft_hole() {
  translate([0, 0, -0.01])
    linear_extrude(hole_depth + 0.01)
      intersection() {
        circle(d = shaft + 2 * fit_gap, $fn = 64);
        translate([-shaft, -shaft])
          square([shaft / 2 + flat_thickness + fit_gap, 2 * shaft]);
      }
}

module pointer_groove() {
  pointer_width = 1.6;
  pointer_depth = 0.8;
  translate([radius * 0.4, -pointer_width / 2, height - pointer_depth])
    cube([radius, pointer_width, pointer_depth + 1]);
}

difference() {
  knob_body();
  grip_flutes();
  d_shaft_hole();
  if (with_pointer) pointer_groove();
}
