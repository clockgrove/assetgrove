import type { Fault } from "./measure.ts";

export function warningLabel(key: string, difference: number) {
  const joint = key.replace(".", " ").replace(/[A-Z]/g, (letter) => " " + letter.toLowerCase());
  return `Warning - readers place the ${joint} joint ${difference.toFixed(1)} px apart`;
}

export function faultLabel({ name, part, value }: Fault) {
  const amount = Math.abs(value).toFixed(1);
  const label = (message: string) => `${name} - ${message}`;
  switch (name) {
    case "proportion":
      return label(`${part} too ${value > 0 ? "wide" : "narrow"} by ${amount} percent`);
    case "height":
      return label(
        `${part} too ${value > 0 ? "tall" : "short"} by ${amount} percent of figure height`,
      );
    case "leg":
      return label(`Too little of the ${part} shows below the coat`);
    case "hand":
      return label(`Hand hangs too low at ${amount} px below the hip`);
    case "shoulders":
      return label(`Shoulder heights differ by ${amount} px`);
    case "shoulder-back":
      return label("Near shoulder needs to sit farther behind the neck");
    case "collar":
      return label(`Gap of ${amount} px between neck and collar`);
    case "body":
      return label(`Visible holes in the ${part} cover ${value} px`);
    case "face":
      return label(`Held object covers ${value} px of the head`);
    case "gap":
      return label(`The ${part} is detached`);
    case "ground":
      return label(`The ${part} foot is ${amount} px above the ground`);
    default:
      return label(`Check the ${part}`);
  }
}
