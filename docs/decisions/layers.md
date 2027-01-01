# Scene layers

Ask vision for fractions because models can use a different pixel grid. Keep reviewed boxes and feet in scene pixels. Accept provider rounding within the shared 3% ratio tolerance. Centre a uniform scale that fills the frame so the plate has no empty border. Keep valid draft entries when another box needs manual repair.

Plan and run one background call plus one lift per group of disjoint boxes. Put each box in the first group it fits. Separate overlapping objects so each edit can paint hidden parts without a seam at a box edge.

Align front to back by a single translation per object, scoring improvement over the bare plate so hiding more pixels behind a nearer object loses credit. Always try the returned position because painted feet can extend beyond reviewed boxes.

A short lift can leave a normal margin. Look for paint continuing the cut edge with the same outline before reserving a missing foot. Estimate shade from median channel ratios and ground values at and below the feet so a removed object above ground cannot set the tint. Allow warm and cool shadows. Prefer samples at least 30% darker.

On clean plates, start at six levels of darkening and follow connected fades. On drifting plates keep both thresholds at least 16 levels and above twice the median drift so ordinary changes stay out of the mask.

Reject pixels more than 24 levels lighter than the shade predicts. Recover darker contact colours against the plate. Extend shade three pixels under silhouettes before softening opacity so the blur leaves no bright seam. Exclude those pixels before counting coherent gaps in reviewed boxes so shade between wheels is not charged as missing paint. Preserve soft alpha by solving for the foreground colour over the layers underneath.

Score the edited pixels before restoring the visible approved colours so copying cannot hide repainting. Allow 5% different pixels per visible object and 1.5% on the exposed background to accommodate measured edit drift of 4.2% and 1.2%. Keep the 1.5% reconstruction limit to catch changes across the scene.
