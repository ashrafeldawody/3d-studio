desk_thickness = 25;
clamp_depth = 50;
hanger_drop = 45;
arm_length = 60;
tip_height = 14;
hook_width = 30;
frame_thickness = 6;
grip_squeeze = 1;

frame = max(frame_thickness, 3);
desk = max(desk_thickness, 5);
jaw_reach = max(clamp_depth, 15);
drop = max(hanger_drop, 10);
arm_reach = max(arm_length, 20);
tip = max(tip_height, 0);
width = max(hook_width, 8);
squeeze = min(max(grip_squeeze, 0), desk / 4);
inner_fillet = min(4, drop / 2 - 0.5);

spine_x = -frame / 2;
top_jaw_y = desk + frame / 2;
bottom_jaw_y = -frame / 2;
arm_y = -frame - drop - frame / 2;

module bar(from, to) {
  hull() {
    translate(from) circle(d = frame, $fn = 48);
    translate(to) circle(d = frame, $fn = 48);
  }
}

module clamp_profile() {
  bar([spine_x, top_jaw_y], [jaw_reach - frame / 2, top_jaw_y]);
  bar([spine_x, top_jaw_y], [spine_x, bottom_jaw_y]);
}

module hanger_profile() {
  offset(r = -inner_fillet, $fn = 48)
    offset(r = inner_fillet, $fn = 48) {
      bar([spine_x, bottom_jaw_y], [jaw_reach - frame / 2, bottom_jaw_y + squeeze]);
      bar([spine_x, bottom_jaw_y], [spine_x, arm_y]);
      bar([spine_x, arm_y], [arm_reach - frame / 2, arm_y]);
      bar([arm_reach - frame / 2, arm_y], [arm_reach - frame / 2, arm_y + tip]);
    }
}

linear_extrude(width) clamp_profile();
linear_extrude(width) hanger_profile();
