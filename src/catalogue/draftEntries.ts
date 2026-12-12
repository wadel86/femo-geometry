// The catalogue's first pass, drawn wide: one DRAFT ENTRY per component and per joint the Code's
// Part 4 articles call for. A draft entry is geometry that builds, its parameters and its ports
// declared, and a status of `captured` — not a mesh plan, not an SCL set, not a scope. The ports
// are what make it an entry rather than a picture: without them the layout engine cannot attempt
// an assembly, and finding out what will not assemble is the point of going wide.
//
// Status is the brief's scale, `not started` → `captured` → `scripted` → `validated`. This file
// only ever says `captured` or `not started`; `scripted` and `validated` are earned on the mesh
// side, by a recipe and a test run in CI, and an entry that already has one names it in `meshing`
// so nothing here demos as more than its status says.
//
// `test/draftEntries.test.ts` holds every entry to what it declares: it builds the specimen, finds
// each declared port on the part and each declared joint between the parts, and checks the
// declared parameters against what the drawing actually read.
import { Kind, Sym, type AssemblyDefinition, type ComponentDefinition, type Placement } from '../definition.ts';
import { Detail } from '../details/constructionDetails.ts';
import type { JointKind } from '../ports/ports.ts';

export type EntryStatus = 'not started' | 'captured' | 'scripted' | 'validated';

/** A joint between two parts of a specimen, by component id and the port key on each. */
export interface DeclaredJoint {
  readonly kind: JointKind;
  readonly between: readonly [string, string];
  readonly ports: readonly [string, string];
}

export interface DraftEntry {
  readonly id: string;
  /** The article the entry answers: Part 4's, unless it names another code ("CODAP C9.6"). */
  readonly article: string;
  readonly title: string;
  readonly entry: 'component' | 'joint';
  readonly status: EntryStatus;
  /** Catalogue kinds (`ComponentType` wire values) the entry draws. */
  readonly kinds: readonly string[];
  /** The smallest assembly that exercises it. Absent when not started. */
  readonly specimen?: AssemblyDefinition;
  /** The component of the specimen the entry is about. */
  readonly focus?: string;
  /** Symbols the drawing of `focus` reads — stated in the specimen or looked for. */
  readonly parameters?: readonly string[];
  /** Port keys `focus` offers, in derivePorts' terms. */
  readonly ports?: readonly string[];
  readonly joint?: DeclaredJoint;
  /** The mesh-side catalogue entry that already exists for it, whose status outranks this one. */
  readonly meshing?: string;
  /**
   * The construction details (`Detail` keys) the entry resolves into its drawing. Stated from
   * wave 1b on; the first 47 entries were captured before the field existed and do not carry it.
   */
  readonly constructionDetails?: readonly string[];
  /** What it is drawn as, what it is not, or why it has not started. */
  readonly note?: string;
}

// ---------------------------------------------------------------- specimen vocabulary

const run = (id: string, kind: string, position: number, dimensions: Record<string, number>): ComponentDefinition => ({
  id, name: id, kind, position, hostId: null, dimensions,
});
const on = (id: string, kind: string, host: string, dimensions: Record<string, number>): ComponentDefinition => ({
  id, name: id, kind, position: 100, hostId: host, dimensions,
});
const side = (axialOffset: number, azimuth = 0): Placement => ({ anchor: 'shell_side', axialOffset, azimuth });
const crown = (axialOffset = 0, azimuth = 0): Placement => ({ anchor: 'head_crown', axialOffset, azimuth });
const vessel = (
  components: ComponentDefinition[],
  placements: Record<string, Placement> = {},
  extra: Partial<AssemblyDefinition> = {}
): AssemblyDefinition => ({ components, placements, reversed: [], ...extra });

const COURSE = { inside_diameter: 1500, thickness: 16, course_length: 2000 };
const course = (id = 'S', position = 1, dimensions: Record<string, number> = COURSE) =>
  run(id, Kind.CYLINDRICAL_SHELL, position, dimensions);
const ELLIPSOIDAL = { inside_diameter: 1500, head_height: 375, thickness: 16, straight_flange_length: 50 };
const NECK = { nozzle_inside_diameter: 200, nozzle_thickness: 12, nozzle_outward_projection: 250 };

// RCC-M Volume J: a 10 m vertical tank, generic — an 8 mm bottom projecting 80 mm with a 600 mm
// annular ring, three 2 m courses of 10, 8 and 6 mm, and the roof given.
const TANK_BOTTOM = { inside_diameter: 10000, thickness: 8, bottom_projection: 80, annular_plate_width: 600 };
const tank = (roof: ComponentDefinition) =>
  vessel([
    run('B', Kind.TANK_FLAT_BOTTOM, 0, TANK_BOTTOM),
    ...[10, 8, 6].map((t, i) => run(`S${i + 1}`, Kind.CYLINDRICAL_SHELL, i + 1, { inside_diameter: 10000, thickness: t, course_length: 2000 })),
    roof,
  ]);
const TANK_CONE = { inside_diameter: 10000, thickness: 6, roof_slope_angle: 20, top_curb_area: 1500 };
const TANK_DOME = { inside_diameter: 10000, thickness: 6, crown_radius: 10000, top_curb_area: 1500 };
// J 3252.2's other bottoms: a 4 m process tank on a 15° cone, or on a dished cap of R = D, under
// two 2 m courses and a conical roof. Generic.
const shapedTank = (bottom: ComponentDefinition) =>
  vessel([
    bottom,
    ...[8, 6].map((t, i) => run(`S${i + 1}`, Kind.CYLINDRICAL_SHELL, i + 1, { inside_diameter: 4000, thickness: t, course_length: 2000 })),
    run('R', Kind.TANK_CONICAL_ROOF, 3, { inside_diameter: 4000, thickness: 6, roof_slope_angle: 20 }),
  ]);
const TANK_CONE_BOTTOM = { inside_diameter: 4000, thickness: 10, bottom_slope_angle: 15, bottom_ring_area: 1200 };
const TANK_DISH_BOTTOM = { inside_diameter: 4000, thickness: 10, crown_radius: 4000 };

/** A course and a mounted part on it, at mid-length. */
const mountedOnCourse = (kind: string, dimensions: Record<string, number>, placement = side(1000)) =>
  vessel([course(), on('M', kind, 'S', dimensions)], { M: placement });

// §4.3.11 and §4.3.12: 2000 → 1200 at 30°, between the two cylinders it joins.
const TRANSITION = { inside_diameter: 2000, small_end_diameter: 1200, half_apex_angle: 30, thickness: 20 };
const transition = (cone: Record<string, number>, large = 20, small = 20) =>
  vessel([
    run('L', Kind.CYLINDRICAL_SHELL, 0, { inside_diameter: 2000, thickness: large, course_length: 1000 }),
    run('C', Kind.CONICAL_SHELL, 1, { ...TRANSITION, ...cone }),
    run('U', Kind.CYLINDRICAL_SHELL, 2, { inside_diameter: 1200, thickness: small, course_length: 1000 }),
  ]);
// §4.3.11's sharp corner matches its cylinders on ONE mean radius in the joint plane: on the
// inside diameter only when t_cyl = t_cone / cos α. The specimen is that case, stated as such.
const SHARP_WALL = 20 / Math.cos(Math.PI / 6);

// §4.18: a U-tube exchanger's stationary end — shell, tubesheet, channel — the plate told the
// walls on both faces, so it meets each on its own annulus (Figure 4.18.4 configuration a).
const PLATE = {
  thickness: 80, flange_outside_diameter: 1700, tube_pitch: 31.75, tube_outside_diameter: 25.4,
  tube_thickness: 2.1, tube_limit_radius: 600, tube_layout_angle: 30,
  shell_inside_diameter: 1500, shell_thickness: 16, channel_inside_diameter: 1500, channel_thickness: 16,
};
const exchanger = (kind: string, plate: Record<string, number> = {}) =>
  vessel([
    course('S', 0),
    run('T', kind, 1, { ...PLATE, ...plate }),
    course('CH', 2, { inside_diameter: 1500, thickness: 16, course_length: 800 }),
  ]);

// Wave 1b's bundle: §4.18's pattern on its own part, in the shell, ending at the tubesheet.
const BUNDLE = {
  tube_pitch: 31.75, tube_outside_diameter: 25.4, tube_thickness: 2.1, tube_limit_radius: 600, tube_layout_angle: 30,
  tube_length_outer: 2000,
};
const withBundle = (bundle: Record<string, number>) =>
  vessel([...exchanger(Kind.U_TUBE_TUBESHEET).components, on('B', Kind.TUBE_BUNDLE, 'S', bundle)], { B: side(1000) });
const BUNDLE_PARAMETERS = [Sym.TUBE_PITCH, Sym.TUBE_OUTSIDE_DIAMETER, Sym.TUBE_THICKNESS, Sym.TUBE_LIMIT_RADIUS, Sym.TUBE_LAYOUT_ANGLE, Sym.TUBE_LENGTH_OUTER];
// One pass lane across the middle of a two-pass bundle, as wide as a pass partition plate's seat.
const LANES = { pass_lane_width: 16, pass_lane_azimuth: 0, pass_lane_count: 1 };
// Single-segmental baffles at a 25 % cut, in the bundle's shell: four fit in its 2000 mm.
const BAFFLES = {
  baffle_cut_length: 375, baffle_thickness: 10, baffle_spacing: 400, baffle_inlet_spacing: 300, baffle_outlet_spacing: 300,
  shell_baffle_clearance: 4.8, tube_baffle_clearance: 0.8,
};
const BAFFLE_PARAMETERS = [
  Sym.BAFFLE_CUT_LENGTH, Sym.BAFFLE_THICKNESS, Sym.BAFFLE_SPACING, Sym.BAFFLE_INLET_SPACING, Sym.BAFFLE_OUTLET_SPACING, Sym.BAFFLE_COUNT,
  Sym.SHELL_BAFFLE_CLEARANCE, Sym.TUBE_BAFFLE_CLEARANCE,
];

/** A generic DN 200 schedule-40-like pipe, 1 m long: D_o 219.1, t_n 8.18. */
const PIPE_DIMENSIONS = { pipe_outside_diameter: 219.1, thickness: 8.18, course_length: 1000 };

/** §16.9's ring on the engine's symbols: the bar drawn, the section it fixes, and how it is carried. */
const RING_SUPPORT_SECTION = [
  Sym.SUPPORT_RING_HEIGHT, Sym.SUPPORT_RING_WEB_THICKNESS, Sym.SUPPORT_OPENING_ANGLE, Sym.RING_ON_TWO_HINGES, Sym.SUPPORT_RING_TWO_POINT,
  Sym.SUPPORT_RING_AREA, Sym.SUPPORT_RING_CENTROID, Sym.SUPPORT_RING_RADIUS, Sym.SUPPORT_RING_CONTACT_WIDTH,
  Sym.SUPPORT_RING_FLANGE_WIDTH, Sym.SUPPORT_RING_FLANGE_THICKNESS, Sym.SUPPORT_RING_CHANNEL, Sym.SUPPORT_RING_EXTERNAL,
  Sym.SUPPORT_CONTACT_ANGLE, Sym.SUPPORT_SECTION_AREA, Sym.SUPPORT_RING_NEUTRAL_AXIS, Sym.SUPPORT_RING_FOOTPRINT,
];

const CORRODED = [Detail.CORRODED_MODEL, Detail.CORROSION_ALLOWANCE, Detail.CORRODED_SURFACES];

// A skirt on a forged transition ring: the lower head butts on the ring's inner leg, the course on
// its upper leg, the skirt on its outer leg. The upper leg's 40 mm is the course's.
const RING = {
  inside_diameter: 1500, thickness: 40, transition_ring_height: 400, head_leg_thickness: 16, skirt_leg_thickness: 12,
  crotch_radius: 5, crotch_height: 250, head_joint_height: 80,
};
const RING_PARAMETERS = [
  Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.TRANSITION_RING_HEIGHT, Sym.HEAD_LEG_THICKNESS, Sym.SKIRT_LEG_THICKNESS,
  Sym.CROTCH_RADIUS, Sym.CROTCH_HEIGHT, Sym.HEAD_JOINT_HEIGHT,
];
const ringVessel = (skirt: boolean) =>
  vessel(
    [
      run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL),
      run('R', Kind.FORGED_TRANSITION_RING, 1, RING),
      course('S', 2, { inside_diameter: 1500, thickness: 40, course_length: 2000 }),
      ...(skirt ? [on('M', Kind.SKIRT_SUPPORT, 'R', { inside_diameter: 1556, thickness: 12, course_length: 1000 })] : []),
    ],
    skirt ? { M: side(0) } : {}
  );

// ENSA's arrangement in generic numbers: a 0.9D / 0.17D head whose tangent line lies inside the
// ring, the ring carrying its flange and the first 39° of its knuckle; the crotch on the knuckle.
const TORISPHERE = { inside_diameter: 1500, crown_radius: 1350, knuckle_radius: 255, thickness: 16, straight_flange_length: 50 };
const carryingVessel = () =>
  vessel([
    run('H', Kind.TORISPHERICAL_HEAD, 0, TORISPHERE),
    run('R', Kind.FORGED_TRANSITION_RING, 1, {
      inside_diameter: 1500, thickness: 40, transition_ring_height: 400, head_leg_thickness: 16, skirt_leg_thickness: 14,
      crotch_radius: 4, crotch_height: 200, tangent_line_height: 250, head_seam_distance: 180,
    }),
    course('S', 2, { inside_diameter: 1500, thickness: 40, course_length: 2000 }),
  ]);
const POLE_BOSS = {
  boss_disc_diameter: 400, boss_outside_diameter: 280, boss_pipe_outside_diameter: 170, boss_bore_diameter: 120,
  boss_height: 300, boss_cone_height: 150, boss_cone_angle: 45, boss_root_radius: 8, boss_break_radius: 4, boss_neck_radius: 6,
  boss_bore_edge_radius: 5,
};
// A manhole-sized forging set into a heavy course: invented dimensions, a 5° joint face.
const SHELL_BOSS_COURSE = { inside_diameter: 3000, thickness: 50, course_length: 2400 };
const SHELL_BOSS = {
  boss_disc_diameter: 760, boss_outside_diameter: 600, boss_pipe_outside_diameter: 480, boss_bore_diameter: 400,
  boss_height: 380, boss_cone_height: 220, boss_cone_angle: 40, boss_root_radius: 30, boss_break_radius: 5, boss_neck_radius: 15,
  boss_bore_edge_radius: 12, boss_joint_angle: 5, nozzle_angle: 85,
};

// A short course: every turn of the helix is a sweep, and a long one takes seconds each.
const halfPipe = vessel(
  [
    course('S', 0, { inside_diameter: 1600, thickness: 14, course_length: 800 }),
    on('M', Kind.HALF_PIPE_JACKET, 'S', { half_pipe_inside_radius: 38.95, thickness: 5.5 }),
  ],
  { M: side(400) }
);

const BELLOWS = {
  bellows_inside_diameter: 1000, thickness: 1.2, ply_count: 2, convolution_height: 60, convolution_pitch: 50,
  convolution_count: 6, end_tangent_length: 30,
};

// EN 13445-3 §16.12: a skirt on the knuckle of a bottom head, as skirt_support's specimen, with a
// base of Figure 16.12-7's proportions under it unless `base` is false.
const SKIRT = [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.COURSE_LENGTH];
const BASE = [
  Sym.SKIRT_BASE_TYPE, Sym.BASE_PLATE_WIDTH, Sym.BASE_PLATE_PROJECTION, Sym.BASE_PLATE_THICKNESS,
  Sym.ANCHOR_BOLT_COUNT, Sym.ANCHOR_BOLT_DIAMETER, Sym.ANCHOR_BOLT_OFFSET,
];
const BASE_PLATE = {
  skirt_base_type: 1, base_plate_width: 160, base_plate_projection: 120, base_plate_thickness: 25,
  anchor_bolt_count: 12, anchor_bolt_diameter: 30, anchor_bolt_offset: 60,
};
const skirtWithBase = (dimensions: Record<string, number>, base = true) =>
  vessel(
    [
      run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL),
      course('S', 1),
      on('M', Kind.SKIRT_SUPPORT, 'H', { inside_diameter: 1490, thickness: 12, course_length: 1000, ...(base ? BASE_PLATE : {}), ...dimensions }),
    ],
    { M: crown(0) }
  );

// EN 13445-3 §16.13: what every vertical support ring states besides its plates.
const VERTICAL_RING = [
  Sym.VERTICAL_RING_PROFILE, Sym.VERTICAL_RING_WIDTH, Sym.SUPPORT_RING_HEIGHT, Sym.VERTICAL_RING_INSIDE_DIAMETER, Sym.VERTICAL_RING_OUTSIDE_DIAMETER,
  Sym.VERTICAL_RING_LOAD_DIAMETER, Sym.VERTICAL_RING_REACTION_DIAMETER, Sym.VERTICAL_RING_SUPPORT_COUNT, Sym.VERTICAL_RING_INDEPENDENT,
  Sym.VERTICAL_RING_FIXED_INSIDE, Sym.SUPPORT_HEIGHT, Sym.SUPPORT_POST_WIDTH,
];

// ---------------------------------------------------------------- the entries

export const DRAFT_ENTRIES: readonly DraftEntry[] = [
  // §4.3 — shells and formed heads
  {
    id: 'cylindrical_shell', article: '§4.3.3', title: 'Cylindrical shell', entry: 'component', status: 'captured',
    kinds: [Kind.CYLINDRICAL_SHELL], specimen: vessel([course()]), focus: 'S', meshing: 'cylindrical_shell',
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.COURSE_LENGTH], ports: ['lower', 'upper'],
  },
  {
    id: 'conical_shell.concentric', article: '§4.3.4', title: 'Conical shell, concentric', entry: 'component', status: 'captured',
    kinds: [Kind.CONICAL_SHELL], specimen: vessel([run('C', Kind.CONICAL_SHELL, 0, TRANSITION)]), focus: 'C',
    parameters: [Sym.INSIDE_DIAMETER, Sym.SMALL_END_DIAMETER, Sym.HALF_APEX_ANGLE, Sym.THICKNESS, Sym.COURSE_LENGTH, Sym.KNUCKLE_RADIUS, Sym.FLARE_RADIUS],
    ports: ['lower', 'upper'],
  },
  {
    id: 'conical_shell.eccentric', article: '§4.3.4', title: 'Conical shell, eccentric', entry: 'component', status: 'captured',
    kinds: [Kind.ECCENTRIC_CONICAL_SHELL], focus: 'C',
    specimen: vessel([
      run('L', Kind.CYLINDRICAL_SHELL, 0, { inside_diameter: 2000, thickness: 20, course_length: 1000 }),
      run('C', Kind.ECCENTRIC_CONICAL_SHELL, 1, { inside_diameter: 2000, small_end_diameter: 1200, half_apex_angle: 30, thickness: 20, flat_side_azimuth: 0 }),
    ]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.SMALL_END_DIAMETER, Sym.HALF_APEX_ANGLE, Sym.THICKNESS, Sym.FLAT_SIDE_AZIMUTH, Sym.KNUCKLE_RADIUS, Sym.FLARE_RADIUS],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['L', 'C'], ports: ['upper', 'lower'] },
    constructionDetails: CORRODED,
    note:
      'Draft kind, no ComponentType yet. One generatrix square to the ends, facing flat_side_azimuth; α is the steep side\'s, the largest round it, which is the one §4.3.4 reads. ' +
      'Every section is a circle, lofted rather than revolved, and the part states its circles\' centres beside its meridian: layer 1 describes it with no special case (centre moves, radius changes, axisymmetric false). ' +
      'Three things below layer 1 do assume one axis, and say so in KERNEL_AXISYMMETRY: s is no generatrix\'s length off the axis; the run is stacked by height alone, so a course above the small end is not shifted and its joint is refused as "centres apart"; and a host surface for nozzles is not offered. ' +
      'Wall drawn t wide in every section (t·cos α normal to it on the steep side); knuckle and flare refused as not built',
  },
  {
    id: 'pipe_segment', article: 'RCC-M C3641', title: 'Straight pipe', entry: 'component', status: 'captured',
    kinds: [Kind.PIPE_SEGMENT], focus: 'P',
    specimen: vessel([run('P', Kind.PIPE_SEGMENT, 0, PIPE_DIMENSIONS)]),
    parameters: [Sym.PIPE_OUTSIDE_DIAMETER, Sym.THICKNESS, Sym.COURSE_LENGTH],
    ports: ['lower', 'upper'],
    note:
      'The engine\'s PIPE_SEGMENT, on its symbols. Stated on its OUTSIDE diameter, the dimension C3641.1\'s t_m reads, the wall t_n lying inward; ' +
      'drawn as a cylindrical course of bore D_o − 2·t_n, so it hosts a branch and meets a neighbour as a course does',
  },
  {
    id: 'valve_body', article: 'RCC-M C3540', title: 'Valve body', entry: 'component', status: 'captured',
    kinds: [Kind.VALVE_BODY, Kind.PIPE_SEGMENT], focus: 'V',
    specimen: vessel([
      run('P', Kind.PIPE_SEGMENT, 0, PIPE_DIMENSIONS),
      run('V', Kind.VALVE_BODY, 1, { inside_diameter: 202.74, thickness: 22, course_length: 400 }),
      run('Q', Kind.PIPE_SEGMENT, 2, PIPE_DIMENSIONS),
    ]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.COURSE_LENGTH],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['P', 'V'], ports: ['upper', 'lower'] },
    note:
      'The engine\'s VALVE_BODY, on its symbols. C3540 judges a valve body on its pressure series and bore, never on a shape, so it is drawn as the short thick course ' +
      'the bore d_m and the minimum body wall fix, between two pipes of the same bore; its welds to them taper the thicker body down to each pipe, as any two walls of unequal thickness do. ' +
      'course_length is its face-to-face, drawn one bore long and noted where not stated; valve_rating_table and valve_local_bore are the engine\'s',
  },
  {
    id: 'pump_casing', article: 'RCC-M C3431', title: 'Pump casing (volute)', entry: 'component', status: 'captured',
    kinds: [Kind.PUMP_CASING, Kind.PIPE_SEGMENT], focus: 'U',
    specimen: vessel([
      run('P', Kind.PIPE_SEGMENT, 0, { pipe_outside_diameter: 219.1, thickness: 8.18, course_length: 600 }),
      run('U', Kind.PUMP_CASING, 1, {
        thickness: 20, pump_volute_a1: 330, pump_volute_a2: 420, pump_base_circle_diameter: 400, pump_casing_width: 120,
        pump_suction_bore: 202.74, pump_discharge_bore: 100,
      }),
    ]),
    parameters: [
      Sym.THICKNESS, Sym.PUMP_VOLUTE_A1, Sym.PUMP_VOLUTE_A2, Sym.PUMP_BASE_CIRCLE_DIAMETER, Sym.PUMP_CASING_WIDTH, Sym.PUMP_SUCTION_BORE, Sym.PUMP_DISCHARGE_BORE,
    ],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['P', 'U'], ports: ['upper', 'lower'] },
    note:
      'The engine\'s PUMP_CASING, on its symbols. Figure C3431.1.3 dimensions A1 and A2 in PLAN: A1 from the centre to the outer wall at the tongue, A2 the larger reach across the far side; ' +
      'the axial width is B, pump_casing_width. The base circle, B and the two bores are read by no check, and without them the casing is not drawn rather than invented. ' +
      'With them: a suction neck on the axis (its junction to the pipe below), an outer wall on the circle through A1 at azimuth 0 and A2 at 180°, B wide inside, and a discharge branch leaving tangentially ' +
      'at the throat, between the base circle and A1. The spiral between the two dimensioned stations is not drawn. pump_type and pump_shape_factor are the engine\'s',
  },
  {
    id: 'pipe_bend', article: 'RCC-M C3642', title: 'Pipe bend', entry: 'component', status: 'captured',
    kinds: [Kind.PIPE_BEND, Kind.PIPE_SEGMENT], focus: 'B',
    specimen: vessel([
      run('P', Kind.PIPE_SEGMENT, 0, PIPE_DIMENSIONS),
      run('B', Kind.PIPE_BEND, 1, { pipe_outside_diameter: 219.1, thickness: 8.18, pipe_bend_radius: 328.65, pipe_bend_angle: 90 }),
      run('Q', Kind.PIPE_SEGMENT, 2, PIPE_DIMENSIONS),
    ]),
    parameters: [Sym.PIPE_OUTSIDE_DIAMETER, Sym.THICKNESS, Sym.PIPE_BEND_RADIUS, Sym.PIPE_BEND_ANGLE],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['P', 'B'], ports: ['upper', 'lower'] },
    note:
      'The engine\'s PIPE_BEND, on its symbols. The tube D_o × t_n swept through α on R to its centreline (C3642.1\'s K = R/r_i), turning towards azimuth 0. ' +
      'The run TURNS at it: its outlet is a frame of its own, the next part stands on it and is butt welded to it, and a second bend turns again in the same plane. ' +
      'Consumers place a part past a bend by `turn` as well as z0 and flipped. Layer 1 and the √(R·t) zones are one meridian along one axis and stop at the first bend. ' +
      'A step in wall thickness at a bend is reported, not tapered: a torus has no straight length to cut',
  },
  {
    id: 'pipe_reducer', article: 'RCC-M B3683.6', title: 'Concentric reducer', entry: 'component', status: 'captured',
    kinds: [Kind.PIPE_REDUCER, Kind.PIPE_SEGMENT], focus: 'R',
    specimen: vessel([
      run('P', Kind.PIPE_SEGMENT, 0, { pipe_outside_diameter: 273, thickness: 9.27, course_length: 600 }),
      run('R', Kind.PIPE_REDUCER, 1, {
        pipe_outside_diameter: 273, thickness: 9.27, reducer_small_outside_diameter: 168.3, reducer_small_thickness: 7.11,
        half_apex_angle: 20, knuckle_radius: 40, flare_radius: 30, reducer_large_end_length: 50, reducer_small_end_length: 40,
      }),
      run('Q', Kind.PIPE_SEGMENT, 2, { pipe_outside_diameter: 168.3, thickness: 7.11, course_length: 600 }),
    ]),
    parameters: [
      Sym.PIPE_OUTSIDE_DIAMETER, Sym.THICKNESS, Sym.REDUCER_SMALL_OUTSIDE_DIAMETER, Sym.REDUCER_SMALL_THICKNESS, Sym.HALF_APEX_ANGLE,
      Sym.KNUCKLE_RADIUS, Sym.FLARE_RADIUS, Sym.REDUCER_LARGE_END_LENGTH, Sym.REDUCER_SMALL_END_LENGTH,
    ],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['P', 'R'], ports: ['upper', 'lower'] },
    note:
      'The engine\'s PIPE_REDUCER, on its symbols. B3683.6 b)\'s figure on the mid-surface: the large end D_1 × t_1 over L_1 at the bottom, the knuckle r, the cone at α, the flare r_f, ' +
      'the small end D_2 × t_2 over L_2, coaxial; the wall t_1 through the knuckle, t_2 through the flare, tapering along the cone. An unstated knuckle or flare is sharp on the mid-surface; ' +
      'unstated L_1/L_2 share a stated course_length, or are drawn zero, noted. Reversed, it reduces downward. weld_offset and test_pressure are the engine\'s',
  },
  {
    id: 'tank_flat_bottom', article: 'RCC-M J 3235', title: 'Tank flat bottom', entry: 'component', status: 'captured',
    kinds: [Kind.TANK_FLAT_BOTTOM, Kind.CYLINDRICAL_SHELL], focus: 'B',
    specimen: tank(run('R', Kind.TANK_CONICAL_ROOF, 4, TANK_CONE)),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.BOTTOM_PROJECTION, Sym.ANNULAR_PLATE_WIDTH],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['B', 'S1'], ports: ['lower', 'lower'] },
    note:
      'A plate t thick under the first course, which stands on its upper face; it projects e_b beyond the course\'s mid-plane, ' +
      'and with w_a stated its outer ring is the annular plate, drawn at the same t with its seam an edge. Unstated, e_b is drawn flush with the course\'s outside, noted. ' +
      'Its junction is the course\'s annulus, the overhang a landmark, so nothing is tapered to meet it; the joint is the run\'s, the double fillet itself the engine\'s. ' +
      'The tank-wide symbols it carries (vented, design liquid level) are the engine\'s',
  },
  {
    id: 'tank_conical_roof', article: 'RCC-M J 3233.3', title: 'Tank conical roof', entry: 'component', status: 'captured',
    kinds: [Kind.TANK_CONICAL_ROOF, Kind.CYLINDRICAL_SHELL], focus: 'R',
    specimen: tank(run('R', Kind.TANK_CONICAL_ROOF, 4, TANK_CONE)),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.ROOF_SLOPE_ANGLE, Sym.TOP_CURB_AREA],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['S3', 'R'], ports: ['upper', 'lower'] },
    note:
      'A cone on the last course, θ from the HORIZONTAL: the inside from the course\'s bore to the apex, rising D/2·tan θ, ' +
      'the outside its offset t, cut square at the course\'s outside face. The top curb is stated as an area and drawn as an equal-leg angle L × L × L/10 of that area against the course\'s top, noted. ' +
      'J 3233.3 a)\'s 10° to 37° is the engine\'s; the drawing refuses only 90° and over',
  },
  {
    id: 'tank_dome_roof', article: 'RCC-M J 3233.4', title: 'Tank dome roof', entry: 'component', status: 'captured',
    kinds: [Kind.TANK_DOME_ROOF, Kind.CYLINDRICAL_SHELL], focus: 'R',
    specimen: tank(run('R', Kind.TANK_DOME_ROOF, 4, TANK_DOME)),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.CROWN_RADIUS, Sym.TOP_CURB_AREA],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['S3', 'R'], ports: ['upper', 'lower'] },
    note:
      'A spherical cap with no knuckle, crown radius R_s on the inside, meeting the course\'s bore at its top and rising R_s − sqrt(R_s² − (D/2)²); ' +
      'the outside the concentric sphere R_s + t, cut square at the course\'s outside face; the curb as the cone\'s. 0.8·D to 1.2·D is the engine\'s; the drawing refuses only R_s < D/2',
  },
  {
    id: 'tank_conical_bottom', article: 'RCC-M J 3252.2', title: 'Tank conical bottom', entry: 'component', status: 'captured',
    kinds: [Kind.TANK_CONICAL_BOTTOM, Kind.CYLINDRICAL_SHELL], focus: 'B',
    specimen: shapedTank(run('B', Kind.TANK_CONICAL_BOTTOM, 0, TANK_CONE_BOTTOM)),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.BOTTOM_SLOPE_ANGLE, Sym.BOTTOM_RING_AREA],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['B', 'S1'], ports: ['lower', 'lower'] },
    note:
      'J 3252.2\'s cone, apex down, θ_b from the HORIZONTAL: the conical roof\'s geometry without the curb, turned over at the bottom of the run, ' +
      'its end cut square at the course\'s outside face for the full penetration butt weld. The tank-wide symbols it carries (vented, design liquid level) are the engine\'s; ' +
      'the drawing refuses only θ_b outside (0°, 90°)',
  },
  {
    id: 'tank_dished_bottom', article: 'RCC-M J 3252.2', title: 'Tank dished bottom', entry: 'component', status: 'captured',
    kinds: [Kind.TANK_DISHED_BOTTOM, Kind.CYLINDRICAL_SHELL], focus: 'B',
    specimen: shapedTank(run('B', Kind.TANK_DISHED_BOTTOM, 0, TANK_DISH_BOTTOM)),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.CROWN_RADIUS, Sym.BOTTOM_RING_AREA],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['B', 'S1'], ports: ['lower', 'lower'] },
    note:
      'J 3252.2\'s spherical cap with no knuckle, convex down: the dome roof\'s geometry without the curb, turned over at the bottom of the run. ' +
      'The tank-wide symbols it carries are the engine\'s; the drawing refuses only R < D/2',
  },
  {
    id: 'pipe_tee', article: 'RCC-M B3683.9', title: 'Butt-welding tee', entry: 'component', status: 'captured',
    kinds: [Kind.PIPE_TEE, Kind.PIPE_SEGMENT], focus: 'T',
    specimen: vessel([
      run('P', Kind.PIPE_SEGMENT, 0, PIPE_DIMENSIONS),
      run('T', Kind.PIPE_TEE, 1, { pipe_outside_diameter: 219.1, thickness: 8.18, branch_outside_diameter: 168.3, branch_connected_thickness: 7.11, course_length: 400 }),
      run('Q', Kind.PIPE_SEGMENT, 2, PIPE_DIMENSIONS),
    ]),
    parameters: [Sym.PIPE_OUTSIDE_DIAMETER, Sym.THICKNESS, Sym.BRANCH_OUTSIDE_DIAMETER, Sym.BRANCH_CONNECTED_THICKNESS, Sym.COURSE_LENGTH],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['P', 'T'], ports: ['upper', 'lower'] },
    note:
      'The engine\'s PIPE_TEE, on its symbols. One forged fitting in the run: D_o × t over course_length (2·D_o when unstated), and the outlet D_o,b × T\'_b normal to it at mid-length, ' +
      'towards +Y, its face D_o/2 + D_o,b/2 from the run\'s axis. The crotch is sharp: a forging\'s blend is not dimensioned and B3683.9 reads the run\'s R_m/T_r alone. ' +
      'Its run ends weld to neighbours as a pipe\'s do; the outlet has no port, a run being one line, so a fluid domain through a tee is open there. weld_flush and test_pressure are the engine\'s',
  },
  {
    id: 'spherical_shell', article: '§4.3.5', title: 'Spherical shell', entry: 'component', status: 'captured',
    kinds: [Kind.SPHERICAL_SHELL], specimen: vessel([run('P', Kind.SPHERICAL_SHELL, 0, { inside_diameter: 2000, thickness: 20 })]), focus: 'P',
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS], ports: [],
    note: 'A whole sphere has no end to join; cut to a neighbour it offers lower and upper',
  },
  {
    id: 'hemispherical_head', article: '§4.3.5', title: 'Hemispherical head', entry: 'component', status: 'captured',
    kinds: [Kind.HEMISPHERICAL_HEAD], focus: 'H', meshing: 'hemispherical_head',
    specimen: vessel([run('H', Kind.HEMISPHERICAL_HEAD, 0, { inside_diameter: 1500, thickness: 16, straight_flange_length: 50 })]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.STRAIGHT_FLANGE_LENGTH], ports: ['lower'],
  },
  {
    id: 'ellipsoidal_head', article: '§4.3.7', title: 'Ellipsoidal head', entry: 'component', status: 'captured',
    kinds: [Kind.ELLIPSOIDAL_HEAD], focus: 'H', meshing: 'ellipsoidal_head',
    specimen: vessel([run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL)]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.HEAD_HEIGHT, Sym.THICKNESS, Sym.STRAIGHT_FLANGE_LENGTH], ports: ['lower'],
  },
  {
    id: 'torispherical_head', article: '§4.3.6', title: 'Torispherical head', entry: 'component', status: 'captured',
    kinds: [Kind.TORISPHERICAL_HEAD], focus: 'H', meshing: 'torispherical_head',
    specimen: vessel([run('H', Kind.TORISPHERICAL_HEAD, 0, { inside_diameter: 1500, crown_radius: 1200, knuckle_radius: 150, thickness: 16, straight_flange_length: 50 })]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.CROWN_RADIUS, Sym.KNUCKLE_RADIUS, Sym.THICKNESS, Sym.STRAIGHT_FLANGE_LENGTH], ports: ['lower'],
  },
  {
    id: 'conical_transition.no_knuckle', article: '§4.3.11', title: 'Conical transition, no knuckle', entry: 'component', status: 'captured',
    kinds: [Kind.CONICAL_SHELL, Kind.CYLINDRICAL_SHELL], specimen: transition({}, SHARP_WALL, SHARP_WALL), focus: 'C',
    parameters: [Sym.INSIDE_DIAMETER, Sym.SMALL_END_DIAMETER, Sym.HALF_APEX_ANGLE, Sym.THICKNESS, Sym.COURSE_LENGTH, Sym.KNUCKLE_RADIUS, Sym.FLARE_RADIUS],
    ports: ['lower', 'upper'],
    note: "A sharp corner meets its cylinders on one mean radius in the joint plane: cylinders of t_cone / cos α, as here. Flush inside with any other wall it is refused as a mismatch — the mid-wall reading of demo E is the open decision",
  },
  {
    id: 'conical_transition.knuckle_and_flare', article: '§4.3.12', title: 'Conical transition, knuckle and flare', entry: 'component', status: 'captured',
    // Eq. (4.3.63) wants t_k at least the cylinder's: a 22 mm knuckle on a 22 mm shell, turning into a 20 mm cone.
    kinds: [Kind.CONICAL_SHELL, Kind.CYLINDRICAL_SHELL], focus: 'C',
    specimen: transition({ knuckle_radius: 200, flare_radius: 100, knuckle_thickness: 22, flare_thickness: 20 }, 22, 20),
    parameters: [
      Sym.INSIDE_DIAMETER, Sym.SMALL_END_DIAMETER, Sym.HALF_APEX_ANGLE, Sym.THICKNESS, Sym.COURSE_LENGTH,
      Sym.KNUCKLE_RADIUS, Sym.FLARE_RADIUS, Sym.KNUCKLE_THICKNESS, Sym.FLARE_THICKNESS,
    ],
    ports: ['lower', 'upper'],
    note: 'Knuckle and flare tangent to the cone and to their cylinders, both inside radii, each at its own thickness t_k or t_f; each end is a cylinder of D or D_S, on its own bore. An arc thicker or thinner than the cone is faired into it 3:1 by weld metal on the thinner side; a step to the shell beyond is built up on the thinner shell',
  },

  // §4.4
  {
    id: 'stiffening_ring', article: '§4.4.5.2', title: 'Stiffening ring', entry: 'component', status: 'captured',
    kinds: [Kind.STIFFENING_RING, Kind.LARGE_STIFFENING_RING], focus: 'M',
    specimen: mountedOnCourse(Kind.STIFFENING_RING, { ring_height: 100, ring_thickness: 12 }),
    parameters: [Sym.RING_HEIGHT, Sym.RING_THICKNESS], ports: ['attach'],
  },

  // §4.5 — openings
  {
    id: 'radial_nozzle', article: '§4.5.5', title: 'Radial nozzle', entry: 'component', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE], focus: 'M', meshing: 'radial_nozzle', specimen: mountedOnCourse(Kind.RADIAL_NOZZLE, NECK),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.NOZZLE_INWARD_PROJECTION, Sym.PAD_WIDTH, Sym.PAD_THICKNESS],
    ports: ['neck:host-end', 'neck:outer-end'],
  },
  {
    id: 'radial_nozzle.reinforced_neck', article: 'RCC-M B3683.8', title: 'Radial nozzle, reinforced neck', entry: 'component', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE], focus: 'M',
    specimen: mountedOnCourse(Kind.RADIAL_NOZZLE, { ...NECK, branch_connected_thickness: 6, branch_reinforcement_height: 100 }),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.BRANCH_CONNECTED_THICKNESS, Sym.BRANCH_REINFORCEMENT_HEIGHT],
    ports: ['neck:host-end', 'neck:outer-end'],
    note:
      'Figure B3643.3.a sketches (a)/(b), on TRESCA DBR\'s names: nozzle_thickness is the reinforced neck\'s T_b over L_1 (branch_reinforcement_height) from the host\'s outside surface, ' +
      'then the connected pipe\'s T\'_b (branch_connected_thickness) on the same bore to the end, whose port carries T\'_b. The step is square: the figure does not dimension the transition. ' +
      'T\'_b alone, T\'_b thicker than T_b, or L_1 reaching the end leave the neck uniform, with a note',
  },
  {
    id: 'hillside_nozzle', article: '§4.5.6', title: 'Hillside nozzle', entry: 'component', status: 'captured',
    kinds: [Kind.HILLSIDE_NOZZLE], focus: 'M', specimen: mountedOnCourse(Kind.HILLSIDE_NOZZLE, { ...NECK, nozzle_offset: 300 }),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.NOZZLE_INWARD_PROJECTION, Sym.PAD_WIDTH, Sym.PAD_THICKNESS, Sym.NOZZLE_OFFSET],
    ports: ['neck:host-end', 'neck:outer-end'],
  },
  {
    id: 'angled_nozzle', article: '§4.5.7', title: 'Nozzle at an angle to the axis', entry: 'component', status: 'captured',
    kinds: [Kind.ANGLED_NOZZLE], focus: 'M', specimen: mountedOnCourse(Kind.ANGLED_NOZZLE, { ...NECK, nozzle_angle: 30 }),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.NOZZLE_INWARD_PROJECTION, Sym.PAD_WIDTH, Sym.PAD_THICKNESS, 'nozzle_angle'],
    ports: ['neck:host-end', 'neck:outer-end'],
  },
  {
    id: 'nozzle_on_head.axial', article: '§4.5.10', title: 'Nozzle on a head, on its axis', entry: 'component', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE], focus: 'M',
    specimen: vessel([course('S', 0), run('H', Kind.ELLIPSOIDAL_HEAD, 1, ELLIPSOIDAL), on('M', Kind.RADIAL_NOZZLE, 'H', NECK)], { M: crown(0) }),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.NOZZLE_INWARD_PROJECTION, Sym.PAD_WIDTH, Sym.PAD_THICKNESS],
    ports: ['neck:host-end', 'neck:outer-end'],
  },
  {
    id: 'nozzle_on_head.off_axis', article: '§4.5.10', title: 'Nozzle on a head, off its axis', entry: 'component', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE], focus: 'M',
    specimen: vessel([course('S', 0), run('H', Kind.ELLIPSOIDAL_HEAD, 1, ELLIPSOIDAL), on('M', Kind.RADIAL_NOZZLE, 'H', NECK)], { M: crown(400, 90) }),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.NOZZLE_INWARD_PROJECTION, Sym.PAD_WIDTH, Sym.PAD_THICKNESS],
    ports: ['neck:host-end', 'neck:outer-end'],
    note: 'The neck stands parallel to the vessel axis, not normal to the head: analysis says so (represented). For a neck radial to the head, see nozzle_on_head.normal',
  },
  {
    id: 'nozzle_on_head.normal', article: '§4.5.10, RCC-M B3683.8', title: 'Nozzle on a head, normal to it', entry: 'component', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE], focus: 'M',
    specimen: vessel(
      [course('S', 0), run('H', Kind.ELLIPSOIDAL_HEAD, 1, ELLIPSOIDAL), on('M', Kind.RADIAL_NOZZLE, 'H', { nozzle_inside_diameter: 50, nozzle_thickness: 12, nozzle_outward_projection: 150, branch_connected_thickness: 5.5, branch_reinforcement_height: 60 })],
      { M: { anchor: 'head_normal', axialOffset: 450, azimuth: 90 } }
    ),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.BRANCH_CONNECTED_THICKNESS, Sym.BRANCH_REINFORCEMENT_HEIGHT],
    ports: ['neck:host-end', 'neck:outer-end'],
    note:
      'The head_normal anchor: a radial nozzle radial to the HEAD, its neck normal to the surface at its station, where head_crown stands it parallel to the vessel axis. ' +
      'The station is the radius from the vessel axis at which the neck\'s axis crosses the head\'s INSIDE surface, and the azimuth; hemispherical, ellipsoidal and torispherical heads, ' +
      'crown or knuckle, and a spherical shell. An opening that would run past the head\'s lower end onto its neighbour is refused. The neck may be reinforced (B3683.8: T_b over L_1, then T\'_b)',
  },
  {
    id: 'reinforcing_pad', article: '§4.5.5', title: 'Reinforcing pad', entry: 'component', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE], focus: 'M', specimen: mountedOnCourse(Kind.RADIAL_NOZZLE, { ...NECK, pad_width: 100, pad_thickness: 12 }),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.NOZZLE_INWARD_PROJECTION, Sym.PAD_WIDTH, Sym.PAD_THICKNESS],
    ports: ['neck:host-end', 'neck:outer-end', 'pad'],
    note: "A nozzle's pad: a second solid on the course, or the host's own wall thickened on a head",
  },
  {
    id: 'large_opening', article: '§4.5.5', title: 'Large opening / manway', entry: 'component', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE], focus: 'M',
    specimen: mountedOnCourse(Kind.RADIAL_NOZZLE, { nozzle_inside_diameter: 600, nozzle_thickness: 16, nozzle_outward_projection: 250 }),
    parameters: [Sym.NOZZLE_INSIDE_DIAMETER, Sym.NOZZLE_THICKNESS, Sym.NOZZLE_OUTWARD_PROJECTION, Sym.NOZZLE_INWARD_PROJECTION, Sym.PAD_WIDTH, Sym.PAD_THICKNESS],
    ports: ['neck:host-end', 'neck:outer-end'],
    note: 'A radial nozzle with a large bore: no manway cover, davit or flange is drawn',
  },

  // §4.6, §4.7, §4.9
  {
    id: 'flat_head.integral', article: '§4.6.2', title: 'Flat head, integral', entry: 'component', status: 'captured',
    kinds: [Kind.FLAT_HEAD], focus: 'F', meshing: 'flat_head',
    specimen: vessel([course('S', 0), run('F', Kind.FLAT_HEAD, 1, { inside_diameter: 1500, thickness: 60 })]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS], ports: ['lower'],
  },
  {
    id: 'flat_head.bolted', article: '§4.6.2.3', title: 'Flat head, bolted', entry: 'component', status: 'captured',
    kinds: [Kind.FLAT_HEAD, Kind.INTEGRAL_FLANGE], focus: 'F',
    specimen: vessel([
      course('S', 0),
      run('G', Kind.INTEGRAL_FLANGE, 1, { flange_bore: 1500, flange_outside_diameter: 1800, thickness: 90, hub_small_end_thickness: 16, hub_large_end_thickness: 30, hub_length: 80 }),
      run('F', Kind.FLAT_HEAD, 2, { inside_diameter: 1500, thickness: 90 }),
    ]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS], ports: ['lower'],
    note: 'A plate on a flange; the bolts and the gasket are the rules engine\'s, not drawn',
  },
  {
    id: 'spherically_dished_cover', article: '§4.7', title: 'Spherically dished bolted cover', entry: 'component', status: 'captured',
    kinds: [Kind.SPHERICALLY_DISHED_COVER, Kind.DISHED_COVER_TYPE_B, Kind.DISHED_COVER_TYPE_C, Kind.DISHED_COVER_TYPE_D], focus: 'D',
    specimen: vessel([run('D', Kind.DISHED_COVER_TYPE_B, 0, { crown_radius: 1500, thickness: 20, flange_bore: 1500, flange_outside_diameter: 1800, flange_ring_thickness: 80 })]),
    parameters: [Sym.CROWN_RADIUS, Sym.THICKNESS, Sym.FLANGE_BORE, Sym.FLANGE_OUTSIDE_DIAMETER, Sym.FLANGE_RING_THICKNESS, Sym.BOLT_CIRCLE, Sym.BOLT_COUNT],
    ports: ['lower'],
    note: 'The dish on its bolting ring; bolt holes drawn when the bolt circle and count are stated',
  },
  {
    id: 'stayed_surface', article: '§4.9', title: 'Stay, stayed panel', entry: 'component', status: 'captured',
    kinds: [Kind.STAYED_SURFACE], focus: 'P',
    specimen: vessel([course('S', 0), run('P', Kind.STAYED_SURFACE, 1, { inside_diameter: 1500, thickness: 30, stay_pitch: 300, stay_diameter: 40 })]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, 'stay_pitch', 'stay_diameter'], ports: ['lower'],
  },
  {
    id: 'quick_actuating_closure', article: '§4.8', title: 'Quick-actuating closure (its door)', entry: 'component', status: 'captured',
    kinds: [Kind.QUICK_ACTUATING_CLOSURE], focus: 'Q',
    specimen: vessel([course('S', 0), run('Q', Kind.QUICK_ACTUATING_CLOSURE, 1, { inside_diameter: 1500, thickness: 40 })]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS], ports: ['lower'],
    constructionDetails: [],
    note:
      'Opened by wave 1b\'s declaration: the kernel already drew it and the catalogue listed it nowhere. Drawn as its DOOR, a plate with a lip; the locking mechanism — what §4.8 is about — is not modelled, and §4.8.1.1 gives no calculation method, so the rules refuse it with its requirements. ' +
      'Its face against the course is reported as a mean-radius mismatch, the door\'s rim being wider than the wall: the ring that locks them is the missing mechanism. A mesh of this entry is a mesh of a plate',
  },

  // §4.11 — jackets
  {
    id: 'jacket.annular', article: '§4.11.3', title: 'Jacket, annular (closure and jacket wall)', entry: 'component', status: 'captured',
    kinds: [Kind.JACKET_CLOSURE], focus: 'M',
    specimen: mountedOnCourse(Kind.JACKET_CLOSURE, { jacket_space: 50, jacket_thickness: 10, closure_thickness: 16 }, side(300)),
    parameters: ['jacket_space', 'jacket_thickness', 'closure_thickness'], ports: ['attach'],
    note: "Table 4.11.1's eight details are drawn as the plain bar: the detail is the drawing's, not a dimension",
  },
  {
    id: 'jacket.half_pipe', article: '§4.11.6', title: 'Jacket, half-pipe', entry: 'component', status: 'captured',
    kinds: [Kind.HALF_PIPE_JACKET], focus: 'M',
    specimen: halfPipe,
    parameters: [Sym.HALF_PIPE_INSIDE_RADIUS, Sym.THICKNESS], ports: ['attach'],
    note: 'One helix on the course. The catalogue has no pitch symbol, so the pitch is always drawn assumed and analysis refuses it — deferred by the brief',
  },

  // §4.15 — supports
  {
    id: 'saddle_support', article: '§4.15.3', title: 'Saddle', entry: 'component', status: 'captured',
    kinds: [Kind.SADDLE_SUPPORT], focus: 'M', specimen: mountedOnCourse(Kind.SADDLE_SUPPORT, { saddle_angle: 120, saddle_width: 200 }, side(500, 180)),
    parameters: ['saddle_angle', 'saddle_width', 'wear_plate_thickness', 'saddle_height', 'saddle_bearing_plate_thickness', 'saddle_web_thickness', 'saddle_rib_count', 'saddle_rib_thickness', 'saddle_base_plate_thickness'],
    ports: ['attach'],
  },
  {
    id: 'skirt_support', article: '§4.15.4', title: 'Skirt', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: vessel([run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL), course('S', 1), on('M', Kind.SKIRT_SUPPORT, 'H', { inside_diameter: 1490, thickness: 12, course_length: 1000 })], { M: crown(0) }),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.COURSE_LENGTH], ports: ['attach'],
    note: "Welded to the head's knuckle by its own diameter; on a course it is drawn square from its placement",
  },
  {
    id: 'forged_transition_ring', article: '§4.15.4', title: 'Forged transition ring (Y-forging)', entry: 'component', status: 'captured',
    kinds: [Kind.FORGED_TRANSITION_RING], focus: 'R',
    specimen: ringVessel(false),
    parameters: RING_PARAMETERS,
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['H', 'R'], ports: ['lower', 'lower'] },
    note:
      'What §4.15.4 sizes a skirt INTO when the skirt is not welded to the head. A body of revolution: the upper leg continues the course, ' +
      'the inner leg carries the lower head, the outer leg is flush with the outside and is the skirt\'s top. The run\'s lower junction is the inner leg\'s end, ' +
      'so the head below stacks there and the outer leg runs head_joint_height further down. The legs are drawn parallel below the crotch, the slot\'s top rounded by crotch_radius; ' +
      'the crotch is a junction discontinuity, and the skirt leg is a branch of the meridian whose seam is reached through it',
  },
  {
    id: 'forged_transition_ring.carrying_head', article: '§4.15.4', title: "Forged transition ring carrying its head's knuckle", entry: 'component', status: 'captured',
    kinds: [Kind.FORGED_TRANSITION_RING, Kind.TORISPHERICAL_HEAD], focus: 'R',
    specimen: carryingVessel(),
    parameters: [...RING_PARAMETERS, Sym.TANGENT_LINE_HEIGHT, Sym.HEAD_SEAM_DISTANCE],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['H', 'R'], ports: ['lower', 'lower'] },
    note:
      "ENSA's arrangement: the bore runs down to the head's tangent line INSIDE the ring, the ring carries the head's straight flange and the first part of its knuckle " +
      'to a seam drawn normal to the wall at head_seam_distance along the head\'s mid-surface, and the head below is drawn from that seam on. The ring reads the head\'s ' +
      'radii and thickness from the head itself. The slot is bounded by the skirt leg and the head\'s OUTER surface — the knuckle\'s here, its root below the tangent line — ' +
      "closing with a flat top and two corner radii, or — crotch height not stated — with a full round tangent to both sides. The run joint is an inclined butt weld on a torus; the head's tangent line is the ring's discontinuity, its crown-to-knuckle junction the head's",
  },
  {
    id: 'shell_boss', article: '§4.5', title: 'Forged boss set into a cylindrical shell', entry: 'component', status: 'captured',
    kinds: [Kind.SHELL_BOSS], focus: 'M',
    specimen: vessel([course('S', 0, SHELL_BOSS_COURSE), on('M', Kind.SHELL_BOSS, 'S', SHELL_BOSS)], { M: side(1200, 30) }),
    parameters: [
      Sym.BOSS_DISC_DIAMETER, Sym.BOSS_OUTSIDE_DIAMETER, Sym.BOSS_PIPE_OUTSIDE_DIAMETER, Sym.BOSS_BORE_DIAMETER, Sym.BOSS_HEIGHT, Sym.BOSS_CONE_HEIGHT,
      Sym.BOSS_CONE_ANGLE, Sym.BOSS_ROOT_RADIUS, Sym.BOSS_BREAK_RADIUS, Sym.BOSS_NECK_RADIUS, Sym.BOSS_BORE_EDGE_RADIUS, Sym.BOSS_JOINT_ANGLE,
      Sym.NOZZLE_ANGLE,
    ],
    ports: ['neck:host-end', 'neck:outer-end'],
    joint: { kind: 'butt_weld', between: ['S', 'M'], ports: ['opening:M', 'neck:host-end'] },
    note:
      'The engine\'s SHELL_BOSS, on its symbols. head_pole_boss\'s family on a cylindrical course, radial: a manhole or large nozzle whose forging carries its own reinforcement. ' +
      'A disc of the shell\'s own thickness and curvature replaces a patch of the wall and is butt-welded into the plate on a joint face about the nozzle axis — a cylinder, or a cone leaning ' +
      'boss_joint_angle, wider at the inner surface; out of it stand a boss with a root fillet, a break radius into a cone, a fillet into the neck, and the neck to its end; the bore\'s edge on the inner surface may be rounded. ' +
      'A cylinder\'s outside is not level round the nozzle, so boss_height runs from the neck\'s end to the shell\'s outer surface ON THE AXIS — the radial nozzle\'s datum — and boss_disc_diameter is the joint\'s at that level. ' +
      'nozzle_angle — §4.5.7\'s θ, as an angled nozzle states it — leans the boss in the plane of the vessel axis: 90° radial, less towards increasing offset; it turns about the point where the axis leaves the shell\'s outer surface, so the datum stays put. ' +
      'The root fillet and the bore\'s edge are rounded on the solid, where they meet the cylinder, not drawn into the profile. No flange is drawn: the neck ends plain',
  },
  {
    id: 'head_pole_boss', article: '§4.5', title: 'Forged boss set into a head at its pole', entry: 'component', status: 'captured',
    kinds: [Kind.HEAD_POLE_BOSS], focus: 'M',
    specimen: vessel([run('H', Kind.TORISPHERICAL_HEAD, 0, TORISPHERE), course('S', 1), on('M', Kind.HEAD_POLE_BOSS, 'H', POLE_BOSS)], { M: crown(0) }),
    parameters: [
      Sym.BOSS_DISC_DIAMETER, Sym.BOSS_OUTSIDE_DIAMETER, Sym.BOSS_PIPE_OUTSIDE_DIAMETER, Sym.BOSS_BORE_DIAMETER, Sym.BOSS_HEIGHT, Sym.BOSS_CONE_HEIGHT,
      Sym.BOSS_CONE_ANGLE, Sym.BOSS_ROOT_RADIUS, Sym.BOSS_BREAK_RADIUS, Sym.BOSS_NECK_RADIUS, Sym.BOSS_BORE_EDGE_RADIUS,
    ],
    ports: ['neck:host-end', 'neck:outer-end'],
    joint: { kind: 'butt_weld', between: ['H', 'M'], ports: ['opening:M', 'neck:host-end'] },
    note:
      'A SET-IN forging, not a nozzle through an intact head: a disc of the head\'s full thickness replaces a patch of the crown and is ' +
      'butt-welded into the plate on a joint face normal to the wall — a cone through the sphere\'s centre, the disc diameter measured on the outer surface; ' +
      'out of it stand a cylinder with a root fillet, a break radius into a cone, ' +
      "and a fillet into the spigot the pipe butt-welds onto; the bore's edge on the inner surface may be rounded. Heights run from the spigot's end; the cone's angle fixes the spigot's length. On a spherical crown only",
  },
  {
    id: 'skirt_support.transition_ring', article: '§4.15.4', title: 'Skirt on a forged transition ring', entry: 'joint', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT, Kind.FORGED_TRANSITION_RING], focus: 'M',
    specimen: ringVessel(true),
    parameters: SKIRT,
    ports: ['upper'],
    joint: { kind: 'butt_weld', between: ['R', 'M'], ports: ['seat:M', 'upper'] },
    note:
      'Butt-welded to the ring\'s outer leg, from its end downwards: where it stands is the leg\'s end, so the placement\'s offset is not read. ' +
      'It must be flush with the leg\'s outside; a different wall is drawn as stated and the joint reports the step',
  },
  {
    id: 'lug_support', article: '§4.15.5', title: 'Support lug / bracket', entry: 'component', status: 'captured',
    kinds: [Kind.LUG_SUPPORT], focus: 'M', specimen: mountedOnCourse(Kind.LUG_SUPPORT, {}, side(1500, 90)),
    parameters: ['support_lug_projection', 'support_lug_height', 'support_lug_gusset_spacing', 'support_lug_gusset_thickness', 'support_lug_base_plate_thickness'],
    ports: ['attach'],
    note: 'Two gussets on a base plate; what is not stated is drawn to the course and refused as assumed',
  },
  {
    id: 'lug_support.pipe_leg', article: '§4.15.5', title: 'Pipe leg on a course', entry: 'component', status: 'captured',
    kinds: [Kind.LUG_SUPPORT], focus: 'M',
    specimen: mountedOnCourse(
      Kind.LUG_SUPPORT,
      { leg_outside_diameter: 219.1, leg_thickness: 8.18, leg_length: 1800, support_lug_height: 600, support_lug_base_plate_thickness: 20 },
      side(300, 45)
    ),
    parameters: [Sym.LEG_OUTSIDE_DIAMETER, Sym.LEG_THICKNESS, Sym.LEG_LENGTH, Sym.SUPPORT_LUG_HEIGHT, Sym.SUPPORT_LUG_BASE_PLATE_THICKNESS],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      '§4.15.5\'s kind is "lug or leg": a lug that states leg_outside_diameter is drawn as a pipe column against the course, welded over support_lug_height and carried down past the course to its base plate. ' +
      'The placement\'s offset is the middle of the weld, so the attachment station IS the placement: the layout measures support_to_discontinuity from that patch to the nearest discontinuity or circumferential seam, ' +
      'as it does for a lug, and §4.15.5.5\'s 1.8·√(D·t) is judged on it. Not wetted, so no corrosion detail applies',
  },

  // §4.18 — heat exchangers
  {
    id: 'tubesheet.u_tube', article: '§4.18.7', title: 'Tubesheet, U-tube', entry: 'component', status: 'captured',
    kinds: [Kind.U_TUBE_TUBESHEET], specimen: exchanger(Kind.U_TUBE_TUBESHEET), focus: 'T',
    parameters: ['thickness', 'flange_outside_diameter', 'tube_pitch', 'tube_outside_diameter', 'tube_thickness', 'tube_limit_radius', 'tube_layout_angle', 'tube_length_outer', 'shell_inside_diameter', 'shell_thickness', 'channel_inside_diameter', 'channel_thickness'],
    ports: ['lower', 'upper'],
    note: "§4.18.6.4.b's equivalent solid plate: the holes are carried as data, not drilled; the tubes are stubs",
  },
  {
    id: 'tubesheet.fixed', article: '§4.18.8', title: 'Tubesheet, fixed', entry: 'component', status: 'captured',
    kinds: [Kind.FIXED_TUBESHEET], specimen: exchanger(Kind.FIXED_TUBESHEET), focus: 'T',
    parameters: ['thickness', 'flange_outside_diameter', 'tube_pitch', 'tube_outside_diameter', 'tube_thickness', 'tube_limit_radius', 'tube_layout_angle', 'tube_length_outer', 'shell_inside_diameter', 'shell_thickness', 'channel_inside_diameter', 'channel_thickness'],
    ports: ['lower', 'upper'],
  },
  {
    id: 'tubesheet.floating', article: '§4.18.9', title: 'Tubesheet, floating', entry: 'component', status: 'captured',
    kinds: [Kind.FLOATING_TUBESHEET_IMMERSED, Kind.FLOATING_TUBESHEET_EXTERNALLY_SEALED, Kind.FLOATING_TUBESHEET_INTERNALLY_SEALED],
    specimen: exchanger(Kind.FLOATING_TUBESHEET_IMMERSED), focus: 'T',
    parameters: ['thickness', 'flange_outside_diameter', 'tube_pitch', 'tube_outside_diameter', 'tube_thickness', 'tube_limit_radius', 'tube_layout_angle', 'tube_length_outer', 'shell_inside_diameter', 'shell_thickness', 'channel_inside_diameter', 'channel_thickness'],
    ports: ['lower', 'upper'],
  },
  {
    id: 'tube', article: '§4.18', title: 'Tube (the bundle, one entry on a pattern)', entry: 'component', status: 'captured',
    kinds: [Kind.TUBE_BUNDLE], focus: 'B', specimen: withBundle(BUNDLE),
    parameters: [Sym.TUBE_PITCH, Sym.TUBE_OUTSIDE_DIAMETER, Sym.TUBE_THICKNESS, Sym.TUBE_LIMIT_RADIUS, Sym.TUBE_LAYOUT_ANGLE, Sym.TUBE_LENGTH_OUTER, Sym.FILLET_WELD_LEG, Sym.GROOVE_WELD_LEG],
    ports: ['tube-end:lower', 'tube-end:upper'],
    constructionDetails: [],
    note:
      'Draft kind. The bundle is the entry, not the tube: see TUBE_MODEL. One tube drawn and repeated on the pattern; each end is one port carrying the pattern. ' +
      'Hosted by the shell for where it stands along the axis only — nothing welds a bundle to its shell, so there is no joint with it. ' +
      'Here the lower end meets nothing, which is a U-tube bundle\'s far end. The tubesheet still draws its own stubs, so with a bundle the last four pitches are drawn twice (the 47 are untouched). ' +
      'A corroded model leaves the tubes nominal and says so: a tube\'s allowance is not the vessel\'s',
  },
  {
    id: 'tube.pass_lanes', article: '§4.18', title: 'Tube bundle with its pass lanes cleared', entry: 'component', status: 'captured',
    // A ribbon: three lanes each way, one through the axis and one 200 mm each side of it.
    kinds: [Kind.TUBE_BUNDLE], focus: 'B', specimen: withBundle({ ...BUNDLE, ...LANES, pass_lane_parallel_count: 3, pass_lane_spacing: 200 }),
    parameters: [
      ...BUNDLE_PARAMETERS,
      Sym.FILLET_WELD_LEG,
      Sym.GROOVE_WELD_LEG,
      Sym.PASS_LANE_WIDTH,
      Sym.PASS_LANE_AZIMUTH,
      Sym.PASS_LANE_COUNT,
      Sym.PASS_LANE_PARALLEL_COUNT,
      Sym.PASS_LANE_SPACING,
    ],
    ports: ['tube-end:lower', 'tube-end:upper'],
    constructionDetails: [],
    note:
      'Draft kind. The bundle with the rows a pass partition plate stands across left out: every tube whose edge would stand nearer the lane\'s line than half pass_lane_width, ' +
      'so the clear gap tube edge to tube edge is at least w_p. pass_lane_count lanes run through the axis, equally spaced from pass_lane_azimuth: one for two passes, two for a four-pass quadrant. ' +
      'A ribbon layout\'s lanes off the axis are pass_lane_parallel_count lanes each way, pass_lane_spacing apart centre to centre and centred on the axis: ' +
      'three put one through the axis and one each side, two leave the axis in the tubes. Lanes nearer than a lane and a tube, or reaching past the outer tube limit, are refused. ' +
      'A tubesheet on the same pattern is drilled for the tubes: its lanes are left undrilled, and its mass and fluid space count the holes it has',
  },
  {
    id: 'segmental_baffles', article: 'Shah & Sekulić §8.5.2', title: 'Single-segmental baffles', entry: 'component', status: 'captured',
    kinds: [Kind.SEGMENTAL_BAFFLES], focus: 'F',
    specimen: vessel(
      [...withBundle({ ...BUNDLE, ...LANES }).components, on('F', Kind.SEGMENTAL_BAFFLES, 'S', BAFFLES)],
      { B: side(1000), F: side(1000, 90) }
    ),
    parameters: BAFFLE_PARAMETERS,
    ports: [],
    constructionDetails: [],
    note:
      'Draft kind: no ASME VIII-2 clause sizes a baffle, and whether it becomes a ComponentType is TRESCA DBR\'s call. The whole set is ONE part, as the bundle is. ' +
      'Each baffle is a disc across the shell\'s bore less shell_baffle_clearance, cut square to its window at baffle_cut_length from the shell\'s inside wall, baffle_thickness thick; ' +
      'the placement azimuth is the way the FIRST window faces and the windows alternate. They stand from the course\'s low end: the first at baffle_inlet_spacing, then every baffle_spacing, ' +
      'the last no nearer the high end than baffle_outlet_spacing; without baffle_count, Eq. (8.126)\'s count rounded down, the baffles that fit. ' +
      'Hosted by the shell for where they stand only: a baffle hangs on the tie rods and is welded to nothing, so it has no port and no joint. ' +
      'Drawn undrilled, as the tubesheet is: tube_baffle_clearance belongs to the bundle a baffle crosses and is carried for the leakage it makes, not drawn. Tie rods and spacers are not drawn',
  },
  {
    id: 'pass_partition_plate', article: '§4.18', title: 'Pass partition plate', entry: 'component', status: 'captured',
    kinds: [Kind.PASS_PARTITION_PLATE], focus: 'P',
    specimen: vessel([...exchanger(Kind.U_TUBE_TUBESHEET).components, on('P', Kind.PASS_PARTITION_PLATE, 'CH', { pass_partition_thickness: 12 })], { P: side(400, 90) }),
    parameters: [Sym.PASS_PARTITION_THICKNESS],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['CH', 'P'], ports: ['wall:P', 'attach'] },
    constructionDetails: CORRODED,
    note:
      'Draft kind. A plate across the channel\'s bore, in the plane through the axis at the placement\'s azimuth, over the channel\'s whole length. ' +
      'ATTACHES: welded to the channel along both edges, 180° apart; seated against the tubesheet in its pass partition groove (pass_partition_groove_depth, the rules\') — gasketed, so that end is a seat and has no port. ' +
      'BOUNDS: the tube-side passes — the channel and the tubesheet\'s tube-side face on either side of it are separate chambers, and it carries the pressure difference between them. ' +
      'Port model gap: a part has one attachment patch, so the second weld line carries no port. Corroded on both faces by the inside allowance',
  },
  {
    id: 'channel', article: '§4.18', title: 'Channel', entry: 'component', status: 'captured',
    kinds: [Kind.CYLINDRICAL_SHELL], specimen: exchanger(Kind.U_TUBE_TUBESHEET), focus: 'CH',
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.COURSE_LENGTH], ports: ['lower', 'upper'],
    note: 'A cylindrical course on the tubesheet\'s tube side; a bonnet or a channel cover is a head or a flat plate on it',
  },

  // §4.19 and the flexible shell element
  {
    id: 'bellows', article: '§4.19', title: 'Bellows expansion joint', entry: 'component', status: 'captured',
    kinds: [Kind.U_SHAPED_BELLOWS_AS_FORMED, Kind.U_SHAPED_BELLOWS_ANNEALED, Kind.U_SHAPED_REINFORCED_BELLOWS_AS_FORMED, Kind.U_SHAPED_REINFORCED_BELLOWS_ANNEALED, Kind.TOROIDAL_BELLOWS],
    specimen: vessel([course('S', 0, { inside_diameter: 1000, thickness: 10, course_length: 800 }), run('B', Kind.U_SHAPED_BELLOWS_AS_FORMED, 1, BELLOWS), course('U', 2, { inside_diameter: 1000, thickness: 10, course_length: 800 })]),
    focus: 'B',
    parameters: [...Object.keys(BELLOWS), Sym.TORUS_RADIUS, Sym.COLLAR_THICKNESS, Sym.COLLAR_LENGTH],
    ports: ['lower', 'upper'],
    note: 'U-shaped, reinforced or not, and toroidal; the plies drawn as one wall of their total thickness',
  },
  {
    id: 'flexible_shell_element', article: '§4.18.12', title: 'Flexible shell element (flanged and flued)', entry: 'component', status: 'captured',
    kinds: [Kind.FLANGED_AND_FLUED_EXPANSION_JOINT],
    specimen: vessel([course('S', 0), run('X', Kind.FLANGED_AND_FLUED_EXPANSION_JOINT, 1, { inside_diameter: 1500, thickness: 16 }), course('U', 2)]),
    focus: 'X', parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS], ports: ['lower', 'upper'],
    note: "The brief's §4.20 flexible shell element is this Division's §4.18.12 flanged-and-flued joint, whose design §4.18.12.1 sends to Part 5. The catalogue carries only D and t, so its tori and plate are drawn to proportions, and said",
  },

  // CODAP 2005 Partie C — the parts it sizes and Part 4 does not. `article` names the CODAP clause.
  {
    id: 'conical_shell.offset_axes', article: 'CODAP C2.3.8', title: 'Conical shell joining two cylinders on offset axes', entry: 'component', status: 'captured',
    kinds: [Kind.CONICAL_SHELL], focus: 'C',
    specimen: vessel([
      run('L', Kind.CYLINDRICAL_SHELL, 0, { inside_diameter: 2000, thickness: 20, course_length: 1000 }),
      run('C', Kind.CONICAL_SHELL, 1, { inside_diameter: 2000, small_end_diameter: 1200, half_apex_angle: 30, thickness: 20, cone_axis_offset: 250 }),
    ]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.SMALL_END_DIAMETER, Sym.HALF_APEX_ANGLE, Sym.THICKNESS, Sym.CONE_AXIS_OFFSET, Sym.KNUCKLE_RADIUS, Sym.FLARE_RADIUS],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['L', 'C'], ports: ['upper', 'lower'] },
    constructionDetails: CORRODED,
    note:
      'Not a kind: a conical_shell stating cone_axis_offset, δ, which is how the rules engine carries C2.3.8 (CodeSymbol.CONE_AXIS_OFFSET). Unstated or zero it is the symmetric cone. ' +
      'α is the SYMMETRIC generatrix\'s, read as the engine reads it: L = (D − D_s)/(2·tan α), and the sides go to α_max = atan(((D − D_s)/2 + δ)/L) and its counterpart, α_max being what C2.3.8.2 runs C2.3.5 to C2.3.7 at. ' +
      'Lofted as conical_shell.eccentric is, the offset drawn towards +X since nothing carries its direction; the course above the small end still meets the stacking limit that entry records',
  },
  {
    id: 'flat_head.relief_groove', article: 'CODAP C3.2.6', title: 'Flat head with a relief groove', entry: 'component', status: 'captured',
    kinds: [Kind.FLAT_HEAD], focus: 'F',
    specimen: vessel([
      course('S', 0),
      run('F', Kind.FLAT_HEAD, 1, { inside_diameter: 1500, thickness: 60, relief_groove_radius: 10, groove_remaining_thickness: 40 }),
    ]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.RELIEF_GROOVE_RADIUS, Sym.GROOVE_REMAINING_THICKNESS],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['S', 'F'], ports: ['upper', 'lower'] },
    constructionDetails: [],
    note:
      'Figure C3.2.6: a plate e_f thick on a spigot as thick as the shell, butt-welded to it, the groove cut into the pressure face flush with the bore and leaving e_r under it. ' +
      'A FLAT_HEAD with two more symbols rather than a kind: what changes is the corner, and C3.2.4 and C3.2.5 are the same head with other corners. The spigot\'s length is undimensioned and drawn e_s',
  },
  {
    id: 'lifting_lug.longitudinal', article: 'CODAP C9.6', title: 'Lifting lug along the axis, on a pad', entry: 'component', status: 'captured',
    kinds: [Kind.LIFTING_LUG], focus: 'M',
    specimen: mountedOnCourse(Kind.LIFTING_LUG, {
      lifting_lug_base_length: 500, lifting_lug_hole_height: 260, lifting_lug_hole_offset: 50, lifting_lug_hole_diameter: 90, lifting_lug_thickness: 40,
      lifting_lug_top_radius: 100, lifting_lug_orientation: 0, pad_thickness: 20, lifting_lug_pad_length: 640, lifting_lug_pad_width: 240,
    }, side(1000, 0)),
    parameters: [
      Sym.LIFTING_LUG_BASE_LENGTH, Sym.LIFTING_LUG_HOLE_HEIGHT, Sym.LIFTING_LUG_HOLE_OFFSET, Sym.LIFTING_LUG_HOLE_DIAMETER, Sym.LIFTING_LUG_THICKNESS,
      Sym.LIFTING_LUG_TOP_RADIUS, Sym.LIFTING_LUG_ORIENTATION, Sym.PAD_THICKNESS, Sym.LIFTING_LUG_PAD_LENGTH, Sym.LIFTING_LUG_PAD_WIDTH,
    ],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Part 4 sizes no lifting lug; CODAP C9.6 does. Figure C9.6.2.4-1 in the Code\'s letters — b_1, a_1, a_2, and the pad b_3 by b_2 by e_2 (pad_thickness). ' +
      'The plate\'s sides run straight from the ends of b_1 to touch the metal round the hole, whose radius no rule reads. Its plane holds the axis, which no extrusion reaches, so it is drawn revolved and cut to a slab',
  },
  {
    id: 'lifting_lug.circumferential', article: 'CODAP C9.6', title: 'Lifting lug round the axis', entry: 'component', status: 'captured',
    kinds: [Kind.LIFTING_LUG], focus: 'M',
    specimen: mountedOnCourse(Kind.LIFTING_LUG, {
      lifting_lug_base_length: 500, lifting_lug_hole_height: 260, lifting_lug_hole_diameter: 90, lifting_lug_thickness: 40, lifting_lug_orientation: 90,
    }, side(1000, 270)),
    parameters: [
      Sym.LIFTING_LUG_BASE_LENGTH, Sym.LIFTING_LUG_HOLE_HEIGHT, Sym.LIFTING_LUG_HOLE_OFFSET, Sym.LIFTING_LUG_HOLE_DIAMETER, Sym.LIFTING_LUG_THICKNESS,
      Sym.LIFTING_LUG_TOP_RADIUS, Sym.LIFTING_LUG_ORIENTATION, Sym.PAD_THICKNESS,
    ],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note: 'Figure C9.6.2.4-2, with no pad: the plate square to the axis, extruded along it and cut to the shell\'s circle so its base follows it',
  },
  {
    id: 'ring_support.cradle', article: 'EN 13445-3 §16.9', title: 'Support ring on a cradle', entry: 'component', status: 'captured',
    kinds: [Kind.RING_SUPPORT], focus: 'M',
    specimen: mountedOnCourse(Kind.RING_SUPPORT, {
      support_ring_height: 120, support_ring_web_thickness: 20, support_opening_angle: 120, support_ring_external: 1, support_height: 600, support_post_width: 120,
      support_lug_base_plate_thickness: 20,
    }, side(1000, 0)),
    parameters: [RING_SUPPORT_SECTION, Sym.SUPPORT_HEIGHT, Sym.SUPPORT_POST_WIDTH, Sym.SUPPORT_LUG_BASE_PLATE_THICKNESS].flat(),
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'The engine\'s RING_SUPPORT (§16.9, CODAP C9.3.3), on its symbols: a flat bar h1a high radially by e1a thick, and two posts at ±δ/2 from the bottom on one base (Figure C9.3.3.1.7-2). ' +
      'A_R, h_G, R_R and t_ring are the bar drawn (t·h, h/2, R_o + h/2, t); stated under either code\'s name, they must agree with it. The tee and the channel are their own entries. ' +
      'The engine reads its ring flags as SWITCHES — stated is yes, whatever the value — so ring_on_two_hinges, support_ring_two_point, support_ring_channel and support_ring_external are stated as 1 or not at all; ' +
      'an unstated side is drawn outside and noted, the engine reading it as inside. Past δ = 180° the supports bear above the ring\'s middle and are refused as not built',
  },
  {
    id: 'ring_support.tee', article: 'CODAP C9.A5.4', title: 'Support ring, tee section', entry: 'component', status: 'captured',
    kinds: [Kind.RING_SUPPORT], focus: 'M',
    specimen: mountedOnCourse(Kind.RING_SUPPORT, {
      support_ring_height: 160, support_ring_web_thickness: 16, support_ring_flange_width: 120, support_ring_flange_thickness: 20,
      support_opening_angle: 120, support_ring_external: 1, support_height: 600, support_post_width: 140, support_lug_base_plate_thickness: 20,
    }, side(1000, 0)),
    parameters: [RING_SUPPORT_SECTION, Sym.SUPPORT_HEIGHT, Sym.SUPPORT_POST_WIDTH, Sym.SUPPORT_LUG_BASE_PLATE_THICKNESS].flat(),
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Figure C9.A5.4-1: a web e1a against the shell, a flange b2a × e2a at the far side, revolved. A_R = (h − e2a)·e1a + b2a·e2a and h_G from the shell by Eq. (C9.A5.4-1) read with e1a, the engine\'s reading; ' +
      'a stated A_R or h_G must be the section drawn',
  },
  {
    id: 'ring_support.channel', article: 'CODAP C9.A5.5', title: 'Support ring, channel section', entry: 'component', status: 'captured',
    kinds: [Kind.RING_SUPPORT], focus: 'M',
    specimen: mountedOnCourse(Kind.RING_SUPPORT, {
      support_ring_height: 160, support_ring_web_thickness: 12, support_ring_flange_width: 120, support_ring_flange_thickness: 16, support_ring_channel: 1,
      support_opening_angle: 120, support_ring_external: 1, support_height: 600, support_post_width: 140, support_lug_base_plate_thickness: 20,
    }, side(1000, 0)),
    parameters: [RING_SUPPORT_SECTION, Sym.SUPPORT_HEIGHT, Sym.SUPPORT_POST_WIDTH, Sym.SUPPORT_LUG_BASE_PLATE_THICKNESS].flat(),
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Figure C9.A5.5-1: two webs e1a at the flange\'s edges and the flange b2a × e2a away from the shell, a U opening onto it. Eq. (C9.A5.5-1) is read from the shell, as the engine reads it (its print is the far side); ' +
      'the footprint on the shell is the flange\'s width',
  },
  {
    id: 'ring_support.two_links', article: 'EN 13445-3 §16.9', title: 'Support ring on two hinges', entry: 'component', status: 'captured',
    kinds: [Kind.RING_SUPPORT], focus: 'M',
    specimen: mountedOnCourse(Kind.RING_SUPPORT, {
      support_ring_height: 120, support_ring_web_thickness: 20, support_opening_angle: 90, ring_on_two_hinges: 1, support_ring_external: 1, support_height: 800,
      support_post_width: 100, support_lug_base_plate_thickness: 20,
    }, side(1000, 0)),
    parameters: [RING_SUPPORT_SECTION, Sym.SUPPORT_HEIGHT, Sym.SUPPORT_POST_WIDTH, Sym.SUPPORT_LUG_BASE_PLATE_THICKNESS].flat(),
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note: 'Figure C9.3.3.1.7-3: the same ring on two hinges (§16.9) — held at two points, C9.3.3.6\'s case — each post on its own base. ring_on_two_hinges and support_ring_two_point are one fact, each a switch stated as 1',
  },
  {
    id: 'linear_support_member', article: 'RCC-M H3232', title: 'Linear support member', entry: 'component', status: 'captured',
    kinds: [Kind.LINEAR_SUPPORT_MEMBER], focus: 'M',
    specimen: mountedOnCourse(
      Kind.LINEAR_SUPPORT_MEMBER,
      { member_area: 6400, member_length: 1500, member_inclination: 15 },
      side(400, 45)
    ),
    // r_x and r_y are required by the engine but read by no drawing, so the specimen leaves them out.
    parameters: [Sym.MEMBER_AREA, Sym.MEMBER_LENGTH, Sym.MEMBER_PROFILE, Sym.MEMBER_INCLINATION],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'The engine\'s LINEAR_SUPPORT_MEMBER, on its symbols. Annexe ZVI checks the member on its section PROPERTIES, so the drawing is what A and l fix: a square bar of side √A, ' +
      'its top at the placement against the shell, hanging member_length down and swung outward by member_inclination. member_profile other than 0 is noted as not built; r_x and r_y are the engine\'s, not the drawing\'s, ' +
      'so the specimen leaves them out (an 80 mm square\'s own would be √A/√12 = 23.1 mm)',
  },
  {
    id: 'leg_support', article: 'EN 13445-3 16.11 · CODAP C9.5', title: 'Legs under a dished head', entry: 'component', status: 'captured',
    kinds: [Kind.LEG_SUPPORT], focus: 'M',
    specimen: vessel(
      [
        run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL),
        course('S', 1),
        on('M', Kind.LEG_SUPPORT, 'H', { leg_outside_diameter: 168.3, leg_connection_diameter: 900, leg_count: 3 }),
      ],
      { M: crown(450, 45) }
    ),
    parameters: [Sym.LEG_OUTSIDE_DIAMETER, Sym.LEG_CONNECTION_DIAMETER, Sym.LEG_COUNT],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'The whole set is ONE part, as both clauses size it: leg_count pipes on the circle leg_connection_diameter (d_4), equally spaced from the placement\'s azimuth, each parallel to the axis with its end cut to the head\'s outside as a skirt on a head is. ' +
      'Both clauses size the HEAD, not the leg, so the kind carries no wall or length: they are drawn to proportions of d_2 and noted, and a stated leg_thickness or leg_length is read. ' +
      'C9.5.2.4 keeps legs within 0.4·D_i of the axis on an ellipsoidal head; the drawing does not enforce that, the rule does. A pad (d_3) and a lean (β) are drawn when stated: leg_support.padded',
  },
  {
    id: 'leg_support.padded', article: 'EN 13445-3 16.11 · CODAP C9.5', title: 'Legs on pads under a dished head, leaning out', entry: 'component', status: 'captured',
    kinds: [Kind.LEG_SUPPORT], focus: 'M',
    specimen: vessel(
      [
        run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL),
        course('S', 1),
        on('M', Kind.LEG_SUPPORT, 'H', {
          leg_outside_diameter: 168.3,
          leg_connection_diameter: 900,
          leg_count: 4,
          leg_pad_diameter: 280,
          pad_thickness: 10,
          leg_inclination: 8,
          leg_length: 1200,
          leg_thickness: 7.11,
        }),
      ],
      { M: crown(450, 45) }
    ),
    parameters: [Sym.LEG_OUTSIDE_DIAMETER, Sym.LEG_CONNECTION_DIAMETER, Sym.LEG_COUNT, Sym.LEG_PAD_DIAMETER, Sym.PAD_THICKNESS, Sym.LEG_INCLINATION, Sym.LEG_LENGTH, Sym.LEG_THICKNESS],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Each leg stands on a reinforcing pad d_3 across: the head\'s own outside, pad_thickness proud of it, drawn as chords of the head\'s meridian lifted by their sag (a few hundredths of a millimetre). ' +
      'The lean β swings each foot outwards about the point where the leg\'s axis meets the head, so the set still meets it on d_4; leg_length runs along the leg and the base plate stays level',
  },

  // ---------------------------------------------------------------- EN 13445-3 parts Part 4 does not size
  {
    id: 'flat_head.knuckled_rim', article: 'EN 13445-3 §10.4.3', title: 'Flat end with a knuckled rim', entry: 'component', status: 'captured',
    kinds: [Kind.FLAT_HEAD], focus: 'F',
    specimen: vessel([
      course('S', 0, { inside_diameter: 1500, thickness: 30, course_length: 2000 }),
      run('F', Kind.FLAT_HEAD, 1, { inside_diameter: 1500, thickness: 30, knuckle_radius: 60, straight_flange_length: 50 }),
    ]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.KNUCKLE_RADIUS, Sym.STRAIGHT_FLANGE_LENGTH],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['S', 'F'], ports: ['upper', 'lower'] },
    constructionDetails: [],
    note:
      'Figure 10.4-1 a): a plate turned down through a knuckle onto a straight flange — a torispherical head whose crown radius has gone to infinity, and drawn as one. ' +
      'A FLAT_HEAD stating knuckle_radius rather than a kind, as the relief groove is: what changes is the corner. §10.4.2.2 a)\'s r ≥ e_s and r ≥ 1.3·e_af are refusals. ' +
      'The plate is drawn as thick as its knuckle, which §10.4.3 allows (e ≥ e_af); a thicker plate is not drawn',
  },
  {
    id: 'flat_head.radial_stiffeners', article: 'EN 13445-3 §21', title: 'Flat end with radial stiffeners, welded', entry: 'component', status: 'captured',
    kinds: [Kind.FLAT_HEAD], focus: 'F',
    specimen: vessel([
      course('S', 0),
      run('F', Kind.FLAT_HEAD, 1, {
        inside_diameter: 1500, thickness: 40, radial_stiffener_count: 8, radial_stiffener_height: 200, radial_stiffener_thickness: 20,
        central_ring_diameter: 300, central_ring_thickness: 25, plate_outside_diameter: 1600,
      }),
    ]),
    parameters: [
      Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.RADIAL_STIFFENER_COUNT, Sym.RADIAL_STIFFENER_HEIGHT, Sym.RADIAL_STIFFENER_THICKNESS,
      Sym.CENTRAL_RING_DIAMETER, Sym.CENTRAL_RING_THICKNESS, Sym.PLATE_OUTSIDE_DIAMETER,
    ],
    ports: ['lower'],
    joint: { kind: 'butt_weld', between: ['S', 'F'], ports: ['upper', 'lower'] },
    constructionDetails: [],
    note:
      'Part 4 has no stiffened flat end. Figure 21.2-1 a): n_V ribs h by e_R on the outer face, welded to a central ring d_1 by e_C, the plate overhanging the shell to d_4. ' +
      'The ribs are chamfered at their outer ends over 0.6·h, which §21.1 allows and does not dimension; their welds (§21.7) are not drawn. Without e_C the centre is a solid core. ' +
      'Figure 21.2-2\'s plate set inside a shell that runs past it is not drawn',
  },
  {
    id: 'flat_head.radial_stiffeners_bolted', article: 'EN 13445-3 §21', title: 'Flat end with radial stiffeners, bolted', entry: 'component', status: 'captured',
    kinds: [Kind.FLAT_HEAD, Kind.INTEGRAL_FLANGE], focus: 'F',
    specimen: vessel([
      course('S', 0),
      run('G', Kind.INTEGRAL_FLANGE, 1, { flange_bore: 1500, flange_outside_diameter: 1800, thickness: 90, hub_small_end_thickness: 16, hub_large_end_thickness: 30, hub_length: 80 }),
      run('F', Kind.FLAT_HEAD, 2, {
        inside_diameter: 1500, thickness: 60, radial_stiffener_count: 6, radial_stiffener_height: 150, radial_stiffener_thickness: 16,
        central_ring_diameter: 200, plate_outside_diameter: 1800,
      }),
    ]),
    parameters: [
      Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.RADIAL_STIFFENER_COUNT, Sym.RADIAL_STIFFENER_HEIGHT, Sym.RADIAL_STIFFENER_THICKNESS,
      Sym.CENTRAL_RING_DIAMETER, Sym.PLATE_OUTSIDE_DIAMETER,
    ],
    ports: ['lower'],
    constructionDetails: [],
    note:
      'Figures 21.2-3 and 21.2-4: the same plate bolted to a flange, d_4 its outside diameter and the ribs running out to it; a solid core at the middle (no e_C). ' +
      'Whether the joint adds a bending moment at the rim (§21.5) or not (§21.4) is the rule\'s question, not the drawing\'s; the bolts and gasket are not drawn, as on flat_head.bolted',
  },
  {
    id: 'flat_head.annular', article: 'EN 13445-3 §10.7.3', title: 'Annular flat end', entry: 'component', status: 'captured',
    kinds: [Kind.FLAT_HEAD, Kind.CYLINDRICAL_SHELL], focus: 'F',
    specimen: vessel([
      course('S', 0),
      run('F', Kind.FLAT_HEAD, 1, { inside_diameter: 1500, thickness: 40, annulus_inside_diameter: 800 }),
      course('I', 2, { inside_diameter: 800, thickness: 12, course_length: 1000 }),
    ]),
    parameters: [Sym.INSIDE_DIAMETER, Sym.THICKNESS, Sym.ANNULUS_INSIDE_DIAMETER],
    ports: ['lower', 'upper'],
    joint: { kind: 'butt_weld', between: ['F', 'I'], ports: ['upper', 'lower'] },
    constructionDetails: [],
    note:
      'A plate between two concentric shells, D_X the outer one\'s bore and D_Y its own, which §10.7.3 sizes as a rectangular plate of width (D_X − D_Y)/2 supported on both edges — so both edges are ports. ' +
      'The inner course stands on the plate\'s outer face, its bore flush with the plate\'s; an inner shell passing through the plate is not drawn. No nozzle can be hosted on it yet',
  },
  {
    id: 'skirt_support.base_plate', article: 'EN 13445-3 §16.12.5', title: 'Skirt on a plain base plate (Type 1)', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: skirtWithBase({ skirt_base_type: 1 }),
    parameters: [...SKIRT, ...BASE],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Part 4 sizes a skirt and stops at its foot. Figure 16.12-7: a base plate b_1 wide reaching b_2 past the skirt, e_4 thick, drilled for n_B bolts d_B0 at b_3 from the skirt. ' +
      'The holes are drawn at the bolt\'s diameter, the bolts, nuts and grout are not',
  },
  {
    id: 'skirt_support.base_gussets', article: 'EN 13445-3 §16.12.5', title: 'Skirt base with gussets (Type 2)', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: skirtWithBase({ skirt_base_type: 2, base_gusset_height: 250, base_gusset_thickness: 16 }),
    parameters: [...SKIRT, ...BASE, Sym.BASE_GUSSET_HEIGHT, Sym.BASE_GUSSET_THICKNESS, Sym.BASE_GUSSET_SPACING],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note: 'Figure 16.12-8 Version A: one gusset h_1 by e_7 midway between bolts. Stating b_6 gives Version B, a pair flanking each bolt',
  },
  {
    id: 'skirt_support.base_chairs', article: 'EN 13445-3 §16.12.5', title: 'Skirt base with chairs (Type 3)', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: skirtWithBase({
      skirt_base_type: 3, anchor_bolt_count: 8, base_gusset_height: 300, base_gusset_thickness: 16, base_gusset_spacing: 100,
      top_plate_width: 120, top_plate_length: 160, top_plate_thickness: 25,
    }),
    parameters: [...SKIRT, ...BASE, Sym.BASE_GUSSET_HEIGHT, Sym.BASE_GUSSET_THICKNESS, Sym.BASE_GUSSET_SPACING, Sym.TOP_PLATE_WIDTH, Sym.TOP_PLATE_LENGTH, Sym.TOP_PLATE_THICKNESS],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note: 'Figure 16.12-9: at each bolt a chair — two support plates b_6 apart under a top plate b_4 by b_5 by e_5, drilled for the bolt; h_1 is the whole assembly, base plate to top plate',
  },
  {
    id: 'skirt_support.base_top_ring', article: 'EN 13445-3 §16.12.5', title: 'Skirt base with a top ring (Type 4)', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: skirtWithBase({
      skirt_base_type: 4, base_gusset_height: 300, base_gusset_thickness: 16, base_gusset_spacing: 100, top_plate_width: 120, top_plate_thickness: 25,
    }),
    parameters: [...SKIRT, ...BASE, Sym.BASE_GUSSET_HEIGHT, Sym.BASE_GUSSET_THICKNESS, Sym.BASE_GUSSET_SPACING, Sym.TOP_PLATE_WIDTH, Sym.TOP_PLATE_THICKNESS],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note: 'Figure 16.12-10 Version B: a continuous top ring b_5 by e_5 on support plates b_6 apart either side of each bolt',
  },
  {
    id: 'skirt_support.ring_hung', article: 'EN 13445-3 §16.12.3', title: 'Skirt hung from a support ring (Geometry A)', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: vessel(
      [run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL), course('S', 1), on('M', Kind.SKIRT_SUPPORT, 'S', { inside_diameter: 1600, thickness: 12, course_length: 1200, skirt_ring_height: 150 })],
      { M: side(500) }
    ),
    parameters: [...SKIRT, Sym.SKIRT_RING_HEIGHT],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Figure 16.12-1: the skirt stands off the shell under a ring h high welded to it, the vessel\'s weight passing through the ring rather than a knuckle. ' +
      'The ring is drawn as a plain rectangle and the skirt under it; the downstand the figure forges for the skirt\'s butt weld is not drawn',
  },
  {
    id: 'skirt_support.lapped', article: 'EN 13445-3 §16.12.3', title: 'Skirt lapped over the shell (Geometry C)', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: vessel(
      [run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL), course('S', 1), on('M', Kind.SKIRT_SUPPORT, 'S', { inside_diameter: 1532, thickness: 12, course_length: 1200 })],
      { M: side(300) }
    ),
    parameters: SKIRT,
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Figure 16.12-3: not a new drawing — a course-hosted skirt whose bore is the course\'s outside is lapped over it, and now says so. Its top fillet weld is not drawn. ' +
      'Geometry B, the skirt on the knuckle, is skirt_support itself',
  },
  {
    id: 'skirt_support.access_openings', article: 'EN 13445-3 §16.12.4', title: 'Skirt with access openings', entry: 'component', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT], focus: 'M',
    specimen: skirtWithBase({ skirt_opening_diameter: 500, skirt_opening_count: 2, skirt_opening_elevation: 600 }, false),
    parameters: [...SKIRT, Sym.SKIRT_OPENING_DIAMETER, Sym.SKIRT_OPENING_COUNT, Sym.SKIRT_OPENING_ELEVATION],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Figures 16.12-5 and -6: one opening, or two facing each other, at an elevation from the skirt\'s base, which §16.12.4 deducts from the skirt\'s section. ' +
      'Drawn as plain holes at the placement\'s azimuth; a frame or sleeve round them is not drawn',
  },
  {
    id: 'vertical_support_ring.integral', article: 'EN 13445-3 §16.13', title: 'Support ring welded to a vertical vessel', entry: 'component', status: 'captured',
    kinds: [Kind.VERTICAL_SUPPORT_RING], focus: 'M',
    specimen: mountedOnCourse(Kind.VERTICAL_SUPPORT_RING, {
      vertical_ring_profile: 2, vertical_ring_width: 200, support_ring_height: 250,
      vertical_ring_inside_diameter: 1532, vertical_ring_outside_diameter: 1932, vertical_ring_load_diameter: 1516, vertical_ring_reaction_diameter: 1800,
      vertical_ring_web_thickness: 16, vertical_ring_flange_thickness: 16, vertical_ring_second_web_thickness: 16, vertical_ring_support_count: 4,
      support_height: 600, support_post_width: 120,
    }, side(1200)),
    parameters: [...VERTICAL_RING, Sym.VERTICAL_RING_WEB_THICKNESS, Sym.VERTICAL_RING_FLANGE_THICKNESS, Sym.VERTICAL_RING_SECOND_WEB_THICKNESS],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'The engine\'s VERTICAL_SUPPORT_RING (not its RING_SUPPORT, §16.9\'s ring under a horizontal vessel). Figure 16.13-1 a): a box from d_3 — the shell\'s outside diameter — to d_4, h high, ' +
      'welded to the shell, on n_s supports; b must agree with (d_4 − d_3)/2. Table 16.13-2\'s solid (1), box (2), channel (3) and angle (4) profiles are drawn, a channel or an angle opening towards the shell. ' +
      'e_3, e_4 and e_5 are the flanges, the web against the vessel and a box\'s outer web; e_3 and e_5 default to e_4. The supports are posts centred on the reaction circle d_7: §16.13 reads only the forces F_S they react. ' +
      'Without n_s the ring is supported uniformly all round and no support is drawn. Fixed inside (vertical_ring_fixed_inside), d_4 is the bore and the ring is drawn in it. d_6, the load circle, is checked to lie on the wall\'s way down to the ring, not drawn',
  },
  {
    id: 'vertical_support_ring.independent', article: 'EN 13445-3 §16.13', title: 'Independent support ring', entry: 'component', status: 'captured',
    kinds: [Kind.VERTICAL_SUPPORT_RING], focus: 'M',
    specimen: mountedOnCourse(Kind.VERTICAL_SUPPORT_RING, {
      vertical_ring_profile: 3, vertical_ring_width: 200, support_ring_height: 250,
      vertical_ring_inside_diameter: 1538, vertical_ring_outside_diameter: 1938, vertical_ring_load_diameter: 1516, vertical_ring_reaction_diameter: 1838,
      vertical_ring_web_thickness: 16, vertical_ring_flange_thickness: 16, vertical_ring_support_count: 8, vertical_ring_independent: 1,
      support_height: 600, support_post_width: 120,
    }, side(1200)),
    parameters: [...VERTICAL_RING, Sym.VERTICAL_RING_WEB_THICKNESS, Sym.VERTICAL_RING_FLANGE_THICKNESS],
    ports: ['attach'],
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
    constructionDetails: [],
    note:
      'Figure 16.13-1 b): a channel, its web against the vessel, loose round the shell — the gap is what d_3 leaves, 3 mm here — resting on a bearing ring e_4 thick welded under it, the only metal joined to the shell. ' +
      '§16.13.4 d) forbids a flexible layer between the two rings; none is drawn. Any profile may be independent, as the engine reads it; a solid ring has no web, so its bearing ring is drawn a tenth of h thick and said',
  },

  // ---------------------------------------------------------------- joints
  {
    id: 'head_to_shell', article: '§4.3', title: 'Head to shell', entry: 'joint', status: 'captured', meshing: 'head_to_shell',
    kinds: [Kind.ELLIPSOIDAL_HEAD, Kind.CYLINDRICAL_SHELL],
    specimen: vessel([run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL), course('S', 1)]),
    joint: { kind: 'butt_weld', between: ['H', 'S'], ports: ['lower', 'lower'] },
  },
  {
    id: 'shell_to_shell.equal', article: '§6.1.6', title: 'Shell to shell, butt, equal thickness', entry: 'joint', status: 'captured',
    kinds: [Kind.CYLINDRICAL_SHELL], specimen: vessel([course('S', 0), course('U', 1)]),
    joint: { kind: 'butt_weld', between: ['S', 'U'], ports: ['upper', 'lower'] },
  },
  {
    id: 'shell_to_shell.unequal', article: '§6.1.6.2', title: 'Shell to shell, butt, unequal thickness', entry: 'joint', status: 'captured',
    kinds: [Kind.CYLINDRICAL_SHELL],
    specimen: vessel([course('S', 0), course('U', 1, { inside_diameter: 1500, thickness: 24, course_length: 2000 })], {}, { joints: { 'S~U': { taperRatio: 4 } } }),
    joint: { kind: 'butt_weld', between: ['S', 'U'], ports: ['upper', 'lower'] },
    note: 'The thicker wall faired at the joint\'s taper ratio, 3:1 to 10:1 (3:1 unstated)',
  },
  {
    id: 'cone_to_cylinder.large_end', article: '§4.3.11, §4.3.12', title: 'Cone to cylinder, large end', entry: 'joint', status: 'captured',
    kinds: [Kind.CONICAL_SHELL, Kind.CYLINDRICAL_SHELL], specimen: transition({ knuckle_radius: 200, flare_radius: 100 }),
    joint: { kind: 'butt_weld', between: ['L', 'C'], ports: ['upper', 'lower'] },
    note: 'Knuckled, square on the bore. Sharp (§4.3.11) the ports match only on one mean radius: see conical_transition.no_knuckle',
  },
  {
    id: 'cone_to_cylinder.small_end', article: '§4.3.11, §4.3.12', title: 'Cone to cylinder, small end', entry: 'joint', status: 'captured',
    kinds: [Kind.CONICAL_SHELL, Kind.CYLINDRICAL_SHELL], specimen: transition({ knuckle_radius: 200, flare_radius: 100 }),
    joint: { kind: 'butt_weld', between: ['C', 'U'], ports: ['upper', 'lower'] },
    note: 'Flared, square on the bore. A cone thicker than its small-end cylinder cannot be faired: no straight flange',
  },
  {
    id: 'nozzle_to_shell.radial', article: '§4.5.5', title: 'Nozzle to shell, radial', entry: 'joint', status: 'captured', meshing: 'radial_nozzle',
    kinds: [Kind.RADIAL_NOZZLE, Kind.CYLINDRICAL_SHELL], specimen: mountedOnCourse(Kind.RADIAL_NOZZLE, NECK),
    joint: { kind: 'set_in_nozzle', between: ['S', 'M'], ports: ['opening:M', 'neck:host-end'] },
  },
  {
    id: 'nozzle_to_head', article: '§4.5.10', title: 'Nozzle to head', entry: 'joint', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE, Kind.ELLIPSOIDAL_HEAD],
    specimen: vessel([course('S', 0), run('H', Kind.ELLIPSOIDAL_HEAD, 1, ELLIPSOIDAL), on('M', Kind.RADIAL_NOZZLE, 'H', NECK)], { M: crown(0) }),
    joint: { kind: 'set_in_nozzle', between: ['H', 'M'], ports: ['opening:M', 'neck:host-end'] },
  },
  {
    id: 'nozzle_to_cone', article: '§4.5.8, §4.5.9', title: 'Nozzle to cone', entry: 'joint', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE, Kind.CONICAL_SHELL],
    specimen: vessel([run('C', Kind.CONICAL_SHELL, 0, TRANSITION), on('M', Kind.RADIAL_NOZZLE, 'C', NECK)], { M: side(350) }),
    joint: { kind: 'set_in_nozzle', between: ['C', 'M'], ports: ['opening:M', 'neck:host-end'] },
  },
  {
    id: 'pad_to_shell', article: '§4.5.5', title: 'Pad to shell', entry: 'joint', status: 'captured',
    kinds: [Kind.RADIAL_NOZZLE, Kind.CYLINDRICAL_SHELL], specimen: mountedOnCourse(Kind.RADIAL_NOZZLE, { ...NECK, pad_width: 100, pad_thickness: 12 }),
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['pad:M', 'pad'] },
  },
  {
    id: 'tubesheet_to_shell', article: '§4.18.8', title: 'Tubesheet to shell', entry: 'joint', status: 'captured',
    kinds: [Kind.U_TUBE_TUBESHEET, Kind.CYLINDRICAL_SHELL], specimen: exchanger(Kind.U_TUBE_TUBESHEET),
    joint: { kind: 'butt_weld', between: ['S', 'T'], ports: ['upper', 'lower'] },
    note: "Integral, on the shell's annulus (Figure 4.18.4 a); a gasketed side states G and the face instead",
  },
  {
    id: 'tubesheet_to_channel', article: '§4.18.8', title: 'Tubesheet to channel', entry: 'joint', status: 'captured',
    kinds: [Kind.U_TUBE_TUBESHEET, Kind.CYLINDRICAL_SHELL], specimen: exchanger(Kind.U_TUBE_TUBESHEET),
    joint: { kind: 'butt_weld', between: ['T', 'CH'], ports: ['upper', 'lower'] },
  },
  {
    id: 'tube_to_tubesheet', article: '§4.18.10', title: 'Tube to tubesheet', entry: 'joint', status: 'captured',
    kinds: [Kind.TUBE_BUNDLE, Kind.U_TUBE_TUBESHEET], specimen: withBundle({ ...BUNDLE, fillet_weld_leg: 3 }),
    joint: { kind: 'tube_to_tubesheet', between: ['T', 'B'], ports: ['tube-holes:B', 'tube-end:upper'] },
    constructionDetails: [],
    note:
      'One joint per tubesheet face a bundle\'s end meets, standing for every tube: multiplicity = the tube count. The bundle\'s pattern and the plate\'s are held to each other, a difference being a mismatch. ' +
      'COVERS a strength-welded joint, told apart by the legs stated — fillet_weld_leg, groove_weld_leg or both — with an expansion beside the weld allowed and not drawn (the holes are not drilled, §4.18.6.4.b). ' +
      'REFUSES an expanded-only or seal-welded joint (no leg stated): §4.18.10.2.c gives its allowable load to Annex 4.C\'s qualification tests, which no geometry carries. The weld is not drawn and its sizing stays the rules engine\'s (§4.18.10.5)',
  },
  {
    id: 'saddle_to_shell', article: '§4.15.3', title: 'Saddle to shell', entry: 'joint', status: 'captured',
    kinds: [Kind.SADDLE_SUPPORT, Kind.CYLINDRICAL_SHELL], specimen: mountedOnCourse(Kind.SADDLE_SUPPORT, { saddle_angle: 120, saddle_width: 200 }, side(500, 180)),
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
  },
  {
    id: 'skirt_to_head', article: '§4.15.4', title: 'Skirt to head', entry: 'joint', status: 'captured',
    kinds: [Kind.SKIRT_SUPPORT, Kind.ELLIPSOIDAL_HEAD],
    specimen: vessel([run('H', Kind.ELLIPSOIDAL_HEAD, 0, ELLIPSOIDAL), course('S', 1), on('M', Kind.SKIRT_SUPPORT, 'H', { inside_diameter: 1490, thickness: 12, course_length: 1000 })], { M: crown(0) }),
    joint: { kind: 'fillet_attachment', between: ['H', 'M'], ports: ['wall:M', 'attach'] },
  },
  {
    id: 'lug_to_shell', article: '§4.15.5', title: 'Lug to shell', entry: 'joint', status: 'captured',
    kinds: [Kind.LUG_SUPPORT, Kind.CYLINDRICAL_SHELL], specimen: mountedOnCourse(Kind.LUG_SUPPORT, {}, side(1500, 90)),
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
  },
  {
    id: 'jacket_to_shell', article: '§4.11', title: 'Jacket to shell', entry: 'joint', status: 'captured',
    kinds: [Kind.HALF_PIPE_JACKET, Kind.JACKET_CLOSURE, Kind.CYLINDRICAL_SHELL],
    specimen: halfPipe,
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
  },
  {
    id: 'stiffener_to_shell', article: '§4.4.5.2', title: 'Stiffener to shell', entry: 'joint', status: 'captured',
    kinds: [Kind.STIFFENING_RING, Kind.CYLINDRICAL_SHELL], specimen: mountedOnCourse(Kind.STIFFENING_RING, { ring_height: 100, ring_thickness: 12 }),
    joint: { kind: 'fillet_attachment', between: ['S', 'M'], ports: ['wall:M', 'attach'] },
  },
];

/** Declared out of this pass by the brief, and why: carried so the list says what it leaves out. */
export const OUT_OF_SCOPE = [
  {
    article: '§4.12',
    title: 'Non-circular vessels (rectangular, obround, octagonal)',
    reason: 'out of scope, declared and kept — see DECLARATIONS: the kernel draws the bodies, but with no ports a body is not an entry',
  },
  { article: '§4.13', title: 'Layered vessels', reason: 'out of scope, declared' },
  { article: '§4.16', title: 'Flanged joints', reason: 'rules engine only: PTB-3 E5.2.1 models the neck to the flange face and applies the thrust there' },
  { article: '§4.17', title: 'Clamped connections', reason: 'rules engine only' },
  {
    article: '§4.18.10',
    title: 'Tube-to-tubesheet weld sizing',
    reason: 'rules engine only (§4.18.10.5): the JOINT is drawn since wave 1b — see tube_to_tubesheet — and its weld is carried, not drawn',
  },
] as const;

/** Wave 1b's two written decisions: an article a catalogue says nothing about reads as covered. */
export const DECLARATIONS = [
  {
    article: '§4.8',
    title: 'Quick-actuating closures',
    decision: 'entry opened, captured as the door only',
    reason:
      'The kernel already drew it (builders/covers.ts) and the catalogue listed it nowhere — the silence ran both ways. Declaring out of scope a part the modeller draws would hide a drawing; opening it as captured says exactly what it is: ' +
      'a plate with a lip. The mechanism §4.8 is about — bayonet, clamp ring, swing bolts and the locking that holds them — is a manufacturer\'s design with no parameters in the catalogue, and §4.8.1.1 gives no calculation method, ' +
      'so the entry stays at captured: nothing about the closure itself would be validated by meshing its door. It moves only when a closure type names its mechanism.',
  },
  {
    article: '§4.12',
    title: 'Non-circular vessels (rectangular, obround, octagonal)',
    decision: 'the gap stays: out of scope for the geometry catalogue',
    reason:
      'The premise needs one correction: the kernel does draw all three bodies (builders/special.ts, with their stay plates). What it cannot give them is PORTS — their ends are null, because a Junction is a pair of diameters and a non-circular end has none, ' +
      'and they offer no host surface, because a placement is (offset along the axis, azimuth round it), meaningless on a flat side. So they fail the captured bar itself. Closing the gap is ROADMAP.md §2, about two to three weeks: a surface_uv anchor ' +
      'in the definition and the backend, a host surface per non-circular builder, non-circular closures, a plate influence length in place of √(R·t), and the meshing session told first — a contract four parties read, not a catalogue pass. ' +
      'Meanwhile nothing is lost by the wait: §4.12 is closed-form end to end, all twelve types, so the rules engine reaches a verdict that no geometry feeds. Layer 1 excludes non-circular sections by design. ' +
      'It closes when the engine and meshing sessions agree the anchor, and not before.',
  },
  {
    article: 'EN 13445-3 §10.7.2',
    title: 'Non-circular flat ends (rectangular, square, elliptical, oblong)',
    decision: 'stays with §4.12: not drawn, the annular end of §10.7.3 is',
    reason:
      'A non-circular flat end closes a non-circular vessel, so it meets the §4.12 decision\'s wall from the other side: its edge is no pair of diameters, so it has no port, and the vessel it would close has none to meet it. ' +
      'Drawing the plate alone would be a picture, not an entry. It opens with the surface_uv anchor and non-circular closures of ROADMAP.md §2, together with §4.12; §10.7.3\'s annular plate needs neither and is captured.',
  },
] as const;

/** Wave 1b, Part C: whether a tube is a component, answered before the tube entry was drawn. */
export const TUBE_MODEL = {
  decision: 'the bundle is one entry carrying a pattern (count, pitch, layout angle, limit radius, tube size, length)',
  bothDefensible: true,
  why:
    'Both readings are defensible. A tube per component matches §4.18.10, which sizes the joint of ONE tube, and tube buckling, which is read at one position. ' +
    'The bundle wins because every equation of §4.18 is written on the pattern, never on a tube by position — §4.18.6.4.b replaces the drilled plate by an equivalent solid one for exactly that reason — ' +
    'and §4.18.10\'s one tube is any tube, all being identical. Several hundred identical components would be several hundred rows in the backend, the layout and the UI with nothing to tell them apart, ' +
    'and the kernel already draws one tube and repeats it (`copies`). The tube count is a property of the pattern, not a list.',
  portUnit:
    'An END of the bundle: one port per end, kind tube_end, carrying the pattern, located at the pattern\'s centre with one tube\'s radii. The tubesheet answers it with one tube_holes port on its face. ' +
    'Their joint is ONE tube_to_tubesheet joint whose multiplicity is the tube count — what §4.18.10 sizes is one of them, and the count says how many there are.',
  passArrangement:
    'Not carried by the bundle: the passes are bounded by the pass partition plates, each its own entry, so the arrangement is how many plates there are and where. The pass lanes they need are not cleared from the pattern yet.',
} as const;
