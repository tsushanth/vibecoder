// Runs the next-step notification job (scripts/next-step-notify.mjs --auto) on the API's own clock, like the other sweeps in server.js
// (tweak reminder, ask sweep, failure rate): once an hour at minute NEXT_STEPS_NOTIFY_MINUTE (default 17).
//
// --auto means: a REAL send only when every gate is open (NEXT_STEPS_NOTIFY_ENABLED is "true" or a start time that has passed, the token
// secret is set, the wording matches the approved fingerprint, the migration is there, the daily cap is not used up, and, while email is on,
// a suppression list loaded). Otherwise it is a dry run that logs one line of counts. Nothing runs at all unless NEXT_STEPS_NOTIFY_ENABLED
// is set to "true", a start time, or "dry" (dry run only); "off" or unset = the sweep is not started.
//
// Stop with one command: flyctl secrets set NEXT_STEPS_NOTIFY_ENABLED=off -a vibecoder-api   (the machine restarts; nothing more is sent).

const HOUR = 60 * 60 * 1000;

/** Whether the hourly sweep should be started at all for this value of NEXT_STEPS_NOTIFY_ENABLED. */
export function sweepWanted(env = process.env) {
    const v = String(env.NEXT_STEPS_NOTIFY_ENABLED ?? '').trim().toLowerCase();
    return v !== '' && v !== 'off' && v !== 'false' && v !== '0' && v !== 'no';
}

/** ms until the next hh:MM (UTC) after `now`. */
export function msUntilMinute(now, minute) {
    const d = new Date(now); d.setUTCSeconds(0, 0); d.setUTCMinutes(minute);
    if (d.getTime() <= now) d.setTime(d.getTime() + HOUR);
    return d.getTime() - now;
}

/**
 * @param {{ env?: object, run?: (argv: string[], env: object, out: Function) => Promise<number>, log?: Function, now?: () => number,
 *           setTimer?: Function }} deps  `run` defaults to the script's main().
 * @returns {{ runOnce: () => Promise<number|null>, stop: () => void } | null} null when the sweep is not wanted.
 */
export function startNextStepNotifySweep({ env = process.env, run = null, log = console.log, now = Date.now, setTimer = setTimeout } = {}) {
    if (!sweepWanted(env)) return null;
    const minute = Math.min(59, Math.max(0, Number.parseInt(env.NEXT_STEPS_NOTIFY_MINUTE ?? '17', 10) || 0));
    let busy = false; let timer = null; let stopped = false;
    const runOnce = async () => {
        if (busy) return null; // a slow run is never overlapped by the next one
        busy = true;
        try {
            const exec = run || (await import('../scripts/next-step-notify.mjs')).main;
            return await exec(['--auto'], env, (line) => { try { log(String(line)); } catch { /* logging only */ } });
        } catch (e) {
            try { log(`[next-step-notify] run failed: ${e?.message || 'error'}`); } catch { /* never throws */ }
            return null;
        } finally { busy = false; }
    };
    const schedule = () => {
        if (stopped) return;
        timer = setTimer(async () => { await runOnce(); schedule(); }, msUntilMinute(now(), minute));
        timer?.unref?.();
    };
    schedule();
    try { log(`[next-step-notify] hourly sweep started at minute ${minute} (NEXT_STEPS_NOTIFY_ENABLED is set)`); } catch { /* logging only */ }
    return { runOnce, stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
}
