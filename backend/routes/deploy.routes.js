import { deployServerHeaders } from '../lib/deployServerAuth.js';
import { isReservedSubdomain } from '../services/reservedSubdomains.js';
import express from 'express';
import crypto from 'crypto';
import { reportFailure } from '../lib/failureReporter.js';
import { supabase } from '../config/database.js';
import { getActiveDomainMap } from '../services/domainService.js';
import { WORKER_URL, WORKER_SECRET } from '../config/constants.js';
import { requireSecret } from '../lib/requireSecret.js';
import { registerDeployedApp, disableDeployedApp } from '../services/appRegistry.js';
import { applyTierLimits } from '../services/tierSync.js';
import { syncVerifyForDeploy } from '../services/verifyUnlock.js';
import { getSubscriptionStatus } from '../services/subscriptionService.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { costGuard, sendRefusal } from '../lib/costGuard.js';
import { denyUnlessActor } from '../lib/actAs.js';
import { removeSites, projectSiteSubdomains } from '../lib/siteRemoval.js';
import { appEvents, sourceFromRequest } from '../lib/appEventsInstance.js';
import { promoBarControlEnabled, parsePromoBarBody } from '../lib/promoBarControl.js';

const DEPLOY_SERVER_URL = process.env.DEPLOY_SERVER_URL || 'http://localhost:4000';
const INTERNAL_SECRET = requireSecret('INTERNAL_SECRET');

const router = express.Router();

// Preview deploy - creates a temporary deployment for iOS preview (no DB record)
router.post('/preview', async (req, res) => {
    try {
        const { bundle } = req.body;
        if (!bundle) return res.status(400).json({ error: 'bundle is required' });
        // Unauthenticated upload to the deploy server: a per-address window and a size cap. A generated app (a zip of its files, base64) can carry
        // images; 30 million characters (a 22 MB zip) is far above any real app and under the 50 MB body limit in server.js.
        if (typeof bundle !== 'string' || bundle.length > 30_000_000) return res.status(413).json({ error: 'That app is too large to preview.' });
        const gate = costGuard.precheckIp('preview', { req });
        if (!gate.ok) return sendRefusal(res, gate);

        // Generate a random preview subdomain
        const previewId = crypto.randomBytes(8).toString('hex');
        const subdomain = `preview-${previewId}`;

        // Send to deploy server
        const deployResponse = await fetch(`${DEPLOY_SERVER_URL}/deploy`, {
            method: 'POST',
            headers: deployServerHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ subdomain, bundle })
        });

        if (!deployResponse.ok) {
            const err = await deployResponse.json().catch(() => ({}));
            return res.status(500).json({ error: err.error || 'Preview deployment failed' });
        }

        // Use path-based URL (works without wildcard DNS setup)
        const url = `${DEPLOY_SERVER_URL}/p/${subdomain}/`;
        res.json({ success: true, url, subdomain });
    } catch (error) {
        console.error('Preview deploy error:', error);
        res.status(500).json({ error: 'Preview deployment failed' });
    }
});

router.post('/:projectId/deploy', async (req, res) => {
    try {
        const { projectId } = req.params;
        const { userId, subdomain } = req.body;
        if (!userId || !subdomain) return res.status(400).json({ error: 'userId and subdomain are required' });

        // The id in the body is not proof (creator ids are public): a real account must send its own token, which must be this user's.
        // Anonymous device ids have no account to protect and still publish without one. Checked before any project is read or deployed.
        if (await denyUnlessActor(req, res, userId, { verifyUser: req.app.locals.verifyUser || verifiedUserId })) return;

        // Validate subdomain
        if (!/^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/.test(subdomain)) {
            return res.status(400).json({ error: 'Invalid subdomain. Use lowercase letters, numbers, and hyphens.' });
        }

        if (isReservedSubdomain(subdomain)) return res.status(400).json({ error: 'That name is reserved. Please choose another subdomain.' });

        // Check subdomain availability
        const { data: existing } = await supabase
            .from('deployments')
            .select('id')
            .eq('subdomain', subdomain)
            .neq('project_id', projectId)
            .single();

        if (existing) return res.status(409).json({ error: 'This subdomain is already taken by another project. If it\'s yours, remove it first from that project, then try again.' });

        // Get project
        const { data: project, error: projectError } = await supabase
            .from('projects')
            .select('bundle, creator_id, github_repo')
            .eq('id', projectId)
            .single();

        if (projectError || !project) return res.status(404).json({ error: 'Project not found' });
        if (project.creator_id !== userId) return res.status(403).json({ error: 'Not authorized' });

        // Confirming a destructive schema change (dropping tables or columns) needs more than the body's userId: the caller's verified
        // Supabase token must belong to the project's owner. Refused before anything is deployed.
        let allowDestructive = false;
        if (req.body.allowDestructiveSchema === true) {
            const verified = await (req.app.locals.verifyUser || verifiedUserId)(req);
            if (!verified || verified !== project.creator_id) return res.status(403).json({ error: 'destructive_confirmation_requires_owner' });
            allowDestructive = true;
        }

        // Always fetch latest bundle from git if repo exists, fallback to DB bundle
        let bundle = project.bundle;
        if (project.github_repo) {
            try {
                const workerRes = await fetch(`${WORKER_URL}/bundle/${project.github_repo}`, {
                    headers: { 'x-worker-secret': WORKER_SECRET },
                    signal: AbortSignal.timeout(60000)
                });
                if (workerRes.ok) {
                    const result = await workerRes.json();
                    bundle = result.bundle;
                    console.log(`[deploy] Fetched latest bundle from git for ${projectId} (commit: ${result.commitSha?.substring(0, 7)})`);
                    // Cache it back to DB so future deploys are instant even if the worker is unreachable
                    if (bundle) {
                        await supabase.from('projects').update({ bundle }).eq('id', projectId);
                    }
                } else {
                    console.warn(`[deploy] Worker bundle fetch failed (${workerRes.status}), falling back to DB bundle`);
                }
            } catch (err) {
                console.warn(`[deploy] Worker bundle fetch error: ${err.message}, falling back to DB bundle`);
            }
        }

        if (!bundle) return res.status(400).json({ error: 'No bundle available for this project' });

        // Send to deploy server
        const deployResponse = await fetch(`${DEPLOY_SERVER_URL}/deploy`, {
            method: 'POST',
            headers: deployServerHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ subdomain, bundle })
        });

        if (!deployResponse.ok) {
            const err = await deployResponse.json().catch(() => ({}));
            return res.status(500).json({ error: err.error || 'Deployment failed' });
        }

        // Upsert deployment record (conflict on subdomain which has the UNIQUE constraint)
        const { error: upsertError } = await supabase.from('deployments').upsert({
            project_id: projectId,
            user_id: userId,
            subdomain,
            bundle,
            status: 'active',
            deployed_at: new Date().toISOString()
        }, { onConflict: 'subdomain' });
        if (upsertError) {
            console.error('[deploy] deployments upsert error:', upsertError);
            reportFailure('deploy:record_upsert', new Error('deployments upsert failed'), { code: String(upsertError.code ?? '').slice(0, 20) });
        }

        // Update project with published URL and clean up preview
        const url = `https://${subdomain}.vibebuild.cc`;
        const { data: proj } = await supabase.from('projects').select('preview_url').eq('id', projectId).single();
        await supabase.from('projects').update({ published_url: url, preview_url: null }).eq('id', projectId);

        // Clean up preview deployment files (fire-and-forget)
        if (proj?.preview_url) {
            const previewSubdomain = proj.preview_url.replace('https://', '').split('.')[0];
            fetch(`${DEPLOY_SERVER_URL}/cleanup`, {
                method: 'POST',
                headers: deployServerHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ subdomain: previewSubdomain })
            }).catch(() => {});
            console.log(`[deploy] Cleaned up preview: ${previewSubdomain}`);
        }

        // Make the app known to the platform proxy (vibe.api / vibe.ai). Best effort: never fails the deploy.
        // A vibe.schema.json in the bundle is applied to the app's database; destructive changes only when the creator confirmed.
        const result = {};
        await registerDeployedApp(req.app.locals.proxyAdmin, subdomain, undefined, { projectId, bundle, allowDestructive, result });
        // The plan sets the size of the app's usage caps (Free defaults, Pro and Team larger). Never fails the deploy.
        try { await applyTierLimits(req.app.locals.proxyAdmin, subdomain, (await getSubscriptionStatus(userId)).tier); } catch { /* the periodic sweep corrects it */ }
        // vibe.verify: record that this app uses it and unlock it for a verified creator. No-op unless VIBE_VERIFY_ENABLED is "true". Never fails the deploy.
        try { await syncVerifyForDeploy({ supabase, proxyAdmin: req.app.locals.proxyAdmin, userId, subdomain, bundle }); } catch { /* the periodic sweep corrects the unlock */ }

        appEvents.emit('publish', { userId, props: { source: sourceFromRequest(req), via: req.body?.via } }); // via: next_step | reminder | manual (the app says where the tap was)
        res.json({ success: true, url, ...(result.schemaStatus ? { schemaStatus: result.schemaStatus } : {}), ...(result.jobsStatus ? { jobsStatus: result.jobsStatus } : {}), ...(result.schemaStatus === 'needs_confirmation' ? { destructive: result.destructive || [] } : {}) });
    } catch (error) {
        console.error('Deploy error:', error);
        res.status(500).json({ error: 'Deployment failed' });
    }
});

router.delete('/:projectId/deploy', async (req, res) => {
    try {
        const { projectId } = req.params;
        const userId = req.body?.userId;
        if (!userId || typeof userId !== 'string') return res.status(400).json({ error: 'userId is required' });

        // The id in the body is not proof (creator ids are public): a real account must send its own token, which must be this user's.
        if (await denyUnlessActor(req, res, userId, { verifyUser: req.app.locals.verifyUser || verifiedUserId })) return;

        const { data: project, error: projectError } = await supabase.from('projects').select('creator_id').eq('id', projectId).single();
        if (projectError || !project) return res.status(404).json({ error: 'Project not found' });
        if (project.creator_id !== userId) return res.status(403).json({ error: 'Only the project creator can unpublish this project' });

        // Rows of any status are read, so repeating an unpublish that could not reach the deploy server tries the removal again.
        const { data: deployed } = await supabase.from('deployments').select('subdomain').eq('project_id', projectId).eq('user_id', userId);
        await supabase.from('deployments').update({ status: 'deleted' }).eq('project_id', projectId).eq('user_id', userId);
        await supabase.from('projects').update({ published_url: null }).eq('id', projectId);

        for (const d of deployed || []) await disableDeployedApp(req.app.locals.proxyAdmin, d.subdomain);

        // Take the site itself down. A deploy-server failure must not undo the unpublish; the caller is told so it can retry.
        const { failed } = await removeSites(projectSiteSubdomains({ deployments: deployed }));
        appEvents.emit('unpublish', { userId, props: { source: sourceFromRequest(req) } });
        res.json({ success: true, ...(failed.length ? { siteRemoval: 'failed' } : {}) });
    } catch (error) {
        console.error('Undeploy error:', error);
        res.status(500).json({ error: 'Failed to remove deployment' });
    }
});

// With the promo-bar control on, a project can have more than one deployment row (unpublish keeps the old row as 'deleted', and republishing
// under a new name adds another). The current one is the active row, else the newest. Returns { row } or { error }.
async function currentDeployment(projectId, cols) {
    const { data, error } = await supabase.from('deployments').select(cols).eq('project_id', projectId).order('deployed_at', { ascending: false }).limit(5);
    if (error) return { error };
    const list = Array.isArray(data) ? data : [];
    return { row: list.find((r) => r.status === 'active') || list[0] || null };
}

const OLD_COLS = 'id, subdomain, status, deployed_at, ads_enabled';
let warnedMissingPromoColumn = false;

router.get('/:projectId/deploy', async (req, res) => {
    try {
        const { projectId } = req.params;
        // The hide_promo_bar column is read only while the control is on, so the response (and the query) are unchanged while it is off.
        let control = promoBarControlEnabled();
        let data;
        if (!control) {
            ({ data } = await supabase.from('deployments').select(OLD_COLS).eq('project_id', projectId).single());
        } else {
            let found = await currentDeployment(projectId, `${OLD_COLS}, hide_promo_bar`);
            if (found.error) {
                // Most likely the migration is not applied yet. Never make published apps look unpublished: read the old columns, offer no control.
                if (!warnedMissingPromoColumn) { warnedMissingPromoColumn = true; console.warn('[promo-bar] could not read deployments.hide_promo_bar; is the migration applied?', found.error.code || ''); }
                control = false;
                found = await currentDeployment(projectId, OLD_COLS);
            }
            data = found.row;
        }

        if (!data) return res.json({ success: true, deployed: false });

        res.json({
            success: true,
            deployed: data.status === 'active',
            deploymentId: data.id,
            subdomain: data.subdomain,
            url: `https://${data.subdomain}.vibebuild.cc`,
            deployedAt: data.deployed_at,
            adsEnabled: data.ads_enabled || false,
            ...(control ? { promoBarControl: true, promoBarHidden: data.hide_promo_bar === true } : {}),
            ...(!control && promoBarControlEnabled() ? { promoBarControl: false } : {})
        });
    } catch (error) {
        res.status(500).json({ error: 'Failed to check deployment' });
    }
});

// Toggle ads for a deployment
router.post('/:projectId/ads', async (req, res) => {
    try {
        const { projectId } = req.params;
        const { userId, enabled } = req.body;

        if (!userId) return res.status(400).json({ error: 'userId is required' });
        if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled (boolean) is required' });
        if (await denyUnlessActor(req, res, userId, { verifyUser: req.app.locals.verifyUser || verifiedUserId })) return;

        // Verify ownership
        const { data: project } = await supabase.from('projects').select('creator_id').eq('id', projectId).single();
        if (!project || project.creator_id !== userId) return res.status(403).json({ error: 'Not authorized' });

        // Update deployment
        const { error } = await supabase.from('deployments').update({ ads_enabled: enabled }).eq('project_id', projectId);
        if (error) throw error;

        console.log(`[ads] ${enabled ? 'Enabled' : 'Disabled'} ads for project ${projectId}`);
        res.json({ success: true, adsEnabled: enabled });
    } catch (error) {
        console.error('[ads] Error:', error.message);
        res.status(500).json({ error: 'Failed to update ads setting' });
    }
});

// Internal endpoint for deploy server to fetch domain map
router.get('/internal/domain-map', async (req, res) => {
    try {
        const secret = req.headers['x-internal-secret'];
        if (secret !== INTERNAL_SECRET) {
            return res.status(401).json({ error: 'Unauthorized' });
        }

        const mappings = await getActiveDomainMap();
        res.json({ success: true, mappings });
    } catch (error) {
        console.error('Domain map error:', error);
        res.status(500).json({ error: 'Failed to fetch domain map' });
    }
});

// Hide or show the "Built with VibeBuild" bar on the creator's published app. Off unless VIBEBUILD_PROMO_BAR_CONTROL is on.
router.post('/:projectId/promo-bar', async (req, res) => {
    if (!promoBarControlEnabled()) return res.status(404).json({ error: 'Not found' });
    try {
        const { projectId } = req.params;
        const { userId } = req.body || {};
        if (!userId || typeof userId !== 'string') return res.status(400).json({ error: 'userId is required' });
        const parsed = parsePromoBarBody(req.body);
        if (parsed.error) return res.status(400).json({ error: parsed.error });
        // strict: a verified token for this exact id, even for an anonymous device id. Hiding the bar also hides the branded takedown route,
        // so it is not open to anyone who merely knows a creator id (creator ids are public).
        if (await denyUnlessActor(req, res, userId, { verifyUser: req.app.locals.verifyUser || verifiedUserId, strict: true })) return;

        const { data: project } = await supabase.from('projects').select('creator_id').eq('id', projectId).single();
        if (!project || project.creator_id !== userId) return res.status(403).json({ error: 'Not authorized' });

        // Only a published app has a page to change; with several rows for the project, the active one is used.
        const { row: deployment } = await currentDeployment(projectId, 'id, status');
        if (!deployment || deployment.status !== 'active') return res.status(409).json({ error: 'Publish the app first' });

        const { error } = await supabase.from('deployments').update({ hide_promo_bar: parsed.hidden }).eq('id', deployment.id);
        if (error && (error.code === '42703' || /hide_promo_bar/.test(error.message || ''))) return res.status(503).json({ error: 'This setting is not available yet' });
        if (error) throw error;
        res.json({ success: true, promoBarHidden: parsed.hidden });
    } catch (error) {
        console.error('[promo-bar] Error:', error.message);
        res.status(500).json({ error: 'Failed to update the setting' });
    }
});

export default router;
