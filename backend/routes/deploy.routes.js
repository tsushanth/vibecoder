import { deployServerHeaders } from '../lib/deployServerAuth.js';
import { isReservedSubdomain } from '../services/reservedSubdomains.js';
import { checkAppName } from '../lib/appName.js';
import { ownPreviewName, ownPreviewTarget } from '../lib/ownPreview.js';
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
import { releaseDomainsForProjects } from '../services/domainService.js';

const DEPLOY_SERVER_URL = process.env.DEPLOY_SERVER_URL || 'http://localhost:4000';
const INTERNAL_SECRET = requireSecret('INTERNAL_SECRET');

const router = express.Router();

const NAME_TAKEN = 'This subdomain is already taken by another project. If it\'s yours, remove it first from that project, then try again.';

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

const BUILDING_STATES = new Set(['building', 'question', 'queued']);
const NOT_READY = 'This app is still being built. It will open here when it is ready.';

router.post('/:projectId/deploy', async (req, res) => {
    try {
        const { projectId } = req.params;
        const { userId, subdomain } = req.body;
        if (!userId || !subdomain) return res.status(400).json({ error: 'userId and subdomain are required' });

        // The Android app previews a saved project through this route, under the project's own preview name.
        const isPreview = subdomain === ownPreviewName(projectId);

        // The id in the body is not proof (creator ids are public): a real account must send its own token, which must be this user's.
        // Anonymous device ids have no account to protect and still publish without one. Checked before any project is read or deployed.
        // A preview takes only a verified token for that id: the Android app, the one client that asks for it, always sends one.
        const proof = isPreview ? { verifyUser: req.app.locals.verifyUser, strict: true } : { verifyUser: req.app.locals.verifyUser || verifiedUserId };
        if (await denyUnlessActor(req, res, userId, proof)) return;

        // Validate subdomain
        if (!/^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/.test(subdomain)) {
            return res.status(400).json({ error: 'Invalid subdomain. Use lowercase letters, numbers, and hyphens.' });
        }

        if (!isPreview && isReservedSubdomain(subdomain)) return res.status(400).json({ error: 'That name is reserved. Please choose another subdomain.' });

        // Check subdomain availability
        const { data: existing, error: existingError } = await supabase
            .from('deployments')
            .select('id')
            .eq('subdomain', subdomain)
            .neq('project_id', projectId)
            .single();

        if (existing) return res.status(409).json({ error: NAME_TAKEN });
        if (existingError && existingError.code !== 'PGRST116') return res.status(503).json({ error: 'Deployment failed. Please try again.' });

        // Get project
        const { data: project, error: projectError } = await supabase
            .from('projects')
            .select('bundle, creator_id, github_repo, preview_url, published_url, status')
            .eq('id', projectId)
            .single();

        if (projectError || !project) return res.status(404).json({ error: 'Project not found' });
        if (project.creator_id !== userId) return res.status(403).json({ error: 'Not authorized' });
        // Opened from My Apps while it is still being built (29 Dec, 1 Jan): no code yet is not a failure. 409 not_ready, the same code the
        // security check answers, with a sentence the app can show as it is. Checked before any name is looked up or anything is deployed.
        if (!project.bundle && !project.github_repo && BUILDING_STATES.has(project.status)) return res.status(409).json({ error: NOT_READY, code: 'not_ready' });

        // Confirming a schema change that needs it (dropping tables or columns, or letting more people read a table) needs more than
        // the body's userId: the caller's verified Supabase token must belong to the project's owner. Refused before anything is deployed.
        const allowDestructive = req.body.allowDestructiveSchema === true;
        const allowWiderAccess = req.body.allowWiderAccessSchema === true;
        if (allowDestructive || allowWiderAccess) {
            const verified = await (req.app.locals.verifyUser || verifiedUserId)(req);
            if (!verified || verified !== project.creator_id) return res.status(403).json({ error: 'destructive_confirmation_requires_owner' });
        }

        // A name this project does not hold yet must be unused. Checked before anything is deployed.
        let holdsName = false;
        if (!isPreview) {
            const name = await checkAppName({ db: supabase, proxyAdmin: req.app.locals.proxyAdmin, projectId, subdomain, publishedUrl: project.published_url });
            if (name.status === 'taken') return res.status(409).json({ error: NAME_TAKEN });
            if (name.status === 'unavailable') return res.status(503).json({ error: 'Deployment failed. Please try again.' });
            holdsName = name.holds;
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

        const target = isPreview ? ownPreviewTarget(projectId, project.preview_url) : subdomain;

        // Send to deploy server
        const deployResponse = await fetch(`${DEPLOY_SERVER_URL}/deploy`, {
            method: 'POST',
            headers: deployServerHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ subdomain: target, bundle })
        });

        if (!deployResponse.ok) {
            const err = await deployResponse.json().catch(() => ({}));
            return res.status(500).json({ error: err.error || 'Deployment failed' });
        }

        // A preview is not a publish: no deployment record, published address or publish event. The address is remembered
        // (so tweaks refresh it and deleting the project removes it) unless it is already the published one.
        if (isPreview) {
            const url = `https://${target}.vibebuild.cc`;
            if (url !== project.published_url && url !== project.preview_url) {
                const { error: saveError } = await supabase.from('projects').update({ preview_url: url }).eq('id', projectId);
                if (saveError) console.warn(`[deploy] preview address not saved code=${String(saveError.code ?? '').slice(0, 20)}`);
            }
            await registerDeployedApp(req.app.locals.proxyAdmin, target, undefined, { projectId, bundle }); // lets the preview use vibe.api / vibe.ai
            return res.json({ success: true, url });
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
        // A vibe.schema.json in the bundle is applied to the app's database; destructive and wider-access changes only when the creator confirmed.
        // Not for a new name whose record could not be saved: registered without a record it would be refused on the retry.
        const result = {};
        if (!upsertError || holdsName) {
            await registerDeployedApp(req.app.locals.proxyAdmin, subdomain, undefined, { projectId, bundle, allowDestructive, allowWiderAccess, result });
            // The plan sets the size of the app's usage caps (Free defaults, Pro and Team larger). Never fails the deploy.
            try { await applyTierLimits(req.app.locals.proxyAdmin, subdomain, (await getSubscriptionStatus(userId)).tier); } catch { /* the periodic sweep corrects it */ }
            // vibe.verify: record that this app uses it and unlock it for a verified creator. No-op unless VIBE_VERIFY_ENABLED is "true". Never fails the deploy.
            try { await syncVerifyForDeploy({ supabase, proxyAdmin: req.app.locals.proxyAdmin, userId, subdomain, bundle }); } catch { /* the periodic sweep corrects the unlock */ }
        }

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

        // A custom address goes with the site: its certificate, its row and its proxy entry (never blocks the unpublish).
        await releaseDomainsForProjects([projectId]);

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

router.get('/:projectId/deploy', async (req, res) => {
    try {
        const { projectId } = req.params;
        const { data } = await supabase.from('deployments').select('id, subdomain, status, deployed_at, ads_enabled').eq('project_id', projectId).single();

        if (!data) return res.json({ success: true, deployed: false });

        res.json({
            success: true,
            deployed: data.status === 'active',
            deploymentId: data.id,
            subdomain: data.subdomain,
            url: `https://${data.subdomain}.vibebuild.cc`,
            deployedAt: data.deployed_at,
            adsEnabled: data.ads_enabled || false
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

export default router;
