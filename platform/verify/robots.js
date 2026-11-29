// A small robots.txt reader (RFC 9309 subset): groups by user-agent, Allow/Disallow with * and $ patterns, longest match wins and
// Allow wins a tie. Our own token is used when a group names it, otherwise the "*" group. No file or an empty group = allowed.
export const BOT_TOKEN = 'vibebuildverify';

function patternToRegExp(p) {
    const anchored = p.endsWith('$');
    const body = (anchored ? p.slice(0, -1) : p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

export function parseRobots(text) {
    const groups = []; let cur = null; let lastWasAgent = false;
    for (const raw of String(text || '').slice(0, 500_000).split(/\r?\n/)) {
        const line = raw.replace(/#.*$/, '').trim();
        const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        const field = m[1].toLowerCase(); const value = m[2].trim();
        if (field === 'user-agent') {
            if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
            cur.agents.push(value.toLowerCase());
            lastWasAgent = true;
        } else if ((field === 'allow' || field === 'disallow') && cur) {
            lastWasAgent = false;
            if (value) cur.rules.push({ allow: field === 'allow', len: value.length, re: patternToRegExp(value) });
            else if (field === 'disallow') cur.rules.push({ allow: true, len: 0, re: /^/ }); // empty Disallow: everything allowed
        } else lastWasAgent = false;
    }
    const own = groups.filter((g) => g.agents.some((a) => a === BOT_TOKEN));
    const star = groups.filter((g) => g.agents.includes('*'));
    const rules = (own.length ? own : star).flatMap((g) => g.rules);
    return {
        allowed(pathAndQuery) {
            let best = null;
            for (const r of rules) {
                if (!r.re.test(pathAndQuery)) continue;
                if (!best || r.len > best.len || (r.len === best.len && r.allow && !best.allow)) best = r;
            }
            return best ? best.allow : true;
        },
    };
}

export const ALLOW_ALL = Object.freeze({ allowed: () => true });
export const DENY_ALL = Object.freeze({ allowed: () => false });
