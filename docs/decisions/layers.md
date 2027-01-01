# Scene layers

Ask vision for fractions because models can use a different pixel grid. Keep reviewed boxes and feet in scene pixels. Accept provider rounding within the shared 3% ratio tolerance. Centre a uniform scale that fills the frame so the plate has no empty border. Keep valid draft entries when another box needs manual repair.

Plan and run one background call, one lift per group of disjoint boxes, depth on the original and mirrors on the cleared plate. Put each box in the first group it fits. Separate overlapping objects so each edit can paint hidden parts without a seam at a box edge.

Align front to back by a single translation per object, scoring improvement over the bare plate so hiding more pixels behind a nearer object loses credit. Always try the returned position because painted feet can extend beyond reviewed boxes.

A missing base can be wider than its shaft and painted another colour. Follow changed rows from the cut inside the reviewed box before estimating shade. Trim sideways projections at the paint boundary so they cannot hide the base. Leave contact bands and forward projections available for shadow recovery. At the box bottom, check for continuing paint, using the foot line or top padding to estimate the expected margin.

Sample warm or cool shade beside the feet on both sides of the foot line because shadows can fall away from the viewer. Allow deep sideways projections. Exclude changes reaching half the larger dimension above the foot and strongly saturated changes rising beside it so walls and removed benches cannot set the tint. Use median channel ratios and ground values, preferring samples at least 30% darker.

Estimate ordinary signed drift and its spread by plate brightness because the edit can brighten different patches by different amounts. Start at six levels beyond typical drift on flat ground and follow connected fades down to one. On textured ground, account for the upper tail of drift across brightness levels. When the interquartile range is zero, follow consecutive drift levels sustained across neighbouring pixels so a narrow fade cannot set the noise floor.

Reject pixels more than 24 levels lighter than the shade predicts. Recover darker contact colours against the plate. Extend shade three pixels under silhouettes before softening opacity so the blur leaves no bright seam. Exclude those pixels before counting coherent gaps in reviewed boxes so shade between wheels is not charged as missing paint. Preserve soft alpha by solving for the foreground colour over the layers underneath.

Score the edited pixels before restoring the visible approved colours so copying cannot hide repainting. Allow 5% different pixels per visible object and 1.5% on the exposed background to accommodate measured edit drift of 4.2% and 1.2%. Keep the 1.5% reconstruction limit to catch changes across the scene.

Keep scale as pixel values beside the boxes so the same review can correct perspective before edits. Allow a negative vanishing line for downward views. Preserve back-to-front indices for ownership and filenames because two pieces can have the same measured depth.

Measure median depth only over visible pixels. Trim a tenth from each end for the spread check to tolerate edge drift. Estimate ground rows from columns with three comparable rises above byte noise. Require support across the row and increasing floor depth so edges cannot vote alone and a receding ceiling cannot veto the floor. Allow three grey levels of quantisation. Count mirror levels below 25 as black and check ambiguity before thresholding at 128.

Compare the approved frame with the cleared plate on exposed ground to measure RGB attenuation on the same surface. Subtract median RGB drift on exposed ground before testing darkening or measuring colour. Ignore small contact patches and balanced rims. A clipped cast still supplies shade and colour. Fit a single displacement per pixel of height by least squares through the origin. Use one complete projection per caster, preferring the longest. Bound sideways displacement with the alpha outline, or match the tip to the top row inside a broad base. Estimate the centre of a rounded footprint from its sides. Exclude merged casts and those touching another object, the ground boundary or the frame because their ends are unreliable. Without a complete projection omit the sun. Without samples use neutral colour factors.
