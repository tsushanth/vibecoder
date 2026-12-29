// Deploys must not cut requests in flight (29 Dec: an APK export answered HTTP 502 because a deploy stopped the only machine
// mid-request; five deploys in 35 minutes that day). On SIGINT/SIGTERM the server stops taking new connections, lets the
// requests it already has finish (an export takes about a minute, the worker call is capped at 3), then flushes and exits.
// fly.toml pairs this with strategy "bluegreen" (the new machine is healthy and taking traffic before the old one is
// signalled) and a kill_timeout longer than the drain cap, so Fly does not kill the process while it drains.

export const DEFAULT_DRAIN_MS = 170_000;

/** The drain cap from SHUTDOWN_DRAIN_MS (milliseconds); a missing, invalid or negative value gives the default. */
export function drainMsFrom(env = process.env) {
    const raw = env.SHUTDOWN_DRAIN_MS;
    if (raw === undefined || raw === '') return DEFAULT_DRAIN_MS;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DRAIN_MS;
}

/**
 * Stop accepting connections, wait for open requests to finish (at most [drainMs]; then any still open are closed), run
 * [flush], and resolve with 'drained' or 'timeout'. Never rejects. Idle keep-alive sockets are closed at once so they do not
 * hold the drain open.
 */
export function drainServer(server, { drainMs = DEFAULT_DRAIN_MS, flush = async () => {}, log = console.log } = {}) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (reason) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(reason);
        };
        const timer = setTimeout(() => {
            server.closeAllConnections?.();
            finish('timeout');
        }, drainMs);
        server.close(() => finish('drained'));
        server.closeIdleConnections?.();
    }).then(async (reason) => {
        log(`[shutdown] ${reason === 'drained' ? 'open requests finished' : `drain cap ${drainMs} ms reached`}`);
        try { await flush(); } catch { /* flush is best effort */ }
        return reason;
    });
}
