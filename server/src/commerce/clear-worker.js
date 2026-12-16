import { parentPort, workerData } from "node:worker_threads";
import { makeClear, measureCopy } from "./clear.js";

// One see-through copy, off the main thread (see clear.js); or, with `check`, how big a patch of
// backdrop a copy already made kept (the recheck in showcase.js).
const { file, out, none, frame, check, guard } = workerData;
const made = check ? await measureCopy(check, guard) : await makeClear(file, out, none, { frame, guard });
parentPort?.postMessage(made || {});
