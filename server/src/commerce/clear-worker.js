import { parentPort, workerData } from "node:worker_threads";
import { makeClear } from "./clear.js";

// One see-through copy, off the main thread (see clear.js).
const { file, out, none, frame } = workerData;
const made = await makeClear(file, out, none, { frame });
parentPort?.postMessage(made || {});
