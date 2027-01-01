/** The double hyphen separates two slugs, neither of which can contain it. */
export function pieceId(subject: string, state: string): string {
  return `${subject}--${state}`;
}

/** Locate a generated still on any page of an atlas-pack index. */
export function lookupPiece<T>(
  atlas: {
    textures: readonly {
      image: string;
      frames: readonly { filename: string; frame: T; drawHeight?: number }[];
    }[];
  },
  subject: string,
  state: string,
) {
  const id = pieceId(subject, state);
  for (const page of atlas.textures) {
    const found = page.frames.find((f) => f.filename === id);
    if (found)
      return {
        image: page.image,
        frame: found.frame,
        ...(found.drawHeight !== undefined && { drawHeight: found.drawHeight }),
      };
  }
  return undefined;
}
