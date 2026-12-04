---
format: assetgrove-style-bible/1
version: "1"
world: Sample Set
preset: sample-set
axes:
  rendering: flat-cartoon
  realism: clearly stylised, original generic forms
  proportions: compact, chunky silhouettes that read at small sizes
  outline:
    weight: thin
    colour: "{outline}"
  shading: soft
  detailDensity: low
  texture: smooth flat colour regions with light surface detail
  lightingKey: even soft daylight from the upper left
tone:
  audience: all-ages
  moodRange:
    - friendly
    - calm
    - bright
  contentLimits:
    - no graphic violence
    - no sexual content
    - no hateful imagery
    - no text, logos or brand marks
anchors:
  positive:
    - { path: ../../refs/ball.png, role: generated reference and key pose of the ball, subject: ball, view: right }
    - { path: ../../refs/crate-front.png, role: generated front reference of the crate, subject: crate, view: front }
    - { path: ../../refs/robot-front.png, role: generated front reference of the robot, subject: robot, view: front }
  negative: []
perspective: ../../refs/crate-front.png
perspectiveDescription: a flat, straight-on view at eye level, as in a side-view game
subjects:
  ball:
    description: a small round red rubber ball with one white band around it
    kind: prop
    bounds: { widthM: 0.2, heightM: 0.2, depthM: 0.2 }
  crate:
    description: a small square wooden crate made of light planks, with darker corner battens and no markings
    kind: prop
    bounds: { widthM: 0.6, heightM: 0.6, depthM: 0.6 }
  robot:
    description: a small friendly two-legged robot with a boxy slate-grey body, a rounded head with one wide blue visor, two simple arms and two short legs with flat feet
    kind: character
    bounds: { widthM: 0.5, heightM: 1.0, depthM: 0.4 }
colorRule: full
tokens:
  palette:
    ink:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.1607843137254902
          - 0.1411764705882353
          - 0.22745098039215686
    light:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 1.0
          - 0.9529411764705882
          - 0.8627450980392157
    grass:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.41568627450980394
          - 0.6588235294117647
          - 0.30980392156862746
    leaf:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.23921568627450981
          - 0.47843137254901963
          - 0.22745098039215686
    dirt:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.611764705882353
          - 0.4196078431372549
          - 0.2627450980392157
    soil:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.4196078431372549
          - 0.2901960784313726
          - 0.19607843137254902
    wood:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.7686274509803922
          - 0.6039215686274509
          - 0.4235294117647059
    slate:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.48627450980392156
          - 0.5411764705882353
          - 0.6
    steel:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.788235294117647
          - 0.8196078431372549
          - 0.8549019607843137
    signal:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.24705882352941178
          - 0.6549019607843137
          - 0.8392156862745098
    red:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.8509803921568627
          - 0.30980392156862746
          - 0.23921568627450981
  light:
    $type: color
    $value:
      colorSpace: srgb
      components:
        - 1
        - 0.9411764705882353
        - 0.8392156862745098
  rim:
    $type: color
    $value:
      colorSpace: srgb
      components:
        - 0.6509803921568628
        - 0.7686274509803922
        - 0.9098039215686274
  fog:
    colour:
      $type: color
      $value:
        colorSpace: srgb
        components:
          - 0.6313725490196078
          - 0.6666666666666666
          - 0.7411764705882353
    density:
      $type: number
      $value: 0.1
  valueRange:
    min:
      $type: number
      $value: 0.1
    max:
      $type: number
      $value: 0.95
  saturation:
    min:
      $type: number
      $value: 0.2
    max:
      $type: number
      $value: 0.8
  outline:
    $type: color
    $value:
      colorSpace: srgb
      components:
        - 0.1607843137254902
        - 0.1411764705882353
        - 0.22745098039215686
adjustable:
  mood:
    - friendly
    - calm
    - bright
identities: {}
referenceLicense: NOASSERTION
---
# Sample Set art direction

A neutral style for Assetgrove's own sample set: a red ball, a grass and dirt ground, a wooden crate and a small robot. Nothing here belongs to a game; the set exists to show that each kind of asset Assetgrove makes loads in an engine.

Shapes are simple and chunky so they read at 32 px and as low-poly 3D. Colours come from the palette above: greens and browns for the ground, warm wood for the crate, slate and steel greys with a blue visor for the robot, and red for the ball.

## Do's and Don'ts

Do keep every subject alone on a plain background, lit from the upper left, with a thin dark outline in 2D.

Don't add text, logos, brand marks, faces with realistic features, or any scenery the asset does not need.
