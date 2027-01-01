# Scene layers

Ask vision for fractions because models can use a different pixel grid. Keep reviewed boxes and feet in scene pixels. Accept provider rounding within the shared 3% ratio tolerance. Centre a uniform scale that fills the frame so the plate has no empty border. Keep valid draft entries when another box needs manual repair.

Plan and run one background call plus one lift per group of disjoint boxes. Put each box in the first group it fits. Separate overlapping objects so each edit can paint hidden parts without a seam at a box edge.

Align front to back by a single translation per object, scoring improvement over the bare plate so hiding more pixels behind a nearer object loses credit. Always try the returned position because painted feet can extend beyond reviewed boxes.

A missing base can be wider than its shaft and painted another colour. Follow changed rows from the cut inside the reviewed box before estimating shade. Leave short contact bands and projections that continue sideways past the box available for shadow recovery.

Sample warm or cool shade beside the feet on both sides of the foot line because shadows can fall away from the viewer. Exclude tall changes rising above the foot so a removed bench cannot set the tint. Use median channel ratios and ground values, preferring samples at least 30% darker.

Estimate ordinary signed drift and its spread by plate brightness because the edit can brighten different patches by different amounts. Start at six levels beyond typical drift on flat ground and follow connected fades down to one. Raise both thresholds with the interquartile range on noisy ground.

Reject pixels more than 24 levels lighter than the shade predicts. Recover darker contact colours against the plate. Extend shade three pixels under silhouettes before softening opacity so the blur leaves no bright seam. Exclude those pixels before counting coherent gaps in reviewed boxes so shade between wheels is not charged as missing paint. Preserve soft alpha by solving for the foreground colour over the layers underneath.

Score the edited pixels before restoring the visible approved colours so copying cannot hide repainting. Allow 5% different pixels per visible object and 1.5% on the exposed background to accommodate measured edit drift of 4.2% and 1.2%. Keep the 1.5% reconstruction limit to catch changes across the scene.
