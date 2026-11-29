// A small robots.txt reader (RFC 9309 subset): groups by user-agent, Allow/Disallow with * and $ patterns, longest match wins and
// Allow wins a tie. Our own product token is used when a group names it, otherwise the "*" group. No file or an empty group = allowed.
//
// The pattern matcher is NOT a regular expression: the site being read chooses both the robots.txt and the path, and a regex built
// from "*" backtracks exponentially. It splits the pattern at "*" and walks the path once, taking each literal piece at its first
// occurrence (leftmost, which is always enough for a glob without classes), so the work is bounded by pattern length times path
// length, and both are capped below.
export const BOT_TOKEN = 'vibebuildverify';
export const MAX_RULES = 1000;          // rules kept per file (the rest are ignored)
export const MAX_RULE_LENGTH = 512;     // a longer pattern is ignored
export const MAX_PATH_LENGTH = 2048;    // a longer path is never fetched
export const MAX_ROBOTS_BYTES = 500 * 1024;

/** Does the robots pattern match the start of `path`? "$" at the end of the pattern anchors it to the end. */
export function matchRobotsPattern(pattern, path) {
    const anchored = pattern.endsWith('$');
    const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
    if (!path.startsWith(parts[0])) return false;
    if (parts.length === 1) return anchored ? path === parts[0] : true;
    let pos = parts[0].length;
    for (let i = 1; i < parts.length - 1; i++) {
        const idx = path.indexOf(parts[i], pos);
        if (idx < 0) return false;
        pos = idx + parts[i].length;
    }
    const last = parts[parts.length - 1];
    if (anchored) return path.length - last.length >= pos && path.endsWith(last);
    return last === '' || path.indexOf(last, pos) >= 0;
}

// "VibeBuildVerify/1.0" and "vibebuildverify" are the same product token; "vibebuildverifyx" is not.
const tokenOf = (agent) => agent.split(/[\s/]/)[0].toLowerCase();

export function parseRobots(text) {
    const groups = []; let cur = null; let lastWasAgent = false; let kept = 0;
    for (const raw of String(text || '').slice(0, MAX_ROBOTS_BYTES).split(/\r\n|\r|\n/)) {
        const line = raw.replace(/#.*$/, '').trim();
        const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        const field = m[1].toLowerCase(); const value = m[2].trim();
        if (field === 'user-agent') {
            if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
            cur.agents.push(tokenOf(value));
            lastWasAgent = true;
        } else if ((field === 'allow' || field === 'disallow') && cur) {
            lastWasAgent = false;
            if (kept >= MAX_RULES) continue;
            if (value.length > MAX_RULE_LENGTH) continue;
            kept += 1;
            if (value) cur.rules.push({ allow: field === 'allow', len: value.length, pattern: value });
            else if (field === 'disallow') cur.rules.push({ allow: true, len: 0, pattern: '' }); // empty Disallow: everything allowed
        } else lastWasAgent = false;
    }
    const own = groups.filter((g) => g.agents.includes(BOT_TOKEN));
    const star = groups.filter((g) => g.agents.includes('*'));
    const rules = (own.length ? own : star).flatMap((g) => g.rules);
    return {
        allowed(pathAndQuery) {
            const path = String(pathAndQuery);
            if (path.length > MAX_PATH_LENGTH) return false;
            let best = null;
            for (const r of rules) {
                if (!matchRobotsPattern(r.pattern, path)) continue;
                if (!best || r.len > best.len || (r.len === best.len && r.allow && !best.allow)) best = r;
            }
            return best ? best.allow : true;
        },
    };
}

export const ALLOW_ALL = Object.freeze({ allowed: () => true });
export const DENY_ALL = Object.freeze({ allowed: () => false });
