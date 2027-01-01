import type { ImageRequest } from "../../src/gateway/provider.ts";
import person, { reply } from "./puppet-script.ts";
const p = (x: number, y: number) => ({ x: x / 1536, y: y / 1024 });
export default {
  paid: true,
  promptPolicy: person.promptPolicy,
  image: (request: ImageRequest) => reply(request, true),
  decide: person.decide,
  vision({ model, maxOutputTokens }: { model: string; maxOutputTokens?: number }) {
    const first = model.startsWith("google");
    const tokens = { reasoning: 15000, output: 15600 };
    if (first && (maxOutputTokens ?? 0) < tokens.output)
      return { text: "{", finishReason: "length" };
    return {
      tokens,
      text: JSON.stringify({
        note: first ? "  Hidden\r\n ankle. " : "Tail " + "x".repeat(196),
        neck: p(1150, 350),
        shoulder: p(1005, 550),
        elbow: p(1005, 730),
        hand: p(1005, 900),
        hip: p(465, 550),
        knee: p(465, 730),
        foot: p(465, 900),
        farHip: p(425, 550),
        farShoulder: p(965, 550),
        tail: p(first ? 220 : 500, 390),
        mouth: { x: 0.88, y: 0.29, width: 0.08, height: 0.09 },
      }),
    };
  },
};
