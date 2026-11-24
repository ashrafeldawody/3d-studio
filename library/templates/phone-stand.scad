stand_width = 70;
phone_thickness = 12;
tilt_angle = 65;
back_height = 90;
ledge_height = 18;
lip_height = 10;
frame_thickness = 4;
with_cable_slot = true;
cable_slot_width = 16;

frame = max(frame_thickness, 2.4);
width = max(stand_width, 6 * frame);
lean = min(max(tilt_angle, 45), 85);
back_length = max(back_height, 30);
ledge = max(ledge_height, frame);
lip = max(lip_height, 3);
slot_depth = (max(phone_thickness, 4) + 1) / sin(lean);

along_back = [cos(lean), sin(lean)];
behind_back = [sin(lean), -cos(lean)];
rest_point = [frame + slot_depth, ledge];
back_bottom = rest_point - (ledge / sin(lean) + frame) * along_back;
back_top = rest_point + back_length * along_back;
apex = back_top + (frame / 2) * behind_back;
base_depth = max(apex[0] + frame, rest_point[0] + 0.45 * back_length);
post_height = ledge + lip;
cable_slot = min(max(cable_slot_width, 6), width - 4 * frame);
shelf_back_y = rest_point[0] - frame / tan(lean);
rib_offset = width / 2 - frame / 2 - width * 0.12;

function behind_back_at(distance_along_back) = rest_point + distance_along_back * along_back + (frame - 0.5) * behind_back;

module back_rest_profile() {
  polygon([back_bottom, back_top, back_top + frame * behind_back, back_bottom + frame * behind_back]);
  translate(apex) circle(d = frame, $fn = 48);
}

module front_post_profile() {
  square([frame, post_height - frame / 2]);
  translate([frame / 2, post_height - frame / 2]) circle(d = frame, $fn = 48);
}

module stand_profile() {
  intersection() {
    union() {
      square([base_depth, frame]);
      front_post_profile();
      translate([0, ledge - frame]) square([rest_point[0], frame]);
      back_rest_profile();
    }
    square([base_depth, apex[1] + frame]);
  }
}

module rib_profile() {
  intersection() {
    polygon([
      behind_back_at(-ledge / sin(lean)),
      behind_back_at(0.85 * back_length),
      [base_depth, frame + 1.5],
      [base_depth, 0]
    ]);
    square([base_depth, apex[1] + frame]);
  }
}

module upright(thickness) {
  rotate([90, 0, 90])
    linear_extrude(thickness, center = true)
      children();
}

module cable_slot_cut() {
  translate([-cable_slot / 2, -1, frame])
    cube([cable_slot, frame + 1.01, post_height]);
  translate([-cable_slot / 2, 0, ledge - frame - 0.01])
    cube([cable_slot, shelf_back_y, lip + frame + 1]);
}

difference() {
  union() {
    upright(width) stand_profile();
    for (side = [-1, 1])
      translate([side * rib_offset, 0, 0])
        upright(frame) rib_profile();
  }
  if (with_cable_slot) cable_slot_cut();
}
