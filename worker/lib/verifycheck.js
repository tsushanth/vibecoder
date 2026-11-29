// Static checks for vibe.verify in generated code (email verification and general business-address finding), in the style of
// paynotify.js: a small scanner that judges only what it can read literally. The server enforces every limit anyway; these checks
// exist so the generator is told early, and so an app cannot be built around a call the platform will never have.
import { callsOf, objectLiteral, uses, safe } from './paynotify.js';

const MEMBERS = ['email', 'find', 'report'];
const FIND_KEYS = ['business', 'country', 'website'];
const REPORT_KEYS = ['address', 'outcome'];
const USES_VERIFY = /\bvibe\.verify\b/;
const MEMBER_CALL = /\bvibe\.verify\s*\.\s*([A-Za-z_$][\w$]*)/g;
const DIRECT_CALL = /\bvibe\.verify\s*\(/;

// Only called when the verify flag is on (vibe.js does not call it otherwise).
export function verifyProblems(files) {
    if (!uses(files, USES_VERIFY)) return [];
    const problems = [];
    const once = (msg) => { if (!problems.includes(msg)) problems.push(msg); };
    const bad = new Set();
    for (const [, c] of Object.entries(files).filter(([p, t]) => /\.(html?|js|mjs)$/i.test(p) && p.split('/').pop() !== 'vibe.js' && typeof t === 'string')) {
        for (const m of c.matchAll(MEMBER_CALL)) if (!MEMBERS.includes(m[1])) bad.add(m[1]);
        if (DIRECT_CALL.test(c)) once('vibe.verify is an object, not a function: call vibe.verify.email(address) or vibe.verify.find({ business, country, website })');
    }
    for (const name of bad) once(`vibe.verify.${safe(name)} does not exist: vibe.verify only has email(), find() and report(); there is no bulk, list, export or per-person lookup`);

    const finds = callsOf(files, /\bvibe\.verify\s*\.\s*find\s*\(/g);
    const hasFind = uses(files, /\bvibe\.verify\s*\.\s*find\b/);
    if (hasFind && !uses(files, /\bvibe\.auth\b/)) once('vibe.verify.find only works for a signed-in user but the app never uses vibe.auth: add a sign-in form (vibe.auth.signIn(email)) and call find only for a signed-in user');
    for (const arg of finds) {
        const obj = objectLiteral(arg);
        if (!obj) continue;
        for (const { key } of obj.entries) if (!FIND_KEYS.includes(key)) once(`vibe.verify.find takes only business, country and website: remove "${safe(key)}". It returns a business's general published address (like info@ or contact@) and never a person's address, so there is nothing to pass about a person`);
        if (!obj.spread) for (const need of ['business', 'country']) if (!obj.entries.some((e) => e.key === need)) once(`vibe.verify.find needs ${need}: vibe.verify.find({ business: "<name>", country: "<country>" })`);
    }
    for (const arg of callsOf(files, /\bvibe\.verify\s*\.\s*report\s*\(/g)) {
        const obj = objectLiteral(arg);
        if (!obj) continue;
        for (const { key } of obj.entries) if (!REPORT_KEYS.includes(key)) once(`vibe.verify.report takes only address and outcome: remove "${safe(key)}"`);
    }
    if (!uses(files, /["']unknown["']/)) once('the app calls vibe.verify but never handles the verdict "unknown": it means the check could not be made (the service is not available, or timed out) and the person must be allowed to continue, so write something like if (r.verdict === "unknown") { /* accept the address */ }');
    if (!uses(files, /\.catch\s*\(|\bcatch\s*[({]/)) once('the app calls vibe.verify but never handles errors: add .catch(...) or try/catch and keep the app working when err.status is 429 (free limit reached) or 403 (the app owner is not verified yet); an answer of verdict "unknown" means let the person continue');
    return problems;
}
