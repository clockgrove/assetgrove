# A still keeps a caller's layout and landmarks (#916)

The seed layout `layout.png` (512x512, seen from above) with two landmarks: stone tower at (384, 128), tolerance 51 px; pond at (128, 384), tolerance 51 px. Each candidate goes through the shipped `still` generator; the shipped landmark check locates each landmark on the decision model.

| model                       | candidates | made | kept every landmark | stone tower within | pond within | total cost |
| --------------------------- | ---------- | ---- | ------------------- | ------------------ | ----------- | ---------- |
| openai/gpt-image-2          | 5          | 5    | 4                   | 4                  | 5           | $1.160     |
| google/gemini-nano-banana-3 | 5          | 5    | 5                   | 5                  | 5           | $0.405     |

| model                       | candidate | stone tower                   | pond                          | result | cost    |
| --------------------------- | --------- | ----------------------------- | ----------------------------- | ------ | ------- |
| openai/gpt-image-2          | 1         | (357.5, 112.8) 30.5 px within | (132.6, 345.3) 39 px within   | kept   | $0.2313 |
| openai/gpt-image-2          | 2         | (320.6, 137.5) 64.1 px out    | (130.4, 355.8) 28.3 px within | moved  | $0.2300 |
| openai/gpt-image-2          | 3         | (342.1, 127.6) 41.9 px within | (131.4, 376.4) 8.3 px within  | kept   | $0.2327 |
| openai/gpt-image-2          | 4         | (377.1, 96) 32.7 px within    | (137.5, 344.2) 40.9 px within | kept   | $0.2302 |
| openai/gpt-image-2          | 5         | (368.3, 118.6) 18.3 px within | (131.9, 373.7) 11 px within   | kept   | $0.2363 |
| google/gemini-nano-banana-3 | 1         | (375.2, 132.7) 10 px within   | (128.2, 376.8) 7.2 px within  | kept   | $0.0769 |
| google/gemini-nano-banana-3 | 2         | (369.9, 145.8) 22.7 px within | (125.8, 377.8) 6.6 px within  | kept   | $0.0858 |
| google/gemini-nano-banana-3 | 3         | (375, 138.4) 13.8 px within   | (129.6, 377.2) 7 px within    | kept   | $0.0775 |
| google/gemini-nano-banana-3 | 4         | (375.5, 137.4) 12.7 px within | (129.3, 376.9) 7.2 px within  | kept   | $0.0850 |
| google/gemini-nano-banana-3 | 5         | (373, 135) 13 px within       | (132, 373.4) 11.3 px within   | kept   | $0.0800 |
