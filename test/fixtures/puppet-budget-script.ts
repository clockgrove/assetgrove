import script from "./painted-script.ts";
import type { ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";

export default {
  ...script,
  paid: true,
  image(request: ImageRequest) {
    return { ...script.image(request), costUsd: 0.15 };
  },
  vision(request: VisionRequest, index: number) {
    // Use the layout retry and both placement retries to bring the first assembly near the cap.
    if (index === 1) return script.vision({ ...request, prompt: "joined-fixture labels" });
    if (index === 4 || index === 5) return { text: "{" };
    const result = script.vision(request);
    if (index !== 2 || !request.prompt.includes("labels")) return result;
    const labels = JSON.parse(result.text);
    const fault = { fault: "joined petals", omit: "stem", remedy: "paint" };
    labels.assessments = ["shut", "wide"].map((picture) => ({ picture, ...fault }));
    return { text: JSON.stringify(labels) };
  },
};
