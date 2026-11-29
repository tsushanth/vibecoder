// Direct generation: a chain of models, one request each, automated checks, one fix pass, next model on failure.
import { parseFiles } from './files.js';
import { staticChecks } from './checks.js';

export const FORMAT = `

## OUTPUT FORMAT (overrides any instruction about using tools)
You cannot run tools. Reply with ONLY the project files, each COMPLETE, in this exact form:
<file path="index.html">
...full contents...
</file>
Emit every file in full (no ellipsis, no placeholders). index.html is required for a new app. For an edit, return only the files you changed or added, each complete. No text outside the <file> blocks. Do not write vibedata.js or vibe.js (the platform provides them).`;

export const BUILD_RULES = `IMPORTANT RULES:
- index.html is the entry point; every function fully implemented, no stubs or TODOs
- All assets inline (SVG, CSS, canvas), no external resources
- Wire up EVERY button, link and interactive element with working handlers
- Complete game loops, full form validation and result display where relevant
- Use localStorage to persist user data where it makes sense
- A [SECRET:NAME] placeholder in the request stands for a credential the creator stored in the platform vault: never write the placeholder or any key value into the app's code
- Make sensible assumptions and never ask the user questions; if the request is unsafe or impossible as stated (for example real-money trading or live third-party data), build the closest safe, useful, self-contained version such as a simulator and say so inside the app`;

// Text added to a new-app request when the creator reviewed a plan (flag PLAN_USED_ENABLED). Absent otherwise.
export function planBlock(plan) {
    if (!plan || !Array.isArray(plan.features) || !plan.features.length) return '';
    // Defence in depth: each item stays on one line whatever the caller passed (buildreport.js guardPlan is what refuses and cleans plans).
    const line = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
    return `\n\nThe creator reviewed this plan before building. Treat it as the list of requirements:\nSummary: ${line(plan.summary)}\nFeatures:\n${plan.features.map((f) => `- ${line(f)}`).join('\n')}\nStyle: ${line(plan.style)}\nImplement every feature that a self-contained single-file web app can really deliver. For anything that cannot be delivered (real payments, push notifications, accounts or shared data unless the platform rules above provide them), build the closest safe self-contained version and say so inside the app instead of faking it.`;
}

const IMAGE_NOTE = '\n\nA reference picture is attached. Use it as visual inspiration for layout, colours and style. Do not embed or link the picture in the app: recreate what you need with CSS, SVG or canvas.';

/** plan: optional { summary, features[], style }. image: optional { dataUrl } for a model that accepts images. Both are absent in the default flow, which then builds exactly the same messages as before. */
export function buildMessages({ rules, kind = 'generate', prompt, existing = null, plan = null, image = null }) {
    const system = `${rules}${FORMAT}`;
    if (kind === 'generate') {
        const text = `Create a complete web application for this user request: "${String(prompt).trim()}"${planBlock(plan)}${image ? IMAGE_NOTE : ''}\n\nRead the project rules above carefully.\n\n${BUILD_RULES}`;
        return [
            { role: 'system', content: system },
            { role: 'user', content: image ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: image.dataUrl } }] : text },
        ];
    }
    const current = Object.entries(existing || {}).map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');
    return [
        { role: 'system', content: system },
        { role: 'user', content: `A user wants this change to the existing web application: "${String(prompt).trim()}"\n\nCURRENT FILES:\n${current}\n\nReturn only the files you change or add, each complete, keeping everything that already works.\n\n${BUILD_RULES}` },
    ];
}

const fixPrompt = (problems) => `Automated checks found these problems:\n- ${problems.join('\n- ')}\n\nReturn the COMPLETE corrected project in the same <file> block format. Emit all files in full.`;

async function evaluate({ text, kind, existing, check, scan }) {
    const { files } = parseFiles(text);
    if (!Object.keys(files).length) {
        return { ok: false, cause: /<file\b/i.test(text || '') ? 'no_files' : 'declined_text', problems: ['no usable file blocks in the reply'], files };
    }
    const merged = kind === 'generate' ? files : { ...(existing || {}), ...files };
    const c = await check(merged);
    if (!c.ok) return { ok: false, cause: 'check_failed', problems: c.problems, files, merged, runtime: c.runtime };
    // Safety scan (hardcoded secrets, outside requests) runs only on a draft that already passed the normal checks, and its
    // findings (kind, file, line; never values) go through the same fix pass.
    const s = scan ? await scan(merged) : { ok: true };
    return s.ok ? { ok: true, files, merged, runtime: c.runtime } : { ok: false, cause: 'scan_failed', problems: s.problems, files, merged, runtime: c.runtime };
}

/**
 * Returns { ok:true, files, model, attempts, costUsd, fixes } or { ok:false, cause, attempts, costUsd }.
 * `files` is the full project (existing files merged with the model's changes for edits).
 * Optional, all off by default (the result is then exactly as before):
 *   onEvent({ type: 'generating' | 'checking' | 'repairing', ... }): what the build actually did, as it happens. Never affects the build.
 *   plan: the plan the creator reviewed (added to the request). image + visionModels: a reference picture, sent only to models in visionModels.
 * A passing result also carries `runtime` (what the browser check said, when the check reports it) and `imageUsed` (when an image was offered).
 */
export async function generateApp({ prompt, kind = 'generate', existing = null, llm, models, rules, check = staticChecks, scan = null, maxFixPasses = 1, deadlineMs = 480000, maxCalls = 4, now = () => Date.now(), onEvent = null, plan = null, image = null, visionModels = null }) {
    const emit = (e) => { if (!onEvent) return; try { onEvent(e); } catch { /* progress reporting must never touch the build */ } };
    const attempts = [];
    let costUsd = 0;
    let calls = 0;
    const deadline = now() + deadlineMs;
    for (const model of models) {
        if (deadline - now() < 15000) { attempts.push({ model, cause: 'timeout', error: 'build time budget used up' }); break; }
        if (calls >= maxCalls) { attempts.push({ model, cause: 'budget', error: 'call limit reached for this build' }); break; }
        if (llm.isOpen?.(model)) { attempts.push({ model, skipped: 'breaker open' }); continue; }
        const sendImage = image && kind === 'generate' && visionModels?.has(model) ? image : null;
        const messages = buildMessages({ rules, kind, prompt, existing, plan, image: sendImage });
        let res;
        try {
            calls += 1;
            emit({ type: 'generating', model, call: calls });
            res = await llm.chat({ model, messages, deadline });
        } catch (e) {
            const cause = e?.name === 'BudgetExceededError' ? 'budget' : e?.deadline ? 'timeout' : 'provider_error';
            attempts.push({ model, cause, error: String(e.message).slice(0, 120) });
            if (cause === 'budget' || cause === 'timeout') break;
            continue;
        }
        costUsd += res.costUsd || 0;
        emit({ type: 'checking', model });
        let outcome = await evaluate({ text: res.text, kind, existing, check, scan });
        let fixes = 0;
        while (!outcome.ok && outcome.cause !== 'declined_text' && fixes < maxFixPasses && calls < maxCalls) {
            fixes += 1;
            calls += 1;
            emit({ type: 'repairing', model, cause: outcome.cause, problems: (outcome.problems || []).length });
            messages.push({ role: 'assistant', content: res.text }, { role: 'user', content: fixPrompt(outcome.problems) });
            try {
                res = await llm.chat({ model, messages, deadline });
            } catch (e) {
                outcome = { ok: false, cause: e?.deadline ? 'timeout' : 'provider_error', problems: [String(e.message).slice(0, 120)] };
                break;
            }
            costUsd += res.costUsd || 0;
            emit({ type: 'checking', model, afterRepair: true });
            outcome = await evaluate({ text: res.text, kind, existing, check, scan });
        }
        attempts.push({ model, ok: outcome.ok, cause: outcome.ok ? 'ok' : outcome.cause, problems: (outcome.problems || []).slice(0, 3), fixes });
        if (outcome.ok) {
            const ok = { ok: true, files: outcome.merged || outcome.files, model, attempts, costUsd, fixes };
            if (outcome.runtime) ok.runtime = outcome.runtime;
            if (image) ok.imageUsed = !!sendImage;
            return ok;
        }
    }
    const causes = attempts.map((a) => a.cause);
    const cause = causes.includes('scan_failed') ? 'scan_failed' : causes.includes('check_failed') ? 'check_failed' : causes.includes('declined_text') ? 'declined_text'
        : causes.includes('no_files') ? 'no_files' : causes.includes('timeout') ? 'timeout' : causes.includes('budget') ? 'budget' : 'provider_error';
    return { ok: false, cause, attempts, costUsd };
}
