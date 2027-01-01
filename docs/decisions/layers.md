# Scene layers

Ask vision for fractions because models can use a different pixel grid. Keep reviewed boxes and feet in scene pixels. Accept provider rounding within the shared 3% ratio tolerance. Centre a uniform scale that fills the frame so the plate has no empty border. Keep valid draft entries when another box needs manual repair.

Plan and run one background call plus one lift per group of disjoint boxes. Put each box in the first group it fits. Separate overlapping objects so each edit can paint hidden parts without a seam at a box edge.

Align front to back by a single translation per object, scoring improvement over the bare plate so hiding more pixels behind a nearer object loses credit. Always try the returned position because painted feet can extend beyond reviewed boxes.

Reserve gaps below lifts that stop well above the reviewed bottom so missing feet cannot become shadows. Measure one shade colour from median channel ratios and ground values near feet. Sample neutral or blue darkening so removed colourful objects cannot set their own tint. Prefer samples at least 30% darker, falling back to lighter shade. Start at a loss of six levels or above twice the median plate drift, whichever is greater. Follow connected fades down to just above that drift so faint tails move with the object.

Check connected darkening against that colour and blur opacity alone so stone colours do not travel with a shadow. Exclude those pixels before counting coherent gaps in reviewed boxes so shade between wheels is not charged as missing paint. Preserve soft alpha by solving for the foreground colour over the layers underneath.

Score the edited pixels before restoring the visible approved colours so copying cannot hide repainting. Allow 5% different pixels per visible object and 1.5% on the exposed background to accommodate measured edit drift of 4.2% and 1.2%. Keep the 1.5% reconstruction limit to catch changes across the scene.
