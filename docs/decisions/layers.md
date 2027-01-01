# Scene layers

Ask vision for fractions because models can use a different pixel grid. Keep reviewed boxes and feet in scene pixels. Accept provider rounding within the shared 3% ratio tolerance. Centre a uniform scale that fills the frame so the plate has no empty border. Keep valid draft entries when another box needs manual repair.

Plan and run one background call plus one lift per group of disjoint boxes. Put each box in the first group it fits. Separate overlapping objects so each edit can paint hidden parts without a seam at a box edge.

Align front to back by a single translation per object, scoring improvement over the bare plate so hiding more pixels behind a nearer object loses credit. Always try the returned position because painted feet can extend beyond reviewed boxes.

Count coherent gaps in the reviewed boxes before extracting shadows so a missing foot cannot pass as a shadow. Recover tinted shadows from connected darkening near the owner. Preserve soft alpha by solving for the foreground colour over the layers underneath.

Score the edited pixels before restoring the visible approved colours so copying cannot hide repainting. Allow 5% different pixels per visible object and 1.5% on the exposed background to accommodate measured edit drift of 4.2% and 1.2%. Keep the 1.5% reconstruction limit to catch changes across the scene.
