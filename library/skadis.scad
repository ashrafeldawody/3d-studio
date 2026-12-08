skadis_slot_width = 5;
skadis_slot_height = 15;
skadis_slot_spacing = 40;
skadis_row_shift = 20;
skadis_panel_thickness = 5;
skadis_hook_width = 4.4;
skadis_hook_height = 5;
skadis_hook_reach = 5.6;
skadis_hook_drop = 5;
skadis_hook_insert_clearance = 1;
skadis_hook_tab_thickness = 3.2;
skadis_hook_lead_in = 1;
skadis_joint_overlap = 0.01;
skadis_slot_facets = 24;

function skadis_slot_size() = [skadis_slot_width, skadis_slot_height];
function skadis_spacing() = skadis_slot_spacing;
function skadis_grid() = skadis_row_shift;
function skadis_board_thickness() = skadis_panel_thickness;
function skadis_hook_size() = [skadis_hook_width, skadis_hook_reach + skadis_hook_tab_thickness, skadis_hook_height + skadis_hook_drop];
function skadis_lowest_point_below_slot_center() = skadis_slot_height / 2 + skadis_hook_drop;
function skadis_slot_opening(width) = skadis_slot_height - skadis_slot_width + 2 * sqrt(max(0, pow(skadis_slot_width / 2, 2) - pow(width / 2, 2)));
function skadis_hook_tab_height() = skadis_hook_height + skadis_hook_drop;
function skadis_hook_fits_slot() = skadis_hook_tab_height() + skadis_hook_insert_clearance <= skadis_slot_opening(skadis_hook_width);

function skadis_board_size(name) =
  name == "36x56" ? [360, 560]
  : name == "56x56" ? [560, 560]
  : name == "76x56" ? [760, 560]
  : name == "56x37" ? [560, 370]
  : undef;

function skadis_columns_that_fit(width) = max(1, floor((width - skadis_hook_width) / skadis_slot_spacing) + 1);

function skadis_column_positions(columns) = [for (index = [0 : max(1, columns) - 1]) (index - (max(1, columns) - 1) / 2) * skadis_slot_spacing];

function skadis_grid_lines_that_fit(length, slot_length, edge) = max(1, floor((length - 2 * edge - slot_length) / skadis_row_shift) + 1);

module skadis_hook() {
  assert(skadis_hook_fits_slot(), "The SKADIS hook is too tall to pass through the slot");
  left = -skadis_hook_width / 2;
  slot_bottom = -skadis_slot_height / 2;
  tab_bottom = slot_bottom - skadis_hook_drop;
  translate([left, -skadis_joint_overlap, slot_bottom])
    cube([skadis_hook_width, skadis_hook_reach + skadis_joint_overlap, skadis_hook_height]);
  hull() {
    translate([left, skadis_hook_reach, tab_bottom + skadis_hook_lead_in])
      cube([skadis_hook_width, skadis_hook_tab_thickness, skadis_hook_drop + skadis_hook_height - skadis_hook_lead_in]);
    translate([left, skadis_hook_reach, tab_bottom])
      cube([skadis_hook_width, skadis_hook_tab_thickness - skadis_hook_lead_in, skadis_hook_lead_in]);
  }
}

module skadis_peg() {
  translate([-skadis_hook_width / 2, -skadis_joint_overlap, -skadis_slot_height / 2])
    cube([skadis_hook_width, skadis_panel_thickness - 0.5 + skadis_joint_overlap, skadis_hook_height]);
}

module skadis_mount(columns = 2, lower_pegs = false) {
  for (x = skadis_column_positions(columns))
    translate([x, 0, 0]) {
      skadis_hook();
      if (lower_pegs) translate([0, 0, -skadis_slot_spacing]) skadis_peg();
    }
}

module skadis_back_plate(width, height, thickness = 3, hooks_below_top = 12, corner_radius = 2, lower_pegs = false) {
  rounding = max(0.01, min(corner_radius, width / 2 - 0.01, height / 2 - 0.01));
  room_for_lower_pegs = height - hooks_below_top >= skadis_slot_spacing + skadis_slot_height / 2 + 2;
  translate([0, 0, -height / 2])
    rotate([90, 0, 0])
      linear_extrude(thickness)
        offset(r = rounding, $fn = 32)
          offset(delta = -rounding)
            square([width, height], center = true);
  translate([0, 0, -hooks_below_top])
    skadis_mount(skadis_columns_that_fit(width - 2 * rounding), lower_pegs && room_for_lower_pegs);
}

module skadis_slot(depth = skadis_panel_thickness, rounded = true) {
  straight = skadis_slot_height - skadis_slot_width;
  translate([0, -skadis_joint_overlap, 0])
    rotate([-90, 0, 0])
      linear_extrude(depth + 2 * skadis_joint_overlap)
        if (rounded)
          hull()
            for (end = [-1, 1])
              translate([0, end * straight / 2]) circle(d = skadis_slot_width, $fn = skadis_slot_facets);
        else
          square([skadis_slot_width, skadis_slot_height], center = true);
}

module skadis_slots(grid_columns, grid_rows, depth = skadis_panel_thickness, rounded = true) {
  for (column = [0 : max(1, grid_columns) - 1])
    for (row = [0 : max(1, grid_rows) - 1])
      if ((column + row) % 2 == 0)
        translate([(column - (max(1, grid_columns) - 1) / 2) * skadis_row_shift, 0, (row - (max(1, grid_rows) - 1) / 2) * skadis_row_shift])
          skadis_slot(depth, rounded);
}

module skadis_board(width = 200, height = 200, thickness = skadis_panel_thickness, edge = 12, corner_radius = 8) {
  rounding = max(0.01, min(corner_radius, width / 2 - 0.01, height / 2 - 0.01));
  difference() {
    translate([0, thickness, 0])
      rotate([90, 0, 0])
        linear_extrude(thickness)
          offset(r = rounding, $fn = 48)
            offset(delta = -rounding)
              square([width, height], center = true);
    skadis_slots(
      skadis_grid_lines_that_fit(width, skadis_slot_width, edge),
      skadis_grid_lines_that_fit(height, skadis_slot_height, edge),
      thickness
    );
  }
}
