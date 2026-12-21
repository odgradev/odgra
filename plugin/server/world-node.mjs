// One Node thread is one world. It mimics a browser Worker so both places run the same engine file.
import { parentPort, workerData } from "node:worker_threads";
globalThis.ODGRA_VM = workerData.vm;
globalThis.postMessage = (d, t) => parentPort.postMessage(d, t);
let f;
Object.defineProperty(globalThis, "onmessage", {
  configurable: true,
  get: () => f,
  set: (v) => {
    f = v;
  },
});
const early = [];
parentPort.on("message", (d) => (f ? f({ data: d }) : early.push(d)));
await import(workerData.world);
for (const d of early.splice(0)) f({ data: d });
