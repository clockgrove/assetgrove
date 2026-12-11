# A still keeps a caller's layout and landmarks (#916)

The seed layout `layout.png` (512x512, seen from above) with two landmarks: stone tower at (384, 128), tolerance 51 px; pond at (128, 384), tolerance 51 px. Each candidate goes through the shipped `still` generator; the shipped landmark check locates each landmark on the decision model.

| model                       | candidates | made | kept every landmark | stone tower within | pond within | total cost |
| --------------------------- | ---------- | ---- | ------------------- | ------------------ | ----------- | ---------- |
| openai/gpt-image-2          | 5          | 5    | 5                   | 5                  | 5           | $1.160     |
| google/gemini-nano-banana-3 | 5          | 5    | 5                   | 5                  | 5           | $0.405     |

| model                       | candidate | stone tower                   | pond                          | result | cost    |
| --------------------------- | --------- | ----------------------------- | ----------------------------- | ------ | ------- |
| openai/gpt-image-2          | 1         | (359.4, 111.6) 29.6 px within | (134.5, 364.2) 20.8 px within | kept   | $0.2313 |
| openai/gpt-image-2          | 2         | (356.8, 126.2) 27.3 px within | (132.8, 362.7) 21.8 px within | kept   | $0.2299 |
| openai/gpt-image-2          | 3         | (350.1, 129.3) 33.9 px within | (131.9, 378.5) 6.7 px within  | kept   | $0.2326 |
| openai/gpt-image-2          | 4         | (375.9, 99.5) 29.6 px within  | (138.3, 356.7) 29.2 px within | kept   | $0.2302 |
| openai/gpt-image-2          | 5         | (373.8, 118.1) 14.2 px within | (134.5, 372.2) 13.5 px within | kept   | $0.2362 |
| google/gemini-nano-banana-3 | 1         | (380.3, 134.5) 7.5 px within  | (130.3, 379.3) 5.2 px within  | kept   | $0.0768 |
| google/gemini-nano-banana-3 | 2         | (376.1, 140.7) 15 px within   | (132.7, 378.8) 7 px within    | kept   | $0.0858 |
| google/gemini-nano-banana-3 | 3         | (378.1, 136) 9.9 px within    | (132.5, 379.9) 6.1 px within  | kept   | $0.0775 |
| google/gemini-nano-banana-3 | 4         | (377.7, 135.7) 9.9 px within  | (131.5, 379.3) 5.9 px within  | kept   | $0.0850 |
| google/gemini-nano-banana-3 | 5         | (377.7, 132.4) 7.7 px within  | (132.4, 380.3) 5.7 px within  | kept   | $0.0800 |
