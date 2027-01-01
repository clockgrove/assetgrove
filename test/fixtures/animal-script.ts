import person from "./puppet-script.ts";
export default {
  paid: true,
  image: person.image,
  vision({ model }: { model: string }) {
    const first = model.startsWith("google");
    const segment = { top: { x: 0.5, y: 1 / 12 }, bottom: { x: 0.5, y: 11 / 12 } };
    return {
      text: JSON.stringify({
        neck: { x: first ? 0.8 : 0.88, y: 0.1 },
        head: { x: 0.2, y: 0.8 },
        shoulder: { x: 0.8, y: 0.9 },
        farShoulder: { x: 0.7, y: 0.9 },
        hip: { x: 0.3, y: 0.9 },
        farHip: { x: 0.2, y: 0.9 },
        tail: { x: first ? 0 : 0.1, y: 0.55 },
        tailPin: { x: 0.8, y: 0.5 },
        pins: { arm: segment, forearm: segment, thigh: segment, shin: segment },
        sideLegFraction: 0.4,
      }),
    };
  },
};
