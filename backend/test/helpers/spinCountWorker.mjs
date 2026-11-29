// A thread that never finishes and counts its loops in shared memory, to prove it is really gone after the time limit.
import { workerData } from 'node:worker_threads';
const c = new Int32Array(workerData.counter);
for (;;) Atomics.add(c, 0, 1);
