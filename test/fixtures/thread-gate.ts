/**
 * A gate between a test and a provider script that may run on another thread of the process, where
 * `globalThis` is not shared. The script embeds `script` (it defines `reach()` and `opened`, a
 * promise that resolves once the test calls `open()`); the test awaits `reached(n)` and calls `open()`.
 */
import { randomUUID } from "node:crypto";

export function threadGate() {
  const name = randomUUID();
  const channel = new BroadcastChannel(`${name}.reached`);
  const reaches: { promise: Promise<void>; resolve: () => void }[] = [];
  const nth = (n: number) => {
    while (reaches.length < n) {
      let resolve!: () => void;
      reaches.push({ promise: new Promise<void>((done) => (resolve = done)), resolve });
    }
    return reaches[n - 1]!;
  };
  let count = 0;
  channel.onmessage = () => nth(++count).resolve();
  channel.unref();
  return {
    /** Resolves on the nth `reach()` of the script (the first by default). */
    reached: (n = 1) => nth(n).promise,
    open() {
      const opener = new BroadcastChannel(`${name}.open`);
      opener.postMessage("open");
      opener.close();
    },
    close: () => channel.close(),
    script: `const reachedChannel = new BroadcastChannel(${JSON.stringify(`${name}.reached`)});
const openChannel = new BroadcastChannel(${JSON.stringify(`${name}.open`)});
// One turn more, so what the server posted to the thread before the gate opened (a task's
// cancellation) arrives first, as it did when both ran on one thread.
const opened = new Promise((done) => (openChannel.onmessage = () => (openChannel.close(), setImmediate(done))));
openChannel.unref();
reachedChannel.unref();
const reach = () => reachedChannel.postMessage("reached");
`,
  };
}
