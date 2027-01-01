import type { Fault } from "./measure.ts";
import type { Rig } from "./runtime.ts";

function piece(key: string) {
  const names: Record<string, string> = {
    arm: "upper front leg",
    forearm: "lower front leg",
    thigh: "upper hind leg",
    shin: "lower hind leg",
  };
  return names[key] ?? key;
}

export function warningLabel(key: string, difference: number) {
  const joint = key
    .split(".")
    .map(piece)
    .join(" ")
    .replace(/[A-Z]/g, (letter) => " " + letter.toLowerCase());
  return `Warning - readers place the ${joint} joint ${difference.toFixed(1)} px apart`;
}

export function faultLabels(rig: Rig, faults: Fault[]) {
  return faults.map((fault) => faultLabel(fault, rig.quadruped));
}

function faultLabel({ name, part, value }: Fault, animal = false) {
  if (name === "repaint") {
    if (part === "thigh") part = animal ? "hind leg" : "leg";
    else if (animal && part === "arm") part = "front leg";
  } else if (animal) part = piece(part);
  const label = (message: string) => `${name} - ${message}`;
  switch (name) {
    case "missing":
      return label(`Missing ${part} paint`);
    case "silhouette":
      return label(`Missing or moved paint near the ${part}, outline overlap ${value.toFixed(1)}%`);
    case "repaint":
      return label(`Repaint the ${part}`);
    case "body":
      return label(`Visible holes in the ${part} cover ${value} px`);
    case "face":
      return label(`Held object covers ${value} px of the head`);
    case "reach":
      return label(`Check the ${part} joint. The paw cannot follow the stride`);
    case "gap":
      return label(`The ${part} is detached`);
    default:
      return label(`Check the ${part}`);
  }
}
