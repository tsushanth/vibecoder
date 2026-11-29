// Thread entry for lib/importRunner.js: runs prepareImport off the main thread. Input arrives in workerData, the result goes back by message.
import { workerData, parentPort } from 'node:worker_threads';
import { prepareImport } from './importProject.js';

const { zip, html, title } = workerData;
const r = prepareImport({ zip: zip ? Buffer.from(zip) : undefined, html, title });
parentPort.postMessage(r);
