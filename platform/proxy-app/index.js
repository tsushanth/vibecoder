// Process entry point for the vibe-proxy Fly app. Everything testable lives in config.js and start.js.
import { loadConfig } from './config.js';
import { startServer } from './start.js';
import { createErrorReporter } from './report.js';

const errorReport = createErrorReporter();

let config;
try { config = loadConfig(process.env); } catch (e) { console.error(`vibe-proxy: ${e.message}`); process.exit(1); }

let app;
try { app = await startServer(config); } catch (e) { console.error(`vibe-proxy: ${e.message}`); process.exit(1); }
console.log(JSON.stringify({ ts: new Date().toISOString(), event: 'started', port: app.port, baseDomain: config.baseDomain }));

let stopping = false;
async function stop(signal) {
    if (stopping) return;
    stopping = true;
    console.log(JSON.stringify({ ts: new Date().toISOString(), event: 'stopping', signal }));
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try { await app.close(); } finally { process.exit(0); }
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
// An unhandled rejection is reported (backend_error, flow "process unhandledRejection") and the process keeps serving, as before.
process.on('unhandledRejection', (e) => { console.error('vibe-proxy: unhandled rejection', String(e?.name || 'Error').slice(0, 40)); errorReport.process('unhandledRejection', e); });
// An uncaught exception leaves the process in an unknown state: report it as a crash (2.5 s at most), then exit 1 like Node's default.
process.on('uncaughtException', (e) => { console.error('vibe-proxy: uncaught exception', String(e?.name || 'Error').slice(0, 40)); errorReport.crash('uncaughtException', e).finally(() => process.exit(1)); });
