/**
 * Gives a finished app its preview address when the first attempt did not.
 *
 * The preview deploy runs once, inside the request that marks a project ready, with a 30 s limit and no retry. When the deploy
 * server is slow or the API restarts at that moment the project stays 'ready' with no preview_url and nothing ever tries again
 * (November: 25 of 189 ready apps had neither a preview nor a published address). This sweep retries once, for recent projects only.
 *
 * Eligible: status 'ready', no preview_url, no published_url, no deployments row (never published), and error_reason empty or
 * `PREVIEW_DEPLOY: <code>` (what the request's own failed attempt writes: the common case, so it must be retried), ready between
 * minAgeMs and maxAgeMs ago (projects.updated_at, which the ready update sets; created_at would count the build time and let the sweep
 * race the request's own deploy). Each project is tried by the sweep once: on success preview_url is set; on failure error_reason is
 * set to `PREVIEW_RETRY_FAILED: <code>` (which removes it from the eligible set); on success the stale `PREVIEW_DEPLOY` reason is cleared,
 * so SQL counts of the gap do not include repaired apps. At most `batch` projects per sweep, one sweep per 5 minutes.
 *
 * Several API machines can run this at once. Each row is CLAIMED before it is deployed: one conditional UPDATE (still eligible: no
 * preview_url and a reason that is empty or PREVIEW_DEPLOY) sets `PREVIEW_RETRY_STARTED` and returns the row; the machine that gets
 * no row back skips it. The claim also leaves the eligible set, so a crash between claim and result costs one attempt, not a loop.
 */
import { recordPreviewFailure } from './buildFailure.js';

const MIN = 60_000;
const ELIGIBLE_REASON = 'error_reason.is.null,error_reason.like.PREVIEW_DEPLOY*'; // never retried by the sweep yet: no reason, or the request's own failed attempt

/**
 * @param {{ supabase: any, deploy: (args:{subdomain:string,bundle:string}) => Promise<{ok:boolean,status?:number}>, register?: (subdomain:string, source:{projectId:string,bundle:string}) => Promise<any>, baseDomain?: string, now?: () => number, batch?: number, minAgeMs?: number, maxAgeMs?: number, log?: (m:string)=>void }} deps
 */
export function createPreviewRepair({ supabase, deploy, register = async () => {}, baseDomain = 'vibebuild.cc', now = Date.now, batch = 3, minAgeMs = 3 * MIN, maxAgeMs = 6 * 60 * MIN, log = console.warn }) {
    let running = false;
    return {
        /** @returns {Promise<{ tried: number, repaired: number, failed: number }>} never throws */
        async sweep() {
            const out = { tried: 0, repaired: 0, failed: 0 };
            if (running) return out;
            running = true;
            try {
                const t = now();
                const { data, error } = await supabase.from('projects').select('id, bundle')
                    .eq('status', 'ready').is('preview_url', null).is('published_url', null).or(ELIGIBLE_REASON)
                    .gte('updated_at', new Date(t - maxAgeMs).toISOString()).lte('updated_at', new Date(t - minAgeMs).toISOString())
                    .order('updated_at', { ascending: false }).limit(batch * 3);
                if (error || !Array.isArray(data)) return out; // includes a missing error_reason column: do nothing rather than retry forever
                for (const row of data) {
                    if (out.tried >= batch) break;
                    if (typeof row?.id !== 'string' || typeof row.bundle !== 'string' || !row.bundle) continue;
                    const dep = await supabase.from('deployments').select('id').eq('project_id', row.id).limit(1);
                    if (dep.error || (dep.data && dep.data.length)) continue; // published at some point: not ours to bring back
                    const claim = await supabase.from('projects').update({ error_reason: 'PREVIEW_RETRY_STARTED' })
                        .eq('id', row.id).eq('status', 'ready').is('preview_url', null).or(ELIGIBLE_REASON).select('id');
                    if (claim.error || !Array.isArray(claim.data) || !claim.data.length) continue; // another instance has it, or it is no longer eligible
                    out.tried += 1;
                    const subdomain = `prev-${row.id.substring(0, 8)}`;
                    try {
                        const res = await deploy({ subdomain, bundle: row.bundle });
                        if (!res?.ok) { out.failed += 1; await recordPreviewFailure(supabase, row.id, res?.status ?? 'unknown', { retry: true }); continue; }
                        const upd = await supabase.from('projects').update({ preview_url: `https://${subdomain}.${baseDomain}`, error_reason: null }).eq('id', row.id);
                        if (upd?.error) { out.failed += 1; await recordPreviewFailure(supabase, row.id, 'save_failed', { retry: true }); continue; }
                        out.repaired += 1;
                        await register(subdomain, { projectId: row.id, bundle: row.bundle }).catch(() => {}); // lets the preview use the platform SDK
                    } catch (e) {
                        out.failed += 1;
                        await recordPreviewFailure(supabase, row.id, e?.name || 'unknown', { retry: true });
                    }
                }
                if (out.tried) log(`[preview-repair] tried=${out.tried} repaired=${out.repaired} failed=${out.failed}`);
            } catch (e) {
                log(`[preview-repair] sweep failed: ${e?.name || 'error'}`);
            } finally { running = false; }
            return out;
        },
    };
}

export function startPreviewRepairSweep(repair, intervalMs = 5 * MIN) {
    const t = setInterval(() => { void repair.sweep(); }, intervalMs);
    t.unref?.();
    return t;
}
