# Pixel art at the asked art height (#913)

Asked: art 48 px tall (pass: 40 to 56, one sixth either side) in a 96x96 frame, `style.rendering: "pixel"`, through the shipped `still` generator. A pass is within the band, `pixel-grid` passed, and no grid found again in the delivered PNG.

| model                       | results | passes | within the band | pixel-grid | no grid in the PNG | pixel-fit | redrawn finer | total cost |
| --------------------------- | ------- | ------ | --------------- | ---------- | ------------------ | --------- | ------------- | ---------- |
| openai/gpt-image-2          | 20      | 20     | 20              | 20         | 20                 | 20        | 9             | $0.642     |
| google/gemini-nano-banana-3 | 20      | 20     | 20              | 20         | 20                 | 20        | 0             | $1.466     |

| model                       | subject                      | art size | fit factor | pixel-grid | grid in the PNG | pixel-fit | redrawn | result | cost    |
| --------------------------- | ---------------------------- | -------- | ---------- | ---------- | --------------- | --------- | ------- | ------ | ------- |
| openai/gpt-image-2          | a round clay pot             | 41x46    | -          | true       | none            | true      | 0       | pass   | $0.0189 |
| openai/gpt-image-2          | a wooden barrel              | 44x53    | -          | true       | none            | true      | 0       | pass   | $0.0202 |
| openai/gpt-image-2          | a red mushroom               | 44x46    | -          | true       | none            | true      | 1       | pass   | $0.0515 |
| openai/gpt-image-2          | a small green shrub          | 43x48    | 0.814      | true       | none            | true      | 1       | pass   | $0.0439 |
| openai/gpt-image-2          | a stone lantern              | 23x48    | 0.814      | true       | none            | true      | 0       | pass   | $0.0257 |
| openai/gpt-image-2          | a treasure chest             | 56x48    | 0.842      | true       | none            | true      | 1       | pass   | $0.0546 |
| openai/gpt-image-2          | a blue potion bottle         | 28x41    | -          | true       | none            | true      | 0       | pass   | $0.0203 |
| openai/gpt-image-2          | a wooden signpost            | 40x44    | -          | true       | none            | true      | 0       | pass   | $0.0259 |
| openai/gpt-image-2          | a yellow chick               | 34x45    | -          | true       | none            | true      | 1       | pass   | $0.0366 |
| openai/gpt-image-2          | a grey cat sitting           | 43x56    | -          | true       | none            | true      | 1       | pass   | $0.0527 |
| openai/gpt-image-2          | a garden gnome hat on a post | 21x48    | -          | true       | none            | true      | 0       | pass   | $0.0180 |
| openai/gpt-image-2          | a leafy tree                 | 44x46    | -          | true       | none            | true      | 0       | pass   | $0.0199 |
| openai/gpt-image-2          | a brass key                  | 18x47    | -          | true       | none            | true      | 0       | pass   | $0.0206 |
| openai/gpt-image-2          | a loaf of bread              | 42x48    | 0.787      | true       | none            | true      | 1       | pass   | $0.0429 |
| openai/gpt-image-2          | a watering can               | 54x41    | -          | true       | none            | true      | 0       | pass   | $0.0173 |
| openai/gpt-image-2          | a campfire                   | 44x52    | -          | true       | none            | true      | 1       | pass   | $0.0412 |
| openai/gpt-image-2          | a snail                      | 55x42    | -          | true       | none            | true      | 1       | pass   | $0.0329 |
| openai/gpt-image-2          | an apple                     | 37x42    | -          | true       | none            | true      | 2       | pass   | $0.0566 |
| openai/gpt-image-2          | a wooden chair               | 25x48    | 0.814      | true       | none            | true      | 0       | pass   | $0.0210 |
| openai/gpt-image-2          | a lit candle                 | 19x49    | -          | true       | none            | true      | 0       | pass   | $0.0213 |
| google/gemini-nano-banana-3 | a round clay pot             | 52x56    | -          | true       | none            | true      | 0       | pass   | $0.0841 |
| google/gemini-nano-banana-3 | a wooden barrel              | 38x48    | 0.615      | true       | none            | true      | 0       | pass   | $0.0691 |
| google/gemini-nano-banana-3 | a red mushroom               | 45x48    | 0.667      | true       | none            | true      | 0       | pass   | $0.0837 |
| google/gemini-nano-banana-3 | a small green shrub          | 49x48    | 0.706      | true       | none            | true      | 0       | pass   | $0.0712 |
| google/gemini-nano-banana-3 | a stone lantern              | 25x48    | 0.539      | true       | none            | true      | 0       | pass   | $0.0814 |
| google/gemini-nano-banana-3 | a treasure chest             | 60x49    | -          | true       | none            | true      | 0       | pass   | $0.0689 |
| google/gemini-nano-banana-3 | a blue potion bottle         | 33x48    | 0.787      | true       | none            | true      | 0       | pass   | $0.0724 |
| google/gemini-nano-banana-3 | a wooden signpost            | 37x41    | -          | true       | none            | true      | 0       | pass   | $0.0630 |
| google/gemini-nano-banana-3 | a yellow chick               | 43x55    | -          | true       | none            | true      | 0       | pass   | $0.0737 |
| google/gemini-nano-banana-3 | a grey cat sitting           | 38x48    | 0.8        | true       | none            | true      | 0       | pass   | $0.0762 |
| google/gemini-nano-banana-3 | a garden gnome hat on a post | 19x48    | 0.649      | true       | none            | true      | 0       | pass   | $0.0571 |
| google/gemini-nano-banana-3 | a leafy tree                 | 40x48    | 0.676      | true       | none            | true      | 0       | pass   | $0.0570 |
| google/gemini-nano-banana-3 | a brass key                  | 20x48    | -          | true       | none            | true      | 0       | pass   | $0.0585 |
| google/gemini-nano-banana-3 | a loaf of bread              | 58x40    | -          | true       | none            | true      | 0       | pass   | $0.0663 |
| google/gemini-nano-banana-3 | a watering can               | 61x48    | 0.686      | true       | none            | true      | 0       | pass   | $0.0717 |
| google/gemini-nano-banana-3 | a campfire                   | 37x48    | 0.539      | true       | none            | true      | 0       | pass   | $0.0807 |
| google/gemini-nano-banana-3 | a snail                      | 57x40    | -          | true       | none            | true      | 0       | pass   | $0.0710 |
| google/gemini-nano-banana-3 | an apple                     | 45x48    | 0.676      | true       | none            | true      | 0       | pass   | $0.0702 |
| google/gemini-nano-banana-3 | a wooden chair               | 31x48    | 0.615      | true       | none            | true      | 0       | pass   | $0.1130 |
| google/gemini-nano-banana-3 | a lit candle                 | 17x48    | -          | true       | none            | true      | 0       | pass   | $0.0769 |
