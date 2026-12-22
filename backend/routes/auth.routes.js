import express from 'express';
import { supabase, supabaseAdmin } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { recordSignupSource } from '../lib/signupSource.js';
import { removeSites, disableSiteApps } from '../lib/siteRemoval.js';
import { resolveDeletionTargets } from '../lib/deletionTargets.js';
import { appEvents, buildEvents, growth, sourceFromRequest } from '../lib/appEventsInstance.js';
import { releaseDomainsForProjects } from '../services/domainService.js';
import { clientContext } from '../lib/clientContext.js';
import { channelEvents } from '../lib/channelEventsInstance.js';
import { deleteAccountExternalData } from '../lib/accountCleanup.js';
import { enqueueRepoDeletions } from '../lib/repoDeletionQueue.js';
import { noteSignup } from '../lib/outreachEventsInstance.js';
import { costGuard, sendRefusal } from '../lib/costGuard.js';
import { reportFailure } from '../lib/failureReporter.js';
import { PROJECT_ROWS, userRowsFor } from '../lib/accountRows.js';

// `externalCleanup` removes what lives outside the main database (GitHub repos, screenshots, stored keys); injectable for tests.
const defaultExternalCleanup = async (args) => deleteAccountExternalData({ ...args, removeDomain: args.removeDomain || (await import('../services/domainService.js')).removeDomain, storage: (supabaseAdmin || supabase).storage });

export function createAuthRouter({ verifyUser = verifiedUserId, externalCleanup = defaultExternalCleanup, admin = supabaseAdmin, events = appEvents } = {}) {
const router = express.Router();

// DELETE /api/auth/account - Delete user account and all associated data
router.delete('/account', async (req, res) => {
    try {
        // Deleting an account is irreversible, and user ids are not secret (a creator id is part of every public project), so
        // the caller must prove who they are with their own access token; a userId in the body is never trusted.
        const userId = await verifyUser(req);
        if (!userId) return res.status(401).json({ error: 'Sign in again to delete your account.' });
        if (typeof req.body?.userId === 'string' && req.body.userId !== userId) return res.status(403).json({ error: 'You can only delete your own account.' });

        // Delete the user's data in dependency order. A project's deployments reference it, so they go first; the old
        // list filtered deployments by a column that does not exist, so the project, and then the user, could never be deleted
        // while the login was removed anyway, which left the account's data behind.
        const failed = [];
        const run = async (table, build) => {
            const { error } = await build(supabase.from(table));
            if (error) { failed.push(table); console.warn(`Warning: failed to delete from ${table}:`, error.message); }
        };
        const { data: mine, error: mineError } = await supabase.from('projects').select('id, preview_url, published_url, github_repo').eq('creator_id', userId);
        // Without the project list the repos, screenshots and keys cannot be found, and the login must not be removed over data we could not see.
        if (mineError) return res.status(500).json({ error: 'Could not delete all account data. Please try again.', failed: ['projects'] });
        const projectIds = (mine || []).map((p) => p.id);
        // The sites to take off the deploy server, read now because the rows that name them are deleted next.
        let siteRows = [];
        if (projectIds.length) {
            const { data, error } = await supabase.from('deployments').select('id, subdomain').in('project_id', projectIds);
            if (error) return res.status(500).json({ error: 'Could not delete all account data. Please try again.', failed: ['deployments'] });
            siteRows = data || [];
        }
        // Only sites and repos shown to belong to these projects alone are touched (lib/deletionTargets.js).
        const resolve = () => resolveDeletionTargets({ db: supabase, projects: mine || [], deployments: siteRows });
        const targets = projectIds.length ? await resolve() : { sites: [], repos: [], kept: [], unchecked: [] };
        if (targets.unchecked.length) return res.status(500).json({ error: 'Could not delete all account data. Please try again.', failed: ['ownership'] });
        // The private GitHub repos, preview screenshots and stored app keys are removed FIRST, while the rows that name them still exist: if
        // a step fails the request stops here with everything else intact, and a retry finds the same list (each step is idempotent).
        // A repo the build server refuses to delete does not stop it (`left`): it is recorded below and the account is still deleted.
        const leftOutside = [];
        if (projectIds.length) {
            // Queued first, so a repo the build server cannot delete now is retried later (lib/repoDeletionQueue.js).
            await enqueueRepoDeletions(supabase, projectIds.filter((pid) => targets.repos.includes(`app-${pid}`)));
            const external = await externalCleanup({ projects: mine, repos: targets.repos, subdomains: targets.sites, deploymentIds: siteRows.map((d) => d.id).filter(Boolean), db: supabase, removeDomain: req.app.locals.removeDomain, proxyAdmin: req.app.locals.proxyAdmin });
            if (external.failed.length) return res.status(500).json({ error: 'Could not delete all account data. Please try again.', failed: external.failed });
            leftOutside.push(...(external.left || []));
        }
        await run('project_chats', (q) => q.delete().eq('user_id', userId));
        // Ratings: the person's own, and those left on their apps. Nothing else removes them (no foreign key), and the ratings of their
        // apps go while the project list can still be read, so a retry finds them.
        await run('project_feedback', (q) => q.delete().eq('user_id', userId));
        if (projectIds.length) await run('project_feedback', (q) => q.delete().in('project_id', projectIds));
        // The device address notifications were sent to (iOS; the Android one is a column of the users row deleted below).
        await run('push_tokens', (q) => q.delete().eq('user_id', userId));
        if (projectIds.length) await releaseDomainsForProjects(projectIds); // custom addresses first: the deployment rows name them
        if (projectIds.length) await run('deployments', (q) => q.delete().in('project_id', projectIds));
        if (projectIds.length) {
            // Other people's forks point at these projects (projects.parent_project_id has no ON DELETE): the forks stay, the link goes,
            // or the projects could never be deleted. Coin and earnings rows on the projects block the delete the same way.
            await run('projects', (q) => q.update({ parent_project_id: null }).in('parent_project_id', projectIds).neq('creator_id', userId));
            for (const { table, column } of PROJECT_ROWS) await run(table, (q) => q.delete().in(column, projectIds));
        }
        await run('projects', (q) => q.delete().eq('creator_id', userId));
        // Once the projects are gone nothing names their sites any more, so take them down now, even if a later step fails and the
        // user retries. A deploy-server failure is logged and reported but never blocks the deletion. Ownership is checked again
        // first: with the rows gone a name is free, and one that somebody has taken since is no longer ours to remove.
        const leftovers = [...leftOutside];
        if (!failed.includes('projects') && targets.sites.length) {
            const now = await resolve();
            const sites = targets.sites.filter((s) => now.sites.includes(s));
            if (now.unchecked.includes('sites')) leftovers.push('sites');
            const apps = await disableSiteApps(req.app.locals.proxyAdmin, sites);
            if (apps.failed.length && req.app.locals.proxyAdmin?.configured) leftovers.push('proxy');
            if ((await removeSites(sites)).failed.length && !leftovers.includes('sites')) leftovers.push('sites');
        }
        const leftBehind = leftovers.length || targets.kept.length;
        if (leftBehind) {
            console.warn(`[delete-account] cleanup incomplete, failed=${leftovers.join(',') || 'none'} kept=${targets.kept.length}`);
            reportFailure('delete:cleanup', new Error('a deleted account left something outside the database'), { failed: leftovers.join(',') || 'none', kept: String(targets.kept.length) });
        }
        await run('coin_transactions', (q) => q.delete().eq('user_id', userId));
        await run('user_coins', (q) => q.delete().eq('user_id', userId));
        // Every other row tied to the person (likes, subscription and usage rows, notifications, Autopilot, chat links, offers...).
        // Several hold a foreign key to users(user_id), so they go before the users row (lib/accountRows.js).
        for (const { table, column } of userRowsFor(userId)) await run(table, (q) => q.delete().eq(column, userId));
        await run('users', (q) => q.delete().eq('user_id', userId));
        // The person's usage events go with the account (best effort: the table may not exist yet, which must never block a deletion).
        await appEvents.deleteForUser(userId);
        await channelEvents.deleteForUser(userId); // chat-channel (Telegram) events, same rule
        // Only remove the login once the data is gone, so a failed attempt can be retried.
        if (failed.length) return res.status(500).json({ error: 'Could not delete all account data. Please try again.', failed });

        // Delete auth user via admin API if available
        if (admin) {
            const { error: authError } = await admin.auth.admin.deleteUser(userId);
            if (authError) {
                console.warn('Warning: failed to delete auth user:', authError.message);
            }
        }

        // Kept without the user id, so deletions can still be counted.
        appEvents.emit('account_deleted', { props: { source: sourceFromRequest(req) } });
        const message = leftovers.length ? 'Account deleted. Some stored copies could not be removed yet.' : 'Account deleted successfully';
        res.json({ success: true, message, ...(leftBehind ? { cleanup: { failed: leftovers, kept: targets.kept.length } } : {}) });
    } catch (error) {
        console.error('Account deletion error:', error);
        res.status(500).json({ error: 'Failed to delete account' });
    }
});

// Real accounts (a row with an email, written only for a verified sign-in) are protected: changing one needs the owner's own
// access token. Anonymous device ids (the iOS app has no login) have nothing to protect and keep working without a token.
// 'ok' = the caller may act on this user id, 'forbidden' = a real account and the token does not prove ownership.
async function mayActAs(req, userId, verifyUser) {
    const verified = await verifyUser(req);
    if (verified) return verified === userId ? 'ok' : 'forbidden';
    const { data: row } = await supabase.from('users').select('email').eq('user_id', userId).maybeSingle();
    return row?.email ? 'forbidden' : 'ok';
}

router.post('/register', async (req, res) => {
    try {
        const { userId, email, displayName, avatarUrl, signup_source: signupSource } = req.body;
        if (!userId || typeof userId !== 'string') return res.status(400).json({ error: 'userId is required' });
        const verified = await verifyUser(req);
        if (verified && verified !== userId) return res.status(403).json({ error: 'You can only register your own account.' });

        if (verified) {
            // First-touch attribution is recorded only when this call creates the row, never on later sign-ins.
            const { data: before, error: beforeError } = await supabase.from('users').select('user_id').eq('user_id', userId).maybeSingle();
            // A verified sign-in may create or update its own row, including the email. Apps register on every launch, so an
            // update only writes what the call actually carries: a blank never replaces a stored name, picture or email.
            const row = { user_id: userId, updated_at: new Date().toISOString() };
            const isNew = !before && !beforeError;
            if (email || isNew) row.email = email || null;
            if (displayName || isNew) row.display_name = displayName || 'Anonymous';
            if (avatarUrl || isNew) row.avatar_url = avatarUrl || null;
            const { data, error } = await supabase
                .from('users')
                .upsert(row, { onConflict: 'user_id' })
                .select()
                .single();
            if (error) throw error;
            if (!before && !beforeError) {
                await recordSignupSource(supabase, userId, req, signupSource);
                noteSignup(data?.email, signupSource); // outreach metrics: fire and forget, off unless OUTREACH_EVENTS_URL is set
                // Locale (the apps' optional `locale` field, else Accept-Language), coarse country (edge header) and the internal flag.
                const growthProps = await growth.onUser({ userId, email: data?.email, ...clientContext(req), isNew: true });
                appEvents.emit('signup_completed', { userId, props: { source: sourceFromRequest(req), ...growthProps } });
            } else if (before) {
                void growth.onUser({ userId, email: data?.email, ...clientContext(req) }); // fills a locale or country that an older app did not send; never overwrites
            }
            if (before && buildEvents.loginDue(userId)) {
                // The web app registers on every page load with a session, so this is the closest server-side signal to "opened the app".
                appEvents.emit('login', { userId, props: { source: sourceFromRequest(req) } });
            }
            return res.json({ success: true, user: data });
        }

        // No token: this can only create a missing anonymous row. It never touches an existing row (anyone can guess or read
        // a user id) and an email claimed without proof is not stored, so it cannot mark a row as a real account.
        const { data: existing } = await supabase.from('users').select('user_id, display_name').eq('user_id', userId).maybeSingle();
        if (existing) return res.json({ success: true, user: existing });
        // Creating an anonymous row needs no proof, so it is limited per address (it is what lets anyone mint a fresh id).
        const gate = costGuard.precheckIp('register', { req });
        if (!gate.ok) return sendRefusal(res, gate);
        const { data, error } = await supabase
            .from('users')
            .insert({ user_id: userId, email: null, display_name: displayName || 'Anonymous', avatar_url: null, updated_at: new Date().toISOString() })
            .select()
            .single();
        if (error) throw error;
        await recordSignupSource(supabase, userId, req, signupSource);
        const growthProps = await growth.onUser({ userId, email: null, ...clientContext(req), isNew: true });
        appEvents.emit('signup_completed', { userId, props: { source: sourceFromRequest(req), ...growthProps } });
        res.json({ success: true, user: data });
    } catch (error) {
        console.error('Auth register error:', error);
        res.status(500).json({ error: 'Failed to register user' });
    }
});

// POST /api/auth/push-token - Register or update FCM/APNs device token
const tokenReports = new Set(); // one usage event per person, day and permission state (apps send the token at every start)
router.post('/push-token', async (req, res) => {
    try {
        const { userId, token, platform, notificationsEnabled } = req.body;
        if (!userId || !token) {
            return res.status(400).json({ error: 'userId and token are required' });
        }
        // Otherwise anyone who knows a user id could send that user's notifications to their own device.
        if (await mayActAs(req, userId, verifyUser) !== 'ok') return res.status(403).json({ error: 'Sign in as this user to register a device.' });

        if (platform === 'android') {
            const { data, error } = await supabase
                .from('users')
                .update({ fcm_token: token, updated_at: new Date().toISOString() })
                .eq('user_id', userId)
                .select('user_id');
            // Say so when nothing was stored, so the app tries again.
            if (error) throw error;
            if (!data?.length) return res.status(409).json({ error: 'No account to attach this device to yet.' });
            const enabled = typeof notificationsEnabled === 'boolean' ? notificationsEnabled : undefined;
            const key = `${userId}|${new Date().toISOString().slice(0, 10)}|${enabled}`;
            if (!tokenReports.has(key)) {
                tokenReports.add(key);
                if (tokenReports.size > 10_000) tokenReports.delete(tokenReports.values().next().value);
                const version = req.headers['x-app-version'];
                events.emit('push_token_registered', { userId, props: { source: 'android', ...(enabled !== undefined && { notifications_enabled: enabled }), ...(version && { app_version: version }) } });
            }
        } else {
            // iOS APNs token - use existing push_tokens table schema
            const { error } = await supabase
                .from('push_tokens')
                .upsert({ user_id: userId, apns_token: token, sandbox: false, updated_at: new Date().toISOString() },
                    { onConflict: 'user_id' });
            if (error) throw error;
        }

        res.json({ success: true });
    } catch (error) {
        console.error('Push token error:', error.message);
        res.status(500).json({ error: 'Failed to register push token' });
    }
});


return router;
}

export default createAuthRouter();
