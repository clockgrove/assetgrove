import { randomBytes } from "node:crypto";
import { sha256Hex } from "../library/canonical.ts";
import { type ArchiveMarkers, StorageError } from "../storage.ts";

// Both sides announce before listing. Whichever starts last must see the other
// until it finishes. Separate immutable completions need no delete permission.
export async function coordinate<T>(
  markers: ArchiveMarkers,
  operation: "publish" | "remove",
  work: () => Promise<T>,
) {
  const other = operation === "publish" ? "remove" : "publish";
  const starts = await markers(operation, "started");
  const finishes = await markers(operation, "finished");
  const id = await starts.put(randomBytes(32));
  try {
    const pending = new Set<string>();
    const conflicts = await markers(other, "started");
    const completed = await markers(other, "finished");
    if (!conflicts.list || !completed.list)
      throw new StorageError("storage_failed", "Cannot list archive operations");
    for await (const hash of conflicts.list()) pending.add(sha256Hex(hash));
    for await (const hash of completed.list()) pending.delete(hash);
    if (pending.size)
      throw new StorageError("storage_failed", `Unfinished archive operation: ${other}`);
    return await work();
  } finally {
    await finishes.put(Buffer.from(id));
  }
}
