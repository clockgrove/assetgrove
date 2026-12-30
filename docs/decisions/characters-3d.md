# 3D models and character rigging

## Model readers reject unsupported required extensions

A GLB can omit fallback geometry or images when an extension is required. Only paths that handle meshopt compression, `KHR_mesh_quantization` or KTX2 can accept the corresponding required extension. Sprite renders use the deterministic CPU rasterizer and the existing PNG and JPEG decoders. An unreadable texture stops the render because a white substitute can look like a valid asset. Unsupported optional effects leave [failed reasons on the sprite](../rendered-sprites.md#what-the-renderer-draws) so a reviewer can inspect the result.

Lit sprites, model reviews and USDZ previews share the glTF emission rule. The factor supplies the glow on its own, even without UVs. An emissive texture multiplies that colour. The CPU renderer adds glow before tone mapping and omits it from unlit views so look-dev can repaint the base colour.

The CPU renderer, detail-level copier and rig check share a synchronous accessor lookup. Each sparse override replaces the base element, which defaults to zero without a buffer view. Detail levels copy and compare the original component bytes for every kept attribute and morph target so normalization cannot round away differences. Recompute `POSITION` bounds from the kept values even when all zeros are implicit because glTF requires bounds on morph positions too. glTF-Transform loads an entire document asynchronously and cannot supply individual accessors from the renderer’s existing binary views.

## Detail levels count every draw

Measure and budget triangles over the active scene. Simplify each triangle list once, charging its share and its small-part allowance for every node that draws it. Divide the excess by the largest part’s draw count and round up because each removed triangle saves one per draw. Keep up to 16 triangles per part and let QA reject a level that cannot fit. Strips and fans count in QA but are copied intact. Meshes referenced only outside the scene keep their own ratio targets so they still shrink without affecting the scene’s budget.

## Vertex paint follows the posed geometry

Rig writes the decoded RGB or RGBA as floats in vertex order. Surface and fur samples multiply the base colour by interpolated paint. Look-dev bakes vertex paint and material tint into the albedo for projected and unseen texels alike. Repaint keeps both alpha multipliers and clears the baked RGB multipliers so later views apply the colour once. Painted UVs without a texture start on white.

The [phone writer](handoff.md) folds the factor into vertex colour and opacity and binds primvar readers on painted meshes. A textured surface needs two varying inputs multiplied together, so the preview keeps the texture and the run reports the omitted paint.

## Turntable view numbers

Comparisons, change requests, previews and contact sheets use the same camera numbers so a change reaches the side the reviewer saw. View 1 is front, 2 three-quarter, 3 side and 4 back. Use the full-detail renders for detail levels and the first season by filename for repainted models, so a directory and its run record agree. Clip frames, close-ups and comparison sheets do not take view numbers.

## A supplied model keeps its original bytes

`stage-source` reads a self-contained `.glb` with the existing model checks and renders turntable views for review. It stages the input bytes because writing a decoded scene back can lose attachment nodes, extras and extensions. For a direct pick, hand-off adds metadata and skips profile compression to preserve these bytes. A supplied prop can animate nodes, so its manifest clips come from the model even though generation makes static props. Size and rig mismatches call for a corrected spec, profile or file. Import never changes the model to fit.

## Characters are real-time 3D

Characters are rigged real-time 3D models with an animation clip per family. Zoom, lighting and camera come from the game's renderer, and a new animation is a clip on the same rig rather than new art. The 2D path serves props, terrain, effects, UI and targets that use sprites.

A character’s `output.gait` comes from its spec, including after rigging or repainting. A supplied model can lack generation parameters, so reading gait from provenance would leave its manifest incomplete. Props omit gait.

## A clip carries its baked speed

Rigging writes ground speed in metres per second to each animation’s extras alongside `generated` and `loop`, including zero for a stationary motion. The scene reader uses the baked value for shared rigs because editing a profile cannot change existing keys. For older generated animations without a stored speed, it multiplies the recorded gait rate by the recorded body length or returns zero for a recorded motion. Supplied and provider clips have no generated speed. Supplied static props keep an empty clip list so manifest templates can require it.

## Missing clips are reported, not faked

Without a skeleton template, a character uses the provider's auto-rig and clip library, retargeted per family. A family that is exactly a library key is planned as is. Any other family is mapped by a `clip-map` decision; `none`, or a probability under 0.5, leaves it missing. A missing clip is reported, never faked, and the candidate is not refused for it.

## Shared rig and generated gait

Characters of one kind can share a skeleton template fitted to each model, with locomotion generated from a gait profile the target declares. QA checks foot contact, joint limits and skinning. A declared template replaces the provider's auto-rig and clip library. A library walk does not move the way each species moves.

The package ships templates and gaits for four-legged characters in `rig/`. A profile names one as `assetgrove:<name>`, in `model3d.rig.template` or as a gait; Assetgrove resolves it to `rig/templates/<name>.json` or `rig/gaits/<name>.json` in the installed package.

- **A name, not a path.** A path into `node_modules` depends on the package manager, on a global or `npx` install and on where the profile sits. A name is the same on every machine, and it is what provenance records.
- **Only shipped names resolve.** A name is matched against the directory's listing, so it cannot reach another file. An unknown one exits 2, listing the shipped names.
- **A gait is named only when shipped.** A target's own gait stays in its profile, where it is tuned.
- **A release may change a shipped file.** Provenance records the template's and each gait's sha256. A target that must hold a rig fixed copies the template beside its profile and names it by path.

## Tripo rig and retarget versions

Tripo v3 at `https://openapi.tripo3d.ai/v3` requires a generation model. A budget up to 20,000 triangles uses v3.1 with `smart_low_poly`, which takes 500 to 20,000. Larger or unbounded calls use v3.5, which Tripo advises against below 20,000. P2 also makes low-poly meshes, but a textured model costs $1.10 against $0.40, so only settings choose it. Explicit settings pin the model. Character planning and generation use the profile class budget. A tier limits the delivered mesh. Local input refusals settle at zero because no task was submitted. Paid runs check sibling journals for open jobs from the old API because a changed model or estimate can move the request to a new run folder and pay twice.

Bipeds use `v3.0-20260909` and quadrupeds `v2.5-20260210` for their respective preset libraries. Keep the Tripo skeleton names and +x forward convention. Retarget takes the rig as input without a model version or baking flag. We request one clip at a time to identify its moving take and match its joints by name. Only walk has a quadruped preset. Unsupported families remain missing.

Each clip reserves ten credits. Only terminal tasks settle from `credits_consumed` because running tasks can show reservations. Keep the existing fetch and FormData implementation for the supplied v3 API. Tripo's Python SDK cannot run in the Node adapter and no installed client exposes these endpoints. WebP views use the existing libwebp decoder and pngjs encoder.

## Copying a retargeted clip onto the base model is hand-written

`appendAnimation` (`src/model3d/scene.ts`) copies one animation from a per-clip retarget result onto the first clip's model. It copies the keyframe accessors, buffer views and binary chunk, and maps channels to the base model's nodes by name.

- The 3D path holds the model as `glb.ts`'s `Glb`, and every step around this one works on it in place.
- glTF-Transform's `mergeDocuments` and `copyToDocument` copy a whole scene or the property graph, so the animation would bring its own nodes, skin and meshes. Retargeting by name would still be hand-written on top.
- Its tests check keyframe values, the node mapping, chunk padding and that a node the base lacks leaves the base unchanged. `gltf-validator` runs on every merged model.

## Rig QA measures skin stretch anywhere

`skinning-<clip>` measures girth at knees, elbows, ankles and wrists. A sit or a hind-leg lift can keep that girth while pulling the rump into a flat sheet. So `stretch-<clip>` measures each triangle's deformed area divided by its rest area, anywhere on the body.

Each joint owns the part of a triangle where its linearly interpolated weight is greatest. Identical weight fields tie by lower joint index. Counting the entire triangle on both sides of a seam would make the region areas depend on triangle size. Splitting the triangle while preserving its deformation and weight fields leaves each region's area and stretch unchanged.

A region's stretch is the ratio reached by its most stretched 1% of rest area (`STRETCH_SHARE`), so one sliver needn't decide. The default `maxAreaStretch` of 4 separates ordinary bends from tears such as a rump dragged toward the hind feet. A narrow tear can still fall below the threshold. A target can lower it.

## A fitted joint keeps the declared pose

The skin binds to joints fitted inside the mesh. Gaits and motions solve rotations around the scaled template's pivots, so moving a joint inside a thick body cannot change the bend required to plant a foot. A digitigrade toe contact moves the bind foot, leaving the pose pivots alone. The toe cannot locate the knee along the body, and pulling the bind knee toward it pinches the skin on the swing. When a plantigrade heel rests raised, the whole pose leg rises with it to preserve its reach while the toe follows the underside. At each key the animation rotates the offset from each pose pivot to its fitted joint and writes the corresponding local translation.

A motion pitches and yaws the body about the mean fore-aft position of the hips and shoulders. Turning about the pelvis would put the whole drop or sideways swing on the planted forelegs. If a planted leg cannot reach its target, the body lowers by the greatest vertical shortfall before the leg solve.

## Bone heat follows the mesh

On a thick body, straight-line distances can give five or more bones nearly equal influence over the same patch of skin. Small changes then swap the four bones that move it. Bone heat lets neighbouring vertices share influence along the surface.

At each vertex, depth is `hypot(nearest bone distance, 0.017 body lengths)`. This soft floor keeps a bone touching the skin from pinning one vertex. Heat input tapers to zero 20% of that depth beyond the nearest bone distance. With full cotangent sums the source strength is `2 × area / depth²`, so deeper bones spread heat farther. Mixed Voronoi area uses cotangent dual areas except on obtuse triangles, which give half their area to the obtuse vertex and a quarter to each other vertex.

Cotangent diffusion crosses seams welded by position. Disconnected pieces diffuse independently, but a nearby bone can still seed the wrong piece. The solver runs 80 damped rounds with 0.85 momentum to spread heat faster. Very fine meshes may still fall short of convergence. Stretch QA still checks each written clip.

A joint below the head can seed the neck instead. After local fitting, oriented triangle crossings along lines through the joint locate enclosed intervals. Outside joints move just inside without a travel cap, even when the local search missed the body. Open or inconsistently wound meshes can leave the interior ambiguous. Each reported displacement includes foot placement and all corrections from the scaled template.

## A joint enters a vertex's four skin weights at zero

glTF carries four joints per vertex. Dropping the fifth weight outright can leave a jump between neighbours that move with different bones. Subtracting the fifth weight from each of the four largest before normalising lets a joint enter or leave at zero weight.

Where five or more bones weigh nearly the same, that reduction can still change weights sharply across a thick back. After the first 80 heat rounds the solver reduces to four weights, resets momentum and runs 24 more rounds, reducing to four after each step. Neighbours then smooth the weights that actually move the skin.

Diffusion weights each edge by the nonnegative cotangents of its opposite angles, so the diagonal splitting a rectangle weighs nothing. Otherwise the diagonal can bias mirrored legs differently. Sole selection keeps every vertex tied at the height cutoff for the lowest tenth, including in each heel-to-toe bin. Breaking ties by vertex order can plant mirrored feet on different corners.

## A motion's foot contact is measured on every planted key

A gait's QA samples can fall between keys, where a stance key blends into a swing key, so `contact-` skips 0.03 of the cycle (`STANCE_MARGIN`) at each touchdown and lift-off. A motion is sampled on its own keys, and a foot counts as planted on a key only when it is not lifted at all, so nothing needs skipping. With the margins, a one-shot planted only through its entry and exit has no frame left and fails with "sample the clip more densely", which more samples cannot fix. So a motion's foot needs two planted keys (`MIN_STANCE_SAMPLES`) each time it is down, and a reason with too few frames says which case applies.

## Look-dev eye materials

Preflight counts one extra material when the active scene has textured triangle lists eligible for an eye split and no reusable split. Only the paid locate call can tell which triangles fall inside an eye, so preflight reserves the slot even if no triangles ultimately move. For an eyeless model already at the limit, raise the profile’s material budget by one to allow the pass.

glTF material names can repeat. Bind and check the painted texture by index on the textured material and the material created for split triangles. Give that split material a unique name so the mask record and GLB extras identify the same surfaces to a game. On later passes, reuse that name only when the previous look-dev recorded a shared catch-light and the name still identifies one distinct material with triangles. Older models could record `eyes` even without a split. Omit the material when no split exists.

## Look-dev coat names

Only an omitted `seasons` gives an unnamed groom. Use the declared seasons for prompts, traits, map names and checks because the internal key `default` for a single unnamed groom is also a valid coat name.

## Look-dev files through rig and LOD

Look-dev, rig and LOD recover external images from plain relative URIs inside the model folder and use look-dev’s image indices for manifest fields. Repeated look-dev passes can append references to the same path. Stage that file once using the index named by the current look-dev metadata. The external eye mask also identifies the original asset name for a separate copy of the embedded base colour. This preserves the hand-off names even when the target renames the model, while a fully embedded model stays self-contained. Look-dev, rig and LOD stage these files with the same hashes and field metadata. For a model path, match the hash of the original file before decoding against the run in its directory. This locates staged images in the candidate folder while picked images remain beside the model. LOD with `--run` verifies and uses the candidate record directly. For character models supplied by path, LOD and rig copy the identity score from provenance when present so manifest templates can read `output.identity`.

Before prompt policy, look-dev checks the model with guaranteed replacements accounted for. A requested season may regenerate its tint, so check that reference against the final files once the groom reply is known. An omitted season must already have its images. Hash side files even in dry runs so editing an inherited image invalidates reuse and spend confirmation. Keep older references under image indices and let generated files win by name. This keeps the staged and picked model complete without publishing an old season as current.

## Texture storage and budgets

Measure and draw each image from its buffer view, its data URI (decoded by glTF-Transform), or a supplied file keyed by the decoded relative name. The reader never opens files. Missing or unreadable images stay unmeasured so a texture budget fails closed. Measure each tier file against its own fitted resources so the reported size and review render describe what ships. Resized inline images become embedded PNGs through the same writer as other embedded textures.

A tier takes bytes and format together from the resize step so the validator and file readers agree. External conversions use a PNG declaration and suffix. Source and tier files share a staging folder. Reserve both sets of names without regard to case and number collisions before the suffix so a converted JPEG cannot replace a PNG. Keep fitting textures in their source format and infer missing side file types from the bytes.
