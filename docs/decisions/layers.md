# Scene layers

Ask vision for fractions because models can use a different pixel grid. Keep reviewed boxes and feet in scene pixels. Scale same-ratio replies evenly so changing the editor's output resolution preserves placement.

Plan and run one background call plus one lift per group of disjoint boxes. Put each box in the first group it fits. Separate overlapping objects so each edit can paint hidden parts without a seam at a box edge.

Align front to back by a single translation per object, ignoring samples hidden behind nearer objects. Score the edited pixels before restoring the visible approved colours so copying cannot hide repainting. Allow 5% different pixels per visible object and 1.5% on the exposed background to accommodate measured edit drift of 4.2% and 1.2%. Keep the 1.5% reconstruction limit to catch changes across the scene.
