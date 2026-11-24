metal_part_gap = 0.2;
opening_overshoot = 0.01;
round_hole_facets = 48;
bearing_seat_facets = 96;

screw_sizes = ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8"];
screw_heads = ["none", "socket", "countersunk", "button"];
screw_fits = ["clearance", "thread"];
bearing_codes = ["608", "623", "624", "625", "626", "688", "6000", "6001", "6200"];

screw_name_column = 0;
screw_clearance_column = 1;
screw_thread_column = 2;
socket_head_diameter_column = 3;
socket_head_height_column = 4;
countersunk_head_diameter_column = 5;
countersunk_head_height_column = 6;
button_head_diameter_column = 7;
button_head_height_column = 8;
nut_flats_column = 9;
nut_thickness_column = 10;
insert_hole_column = 11;
insert_length_column = 12;

screw_table = [
  ["M2", 2.4, 1.7, 3.8, 2, 4.48, 1.24, 3.8, 1.3, 4, 1.6, 3.2, 3],
  ["M2.5", 2.9, 2.1, 4.5, 2.5, 5.6, 1.55, 4.7, 1.5, 5, 2, 4, 4],
  ["M3", 3.4, 2.6, 5.5, 3, 6.72, 1.86, 5.7, 1.65, 5.5, 2.4, 4, 5.7],
  ["M4", 4.5, 3.5, 7, 4, 8.96, 2.48, 7.6, 2.2, 7, 3.2, 5.6, 8.1],
  ["M5", 5.5, 4.4, 8.5, 5, 11.2, 3.1, 9.5, 2.75, 8, 4.7, 6.4, 9.5],
  ["M6", 6.6, 5.2, 10, 6, 13.44, 3.72, 10.5, 3.3, 10, 5.2, 8, 12.7],
  ["M8", 9, 7, 13, 8, 17.92, 4.96, 14, 4.4, 13, 6.8, 9.7, 12.7]
];

bearing_code_column = 0;
bearing_bore_column = 1;
bearing_outer_diameter_column = 2;
bearing_width_column = 3;

bearing_table = [
  ["608", 8, 22, 7],
  ["623", 3, 10, 4],
  ["624", 4, 13, 5],
  ["625", 5, 16, 5],
  ["626", 6, 19, 6],
  ["688", 8, 16, 5],
  ["6000", 10, 26, 8],
  ["6001", 12, 28, 8],
  ["6200", 10, 30, 9]
];

function text_without_first_letter(text) = len(text) < 2 ? "" : chr([for (index = [1 : 1 : len(text) - 1]) ord(text[index])]);

function screw_size_name(size) =
  is_num(size) ? str("M", size)
  : is_string(size) && len(size) > 0 && size[0] == "m" ? str("M", text_without_first_letter(size))
  : size;

function rows_named(table, name) = [for (row = table) if (row[0] == name) row];

function screw_row(size) =
  let(rows = rows_named(screw_table, screw_size_name(size)))
  assert(len(rows) > 0, str("hardware.scad: unknown screw size ", size, ". Use one of ", screw_sizes))
  rows[0];

function bearing_row(code) =
  let(rows = rows_named(bearing_table, str(code)))
  assert(len(rows) > 0, str("hardware.scad: unknown bearing ", code, ". Use one of ", bearing_codes))
  rows[0];

function checked_screw_head(head) =
  assert(len([for (known = screw_heads) if (known == head) known]) > 0, str("hardware.scad: unknown screw head ", head, ". Use one of ", screw_heads))
  head;

function checked_screw_fit(fit) =
  assert(len([for (known = screw_fits) if (known == fit) known]) > 0, str("hardware.scad: unknown screw fit ", fit, ". Use one of ", screw_fits))
  fit;

function screw_clearance_diameter(size) = screw_row(size)[screw_clearance_column];

function screw_thread_diameter(size) = screw_row(size)[screw_thread_column];

function screw_head_diameter(size, head = "socket") =
  let(row = screw_row(size), known_head = checked_screw_head(head))
  known_head == "socket" ? row[socket_head_diameter_column]
  : known_head == "countersunk" ? row[countersunk_head_diameter_column]
  : known_head == "button" ? row[button_head_diameter_column]
  : 0;

function screw_head_height(size, head = "socket") =
  let(row = screw_row(size), known_head = checked_screw_head(head))
  known_head == "socket" ? row[socket_head_height_column]
  : known_head == "countersunk" ? row[countersunk_head_height_column]
  : known_head == "button" ? row[button_head_height_column]
  : 0;

function nut_width_across_flats(size) = screw_row(size)[nut_flats_column];

function nut_thickness(size) = screw_row(size)[nut_thickness_column];

function insert_hole_diameter(size) = screw_row(size)[insert_hole_column];

function insert_length(size) = screw_row(size)[insert_length_column];

function bearing_bore(code) = bearing_row(code)[bearing_bore_column];

function bearing_outer_diameter(code) = bearing_row(code)[bearing_outer_diameter_column];

function bearing_width(code) = bearing_row(code)[bearing_width_column];

module round_pocket_below_opening(diameter, depth, facets = round_hole_facets) {
  if (diameter > 0 && depth > 0)
    translate([0, 0, -depth])
      cylinder(d = diameter, h = depth + opening_overshoot, $fn = facets);
}

module cone_below_opening(top_diameter, bottom_diameter, top_z) {
  cone_height = (top_diameter - bottom_diameter) / 2;
  if (cone_height > 0)
    translate([0, 0, top_z - cone_height])
      cylinder(d1 = bottom_diameter, d2 = top_diameter, h = cone_height + opening_overshoot, $fn = round_hole_facets);
}

module screw_hole(size, length, head = "none", fit = "clearance", head_extra = 0) {
  known_head = checked_screw_head(head);
  known_fit = checked_screw_fit(fit);
  shaft_diameter = known_fit == "thread" ? screw_thread_diameter(size) : screw_clearance_diameter(size);
  recess_diameter = known_head == "none" ? 0 : screw_head_diameter(size, known_head) + 2 * metal_part_gap;
  recess_extra_depth = max(head_extra, 0);
  round_pocket_below_opening(shaft_diameter, length);
  if (known_head == "socket" || known_head == "button")
    round_pocket_below_opening(recess_diameter, screw_head_height(size, known_head) + recess_extra_depth);
  if (known_head == "countersunk") {
    round_pocket_below_opening(recess_diameter, recess_extra_depth);
    cone_below_opening(recess_diameter, shaft_diameter, -recess_extra_depth);
  }
}

module nut_trap(size, depth, side_slot = 0) {
  pocket_width_across_flats = nut_width_across_flats(size) + 2 * metal_part_gap;
  if (depth > 0)
    translate([0, 0, -depth]) {
      cylinder(d = pocket_width_across_flats / cos(30), h = depth + opening_overshoot, $fn = 6);
      if (side_slot > 0)
        translate([0, -pocket_width_across_flats / 2, 0])
          cube([side_slot, pocket_width_across_flats, depth + opening_overshoot]);
    }
}

module insert_hole(size, extra_depth = 1) {
  round_pocket_below_opening(insert_hole_diameter(size), insert_length(size) + max(extra_depth, 0));
}

module magnet_pocket(diameter, height, clearance = 0.15) {
  round_pocket_below_opening(diameter + 2 * clearance, height + clearance);
}

module magnet_pocket_square(length, width, height, clearance = 0.15) {
  pocket_depth = height + clearance;
  if (length > 0 && width > 0 && height > 0)
    translate([-length / 2 - clearance, -width / 2 - clearance, -pocket_depth])
      cube([length + 2 * clearance, width + 2 * clearance, pocket_depth + opening_overshoot]);
}

module bearing_seat(code, clearance = 0.1, shaft_relief_depth = 0) {
  seat_depth = bearing_width(code);
  relief_diameter = (bearing_bore(code) + bearing_outer_diameter(code)) / 2;
  round_pocket_below_opening(bearing_outer_diameter(code) + 2 * clearance, seat_depth, bearing_seat_facets);
  if (shaft_relief_depth > 0)
    round_pocket_below_opening(relief_diameter, seat_depth + shaft_relief_depth, bearing_seat_facets);
}
