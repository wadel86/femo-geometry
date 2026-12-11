# Generic whole-vessel fixtures

Assembly definitions for any reader that needs a whole vessel to work on, such as a mesher. Every
number in them is invented and round; nothing is taken from a real equipment's data. What each one
promises is pinned by `test/genericFixtures.test.ts`.

| File | What it is |
|---|---|
| `fixed-exchanger-accepted.json` | DN 600 fixed-tubesheet shell-and-tube: front head, channel with a pass partition, two `fixed_tubesheet`, 3 m shell with two radial nozzles, rear channel and head, a 421-tube bundle and eight segmental baffles. Both plates accept `equivalent_solid_plate`. |
| `fixed-exchanger.json` | The same, with no idealisation accepted: under analysis both plates are refused by name. |
| `fixed-exchanger-on-saddles.json` | The accepted exchanger on two `saddle_support` under its shell, 600 mm from each end. |
| `u-tube-exchanger-accepted.json` | A U-tube exchanger: one `u_tube_tubesheet`, accepted, and the shell closed by its own head. |
| `drum-on-saddles.json` | A plain DN 1200 × 4000 drum on two saddles at 0.2 L. Nothing in it is idealised, so it is ready for analysis as it stands. |

## Reading them for a structural model

- **The engineer's choice** is the definition's `acceptedIdealisations`, per component. Whether it
  took is `parts[i].idealisations[j].accepted` in the resolved geometry.
- **The perforated zone** is `idealisations[0].data`: `limitRadius` is the outermost tube's centre,
  so the zone's edge is `limitRadius + holeDiameter / 2`; also `pitch`, `pattern`, `count`,
  `ligamentEfficiency`, and the tube's outside diameter and wall.
- **Under analysis an accepted plate is exported alone**, without the tube stubs that stand in for
  its bundle on screen. It is never drilled.
- **The bundle, the baffles and the pass partition are refused under analysis** as drawn idealisations:
  the bundle straight and without its tie rods, the baffles undrilled, and the partition on one weld
  line where it has two. A structural model leaves those three kinds out of the definition before
  asking for the analysis STEP, which is what the test does.
- **A saddle** gives its frame and an `attach` port (the support face, its surface, extent and
  wear-plate thickness). Its contact angle, width and wear plate are its dimensions in the
  definition. The underside of its base plate is the face whose role is `Saddle base`, where a
  horizontal vessel is held, as `Skirt base` is for a vertical one.
