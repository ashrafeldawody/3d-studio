name_text = "Alex";
tag_length = 70;
tag_height = 26;
tag_thickness = 2.4;
corner_radius = 6;
text_size = 13;
letter_height = 0.8;
ring_hole_diameter = 5;
with_border = true;
border_width = 1.2;

length = max(tag_length, 20);
height = max(tag_height, 10);
thickness = max(tag_thickness, 1);
radius = min(max(corner_radius, 0.5), height / 2 - 0.1);
raised = max(letter_height, 0.2);
border = with_border ? min(max(border_width, 0.6), height / 4) : 0;
edge_margin = border + 2;
hole_diameter = min(max(ring_hole_diameter, 0), height - 2 * edge_margin, length / 3);
hole_x = -length / 2 + edge_margin + hole_diameter / 2;
text_left = hole_diameter > 0.5 ? hole_x + hole_diameter / 2 + 2 : -length / 2 + edge_margin;
text_right = length / 2 - edge_margin;
letter_size = max(text_size, 2);

module tag_outline() {
  offset(r = radius, $fn = 64)
    square([length - 2 * radius, height - 2 * radius], center = true);
}

module ring_hole() {
  if (hole_diameter > 0.5) translate([hole_x, 0]) circle(d = hole_diameter, $fn = 48);
}

module letters() {
  intersection() {
    translate([(text_left + text_right) / 2, 0])
      text(name_text, size = letter_size, font = "Liberation Sans:style=Bold", halign = "center", valign = "center", $fn = 32);
    offset(delta = -border - 0.4) tag_outline();
  }
}

module raised_border() {
  difference() {
    tag_outline();
    offset(delta = -border) tag_outline();
  }
}

linear_extrude(thickness)
  difference() {
    tag_outline();
    ring_hole();
  }

color("white")
  translate([0, 0, thickness])
    linear_extrude(raised) {
      letters();
      if (with_border) raised_border();
    }
