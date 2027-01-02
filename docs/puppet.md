# A jointed puppet

Use a puppet for a side view with distinct moving parts, especially when the game controls pace, speech or equipment. Fourteen trial builds of people and animals with only a walk cost $0.66–$1.91 each, half of them under $1.20, and took four to twelve minutes. The higher prices include a second painting after the review. A sprite sheet suits top-down views and hair or cloth that must flow (about $0.05 per sheet). Try video for soft bodies or continuous deformation ($0.35 per clip plus the starting picture). Choose 3D for arbitrary camera angles ($0.40 for the model, $0.25 to rig it and $0.10 per clip, plus references). These are examples. Forecast the actual routes before spending.

## Make and review

Start with an approved side view in the style bible. A picture of your own works once the approved identity lists it in `references` and its entry in `anchors.positive` says `view: left` or `view: right`. Run with the same options without `--dry-run` after reviewing the forecast.

```sh
assetgrove puppet --subject fern --bible art/BIBLE.md --profile art/target-profile.json --cycles walk,run,sit,hammer --dry-run
```

For a new rig, omitting `--cycles` requests `walk`. A JSON file works too, for example `{"wave":"Lift the lantern twice.","sit":"Rest on the ground."}`. A single moment holds a pose. A person's walk starts from joint angles measured on 42 adults at three speeds, and a run from up to 26 runners at two, scaled for pace, age, load and clothes. To ask for another walk, describe it: `--cycles '{"walk":"A slow, stiff shuffle."}'`. With `--rig` and its pictures this replaces only that movement, without painting again.

Without a parts list or template, each new round plans its own split until you pick a build. The split may differ from the last round. With the same subject, approved side, aligned views and movement prompt, later rounds reuse the most recently picked plan and paint and fit new parts. The report names the source run or explains why planning started again. A headless or delegated pick exports the puppet without changing the split for future rounds. A person’s pick saves the plan in developer state, so removing old runs leaves it available. Resuming a run keeps its own plan.

The planner sees the approved figure facing right. Code flips a left-facing view first. The planner reads each inscription from the unmirrored original. When a flip reverses writing on a transparent cut-out, the editor sees both views and returns one figure. Code fits all visible pixels together and requires 85% outline overlap before restoring the frame and alpha. A reader checks each inscription against a separate original occurrence, allowing a fragment where the rest is out of sight. A bad outline or inscription gets one retry with the fault named. After two failures the run warns and continues. On opaque backgrounds it skips the edit. In either case the painter gets the flipped picture plus the original solely for writing, including on individual repairs. Painting, checks against the outline and review all use the aligned view. The planner lists the alternative shown in the approved picture first so it appears at rest. It marks each part near, far or single and locates every picture with a fractional box. A hand and what it grips stay together if they always move together. Only figures that walk or run on two legs like people get measured movement tables.

When planning paint, the planner also sees the approved identity’s other views except local-only images. It compares the near outer and far inner surfaces even if the far copy is hidden. Matching surfaces share paint. Different surfaces get separate pictures on the same sheet. Painting can extend a supplied list with distinct far pictures. Explicit far names are preserved. The rig’s optional `nearPictures` maps far picture IDs to the corresponding near IDs. Linked pictures follow the near part’s order and rest state. Independent alternatives come last. Adding movements to a complete rig leaves its pictures alone.

The painter gets enlarged details for separately listed far parts. After grouping connected shapes, a reader sees only numbered cut-outs. The reader checks near pictures as the figure’s right, far pictures as its left and shared pictures as both. If only one use fits, the plan keeps that paint and repaints just the other use. If a repair reveals that only one use fits, the other gets its own repair. Unclear sides pass. On both checks, code flips any left-pointing piece without writing and swaps its detected left and right before comparing sides. Other faults, including reversed or changed writing, get one isolated repaint from the approved view and that picture’s enlarged detail. Text may match a fragment of a planned inscription only where the rest is covered, curves out of sight or is cut off. The replacement’s longest edge is scaled to match the original cut-out. A remaining side, direction or writing fault stops the run before joints and names the picture. Inspect the result in `review.png` and `walk.html` before picking.

Each detail belongs to the piece it moves with. If a body ends at a coat hem, the legs carry the clothes underneath. Either sheet reader or a review of the standing and moving puppet can flag a picture for new paint, describe the fault and say what to leave out. Moving, scaling or turning a part and allowing a little joint overlap need no repaint.

`--dry-run` shows the starting forecast and the optional review repaint price per figure. Only the starting forecast has to fit up front. If review flags generated pictures, the run [checks the full extra price](settings.md#caps-and-ledger) for one shared sheet, labels, a check and another fit and review. Each call then reserves separately. If the price no longer fits before or during the repaint, the report lists the faults and the price needed, and the first version stays available for review. A clean figure skips those calls. The build keeps the version with fewer pictures still flagged, then fewer remaining concerns, then the better standing match. A tie or failed attempt keeps the original. Check the report for unresolved faults. Supplied pictures stay untouched.

The forecast includes one retry for a broken sheet layout, the independent check and up to two assembly corrections. The sheet and its check include all far pictures at the same price. Supplied lists allow a repair for each missing picture and each potential far addition. Other plans allow one repair per figure plus one per known cast pair alternative or one far repair for a new rig. Additional repairs depend on actual faults and the remaining cap. While facing is unknown, the cap includes up to two writing edits and short checks per transparent cut-out, each edit using both views. Only left-facing cut-outs with writing use these calls. The default joint route allows $0.45 for placement and $0.10 each for parts planning and sheet labeling, with $0.15 per correction or cast fit. A clean review stops corrections. Each correction returns only changed values. The picture shows up to three lines to check before picking. The run reports all corrections and warnings. For the original assembly the forecast budgets both correction slots at the full placement rate because an invalid placement uses the next slot to try again. Once a rig exists, each correction reserves only the correction rate. The last valid rig survives a failed correction. Repeat a failed command with the same options to reuse paid answers. Rejected joint readings replay in order so later corrections still match. If all three failed, the last reading is retried. Settings can change `puppet-paint` and `puppet-joints` independently.

A `Possible exposed joint fade` warning names the part and pictures to inspect. Look for translucent paint at the pin extending past the parent. The check includes transitions from rest and between cycles and can warn conservatively on planted legs. The build keeps the paint intact.

After joint placement and each correction, a local search fits newly painted figures to the approved side view. Each pass can turn a part by up to 24°, change size and single-picture width by up to 25% each and move a joint by up to 15% of each parent dimension. Shared pictures keep one size. On a mixed sheet the search holds parts with supplied pictures fixed and fits the painted parts. Supplied rigs and exact copies bypass the search. A review can change a fitted part’s pin, attachment, size, width or resting bend only if it names a visible joint fault on that part in the same answer. For example, it can tuck a limb end behind a smaller paw. Resizing a shared picture requires a fault on every fitted copy. Otherwise the build refuses that part’s entire joint edit and reports which copy blocked it. The build compares the same assembly with and without the joint edits. If either the standing score or silhouette overlap falls, it restores the fitted joints, height and movements and reports the remaining fault. If a restored attachment misses paint in any picture, the build restores the previous assembly. Accepted changes carry through to the stance and steps. Local fitting can still refine other parts. It checks proportions, pins and resting bend for every other adjustable part, including supplied pictures.

The JSON `matches` array and the sheet show rounds in order. Each round gives the shape and colour score before and after fitting and the final silhouette overlap. The sheet pairs the final score with overlap. Both range from 0 to 1, with 1 an exact sampled match. A score and overlap of at least 0.95 with no remaining concern saves a correction call. A soft near joint still gets its first visual review because the score can miss a lost rim. Scores never block a pick. If the ground blends into the figure, the round reports `{"skipped":"ground"}`. Manual edits clear the measurements.

Inspect the approved picture, standing pose and four samples per cycle in `review.png`. Its red line is the approved figure's outline over the standing puppet at one scale, so a limb that is too thick, too long or bent wrong stands out. The line is left out when the ground cannot be told from the figure. Open `walk.html` offline to play cycles and change pictures. Check warnings and corrections before picking. Editing a value (a JSON literal at a dotted path) or replacing the rig redraws both previews locally.

```sh
assetgrove puppet-edit --run "$RUN" --path parts.0.rest --value 12
assetgrove puppet-edit --run "$RUN" --path parts.0.size --value 0.9
assetgrove puppet-edit --run "$RUN" --rig edited.json
assetgrove pick --run "$RUN" --target game/fern
```

## Make a cast

Take time over the first figure’s joints and walk, then pick it into a folder named for its subject, such as `game/fern` above. Approve each new figure’s side view. In one trial, a stout man and a child started from a tall figure in a coat cost $0.36 each and took three minutes together, about half the cost of starting fresh. Forecast your own routes first.

```sh
assetgrove puppet --like fern --cast game --subject oak,ash,elm --bible art/BIBLE.md --profile art/target-profile.json --cap 5 --dry-run
```

Remove `--dry-run` to run them together under that one cap. Use one subject for a single stage. `--cast` defaults to the current directory. The pick supplies the parts, parents, order, rest and cycles, so leave out `--parts`, `--pictures`, `--rig` and `--cycles`. Before painting, the model reports additions or removals for this figure. The planner sees the picked parts in order. Painting, checking and individual repairs use the same process as a new puppet. Appearance and proportions come from the new figure alone. Check the assembly, fit corrections and reasons for any movement changes. Only a remaining fault gets a second look.

A batch lists each subject’s run folder or error. Even on a failed batch, inspect and pick successful members individually, for example into `game/oak`. Repeating the same failed request keeps completed stages and their edits. Use the individual member folder for `runs declare-grant` if a grant is missing.

To share a revised walk, edit and review Fern, pick into a new directory and put that pick at `game/fern`, keeping the old folder separately. Then run

```sh
assetgrove puppet --like fern --cast game --subject oak,ash --copy-cycle walk --bible art/BIBLE.md --profile art/target-profile.json
```

This costs nothing. It keeps each target’s pins and other cycles, matches angles by part name and keeps extra parts’ existing angles by phase (or rest for a new cycle). A missing contact part needs manual adjustment. Review each new stage and pick into a fresh folder. Existing picks stay unchanged.

## Supply project work

- `--parts parts.json` supplies the list. For example, `[{"name":"bud","pictures":{"closed":"Full bud with folded petals.","open":"Same bud with petals spread, same base."}}]`. Name each picture once and describe its extent and exclusions. The first is the default.
- `--pictures dir` supplies finished transparent PNGs named by picture ID. With a list, only missing pictures are painted. Without a list or rig, each PNG defines one part. Keep one scale and align alternative pictures at the joints.
- `--rig dir/rig.json` uses the project's tree, angles and cycles. Pictures default to that directory. A complete bundle needs no model. A name in `--cycles` adds only a missing movement. A description replaces the one the rig has and takes a paid reading, so leave out the movements to keep.

## Rig format

The staged `parts/rig.json` and picked `rig.json` each sit beside the pictures. Pick adds provenance and confirmation. Reusing a picked rig carries forward its calls and grants. Supplied PNGs keep their source declaration or remain undeclared. A minimal example is

```json
{
  "height": 50,
  "images": { "closed": "closed.png", "open": "open.png" },
  "parts": [
    {
      "name": "bud",
      "parent": null,
      "pin": [0.5, 0.5],
      "attach": [0, 0],
      "rest": 0,
      "far": false,
      "pictures": ["closed", "open"]
    }
  ],
  "cycles": {
    "tilt": { "travels": false, "moments": [{ "angles": { "bud": 20 }, "height": 50 }] }
  }
}
```

Use letters A–Z or a–z, digits, underscores and hyphens for IDs, avoiding Object prototype names. Each image maps to `<id>.png`. List parts back to front. Exactly one root has a null parent. Other parts name a parent anywhere in the list. A carried item is another child. A far copy has its own name and angles, can share pictures and sets `far` for a darker tint. The planner checks each near limb top against the approved picture. Fitting reviews compare it with the standing puppet and can correct missing outlines or unwanted seams.

Set `soft` to blend a painted limb into its parent. In `keepEdges`, list the sides where an outline, light rim or shading distinguishes the limb, even in matching fur or cloth. Use `left`, `right`, `top` and `bottom` as seen with the figure facing right and the limb hanging down. For example, `"soft": true, "keepEdges": ["right"]` keeps a haunch’s front edge as it swings while its top blends into the back. An empty or omitted list fades the whole join as before, as for trousers continuing from the waist. Leave `soft` off where a cuff, sleeve, pad or hem ends at the joint. A leg under a coat, skirt or loose shirt stays behind it with `soft` false.

After joint placement, cast changes and each correction, a near `soft` limb behind its parent moves just in front of it so the parent's edge cannot show through the joint. All such limbs of the same parent move together with their near descendants behind that parent. The whole group keeps its drawing order, so a shin tucked behind a thigh stays tucked. A far limb (`far`, or a name starting with `far_`) stays behind the body, and its own `soft` joints follow the same rule, so a far paw goes in front of its far leg. Parts already in front stay put. Supplied rigs, fixed joints and saved puppets keep their order. `bends` marks a knee, an elbow or another joint where a limb turns against the one above it. The run cuts the pictures it paints to a round end there, even if the paint runs on past the joint. The corrections may also stretch a painted picture across when a limb is long enough but too thin. Your own pictures are never changed. Stretching and cutting happen once. For pictures painted by the run, the player blends soft joints where they overlap in each pose. Keep the rig’s `liveSoft` list with those pictures. Older rigs keep their baked fades. Use the original unfaded paint to repair an old fade. To move a joint outward past a round end, paint the part again.

`pin` is the pivot in this picture and `attach` its position in the parent. Both use fractions from the top left, right and down positive. `rest` and each moment's complete `angles` map use clockwise degrees relative to the parent. The top-level height is the resting root pivot's distance above ground in pixels.

Each `attach` must land on paint (alpha at least 128) in every parent picture, including alternate pictures at their offsets. Joint placement, cast fitting and corrections reject a reading that misses. The next attempt gets the part, picture and distance to move in pixels, with directions. Distances use the finished parent dimensions after stretching. `targetAttach` gives the centre of the nearest painted pixel as fractions of that frame. If the last correction misses, the puppet keeps the previous rig and warns you which part missed. With `--rig` or `puppet-edit`, you get the warning and keep your placement.

The optional positive `size` defaults to 1. Use it to correct a painting error. It scales this part and the points where its children attach. Each child keeps its own size. Cutting always keeps the painted pixels at their original scale.

All pins use the first picture's frame. If an alternative extends 30 pixels farther left and 2 higher, add `"offsets":{"open":[-30,-2]}` to that part. Each offset places an alternative's top left in the first picture's unscaled pixels. Omitted offsets are zero.

Moments are evenly spaced around a loop. A mark such as `"contact":{"part":"wheel","pin":[0.5,1]}` grounds that point until the next moment. A cycle that never touches the ground gives each moment the root's `height` in pixels instead. Between two contacts, a moment without one is a flight: one arc from where the last foot leaves to where the next one lands. Set `rise` on its first moment to say how many pixels the arc goes above a straight line between the two. With `travels` true the player holds each planted point still and requires positive net travel. In flight it continues at the mean horizontal speed of the planted intervals. False keeps the root at the same horizontal position. Where every planted part hangs from two joints, as a foot does from a knee and a hip, the body follows one smooth path through its moments and those joints turn a little to keep the foot down.

## Browser page

Mirroring the whole puppet to turn it left also reverses its writing and swaps one-sided details. For both directions, keep the shirt blank and draw the number separately at the chest after undoing the horizontal flip. Hide a badge when its side faces away. For baked-in writing, swap in an alternative shirt picture with the lettering reversed before the game flips it.

Import the picked module and load the images once. Translate the canvas origin to the starting ground point. Clear the frame before each draw.

```js
import { createPlayer } from "./fern/puppet.js";
const rig = await (await fetch("./fern/rig.json")).json();
const parts = {};
await Promise.all(
  Object.entries(rig.images).map(async ([id, file]) => {
    const image = new Image();
    image.src = "./fern/" + file;
    await image.decode();
    parts[id] = image;
  }),
);
const player = createPlayer(rig, parts);
player.play("tilt", 0.25);
function frame(ctx, secondsSinceLastFrame) {
  player.advance(secondsSinceLastFrame, 1);
  player.draw(ctx, { bud: "open" });
}
```

`play(name, seconds)` blends the current pose into the first moment, then `advance` runs at the given cycles per second. Use `play(null)` to stand. Picture choices work even without a walk.
