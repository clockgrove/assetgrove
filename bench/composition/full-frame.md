# A still can be a whole opaque scene (#954)

The seed layout `layout.png` staged through the shipped `still` generator on `google/gemini-nano-banana-3`. Its composition reference makes it full-frame: no background removal, every pixel opaque. Landmarks and tolerances as in [table.md](table.md).

| candidate | size    | pixels not opaque | stone tower    | pond          | landmarks | cost    |
| --------- | ------- | ----------------- | -------------- | ------------- | --------- | ------- |
| 1         | 512x512 | 0                 | 14 px within   | 6.9 px within | kept      | $0.0694 |
| 2         | 512x512 | 0                 | 14.4 px within | 4.9 px within | kept      | $0.0794 |
| 3         | 512x512 | 0                 | 15.3 px within | 5.8 px within | kept      | $0.0655 |
