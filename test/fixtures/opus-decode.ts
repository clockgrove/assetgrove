/**
 * Decodes an Ogg Opus file with libopus' independent decoder (`opus-decoder`, a devDependency),
 * every audio packet with no pre-skip applied, so a test checks the padding a file records rather
 * than trusting it. The pages are read by core's own Ogg reader; codec-parser is LGPL.
 */
import { OpusDecoder } from "opus-decoder";
import { oggPackets } from "../../src/audio/vorbis-comments.ts";

export /** Every decoded sample of every audio packet, per channel, at 48 kHz. */
async function decodeOpus(bytes: Uint8Array, channels: number): Promise<Float32Array[]> {
  const decoder = new OpusDecoder({ channels, preSkip: 0 });
  await decoder.ready;
  try {
    const planes: Float32Array[][] = Array.from({ length: channels }, () => []);
    for (const packet of oggPackets(bytes).slice(2)) {
      const { channelData } = decoder.decodeFrame(packet.data);
      channelData.forEach((c, i) => planes[i]!.push(Float32Array.from(c)));
    }
    return planes.map((parts) => {
      const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    });
  } finally {
    decoder.free();
  }
}
