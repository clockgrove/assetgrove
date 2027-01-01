import { createFile } from "mp4box";
import { ProviderError } from "./errors.ts";

/** Remux only video samples so even the resumable call journal contains no soundtrack. */
export function silentVideo(bytes: Uint8Array): Uint8Array {
  const file = createFile();
  const chunks: Buffer[] = [];
  const invalid = () => new ProviderError("The provider returned an unreadable video track.");
  file.onError = () => {
    throw invalid();
  };
  file.onReady = (info) => {
    const track = info.videoTracks[0];
    if (!track) throw invalid();
    file.setSegmentOptions(track.id, null, { nbSamples: 100 });
    const [init] = file.initializeSegmentation("per-track");
    if (!init) throw invalid();
    chunks.push(Buffer.from(init.buffer));
    file.start();
  };
  file.onSegment = (_id, _user, data) => {
    chunks.push(Buffer.from(data));
  };
  file.appendBuffer(Object.assign(new Uint8Array(bytes).buffer, { fileStart: 0 }));
  file.flush();
  if (chunks.length < 2) throw invalid();
  return Buffer.concat(chunks);
}
