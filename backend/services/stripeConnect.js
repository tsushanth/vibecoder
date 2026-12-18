// Stripe Connect for creators' apps (Standard accounts, direct charges). Switched on only by STRIPE_CONNECT_ENABLED=true.
//
// Why Standard: the creator owns a full Stripe account and dashboard, handles their own refunds and disputes, and Stripe (not
// VibeBuild) carries negative-balance risk. Express would make the platform liable and costs the platform per active account,
// which a zero-fee platform should not take on. Onboarding is Stripe's hosted Account Link, so no OAuth client id is needed.
//
// VibeBuild stores ONLY the connected account id and its status, in the proxy (platform.stripe_connections) for the project app and
// each subdomain app, like keys. Checkout then runs on that account with the platform key (platform/pay/service.js) and every
// account's events come through one platform Connect webhook on the proxy (platform/pay/connect.js).
// No Stripe error text is ever logged or returned: it can contain account details.

const ACCOUNT = /^acct_[A-Za-z0-9]{1,64}$/;

export function connectEnabled(env = process.env) {
    return env.STRIPE_CONNECT_ENABLED === 'true' && !!env.STRIPE_SECRET_KEY;
}

export function createStripeConnect({ stripe, proxyAdmin, livemode, clientId = null, log = console.error }) {
    const appsOf = (projectId, subdomains) => [projectId, ...subdomains];

    async function readConnection(projectId) {
        try { return (await proxyAdmin.getStripeConnection(projectId))?.connection ?? null; } catch (e) { if (e?.code === 'unknown_app') return null; throw e; }
    }

    async function writeAll(projectId, subdomains, connection) {
        try { await proxyAdmin.setStripeConnection(projectId, connection); } catch (e) {
            if (e?.code !== 'unknown_app') throw e;
            // the project-id app holds the manifest and the canonical keys and connection; it is never enabled for calls
            await proxyAdmin.registerApp(projectId, { manifest: null, domains: [], enabled: false });
            await proxyAdmin.setStripeConnection(projectId, connection);
        }
        for (const sub of subdomains) {
            try { await proxyAdmin.setStripeConnection(sub, connection); } catch (e) { if (e?.code !== 'unknown_app') throw e; }
        }
    }

    const statusOf = (a) => ({ chargesEnabled: a?.charges_enabled === true, detailsSubmitted: a?.details_submitted === true });
    const view = (c) => (c ? { connected: true, chargesEnabled: !!c.chargesEnabled, detailsSubmitted: !!c.detailsSubmitted, livemode: !!c.livemode } : { connected: false, chargesEnabled: false, detailsSubmitted: false, livemode });

    return {
        /** { connected, chargesEnabled, detailsSubmitted, livemode }. A pending connection is refreshed from Stripe (the webhook may lag). */
        async status(projectId, subdomains) {
            let c = await readConnection(projectId);
            if (c && !c.chargesEnabled && c.livemode === livemode) {
                try {
                    const fresh = statusOf(await stripe.accounts.retrieve(c.accountId));
                    if (fresh.chargesEnabled !== c.chargesEnabled || fresh.detailsSubmitted !== c.detailsSubmitted) {
                        c = { ...c, ...fresh };
                        await writeAll(projectId, subdomains, c);
                    }
                } catch (e) {
                    log(`[stripe-connect] refresh failed project=${projectId} type=${e?.type || e?.code || 'error'}`);
                }
            }
            return view(c);
        },

        /** Creates (or reuses) the creator's Standard account and returns a fresh Stripe-hosted onboarding link. */
        async start(projectId, subdomains, { returnUrl, refreshUrl }) {
            let c = await readConnection(projectId);
            if (c && c.livemode !== livemode) c = null; // a test-mode leftover under a live key (or the reverse): start again
            let accountId = c?.accountId;
            if (accountId) {
                try { await stripe.accounts.retrieve(accountId); } catch (e) {
                    // the creator removed VibeBuild in Stripe, or the account is gone: start again with a new one
                    if (e?.type === 'StripePermissionError' || e?.statusCode === 403 || e?.statusCode === 404 || e?.code === 'account_invalid') accountId = null;
                    else throw e;
                }
            }
            if (!accountId) {
                const a = await stripe.accounts.create({ type: 'standard', metadata: { vibebuild_project: projectId } });
                if (!ACCOUNT.test(String(a?.id))) throw Object.assign(new Error('bad account'), { code: 'stripe_bad_response' });
                accountId = a.id;
                await writeAll(projectId, subdomains, { accountId, livemode, ...statusOf(a) });
                log(`[stripe-connect] account created project=${projectId}`);
            }
            const link = await stripe.accountLinks.create({ account: accountId, type: 'account_onboarding', return_url: returnUrl, refresh_url: refreshUrl });
            const url = String(link?.url || '');
            let ok = false;
            try { const u = new URL(url); ok = u.protocol === 'https:' && (u.hostname === 'connect.stripe.com' || u.hostname.endsWith('.stripe.com')); } catch { ok = false; }
            if (!ok) throw Object.assign(new Error('bad link'), { code: 'stripe_bad_response' });
            return { url };
        },

        /** VibeBuild stops using the account for this project's apps. With STRIPE_CONNECT_CLIENT_ID set it also revokes access in Stripe. */
        async disconnect(projectId, subdomains) {
            const c = await readConnection(projectId);
            for (const appId of appsOf(projectId, subdomains)) {
                try { await proxyAdmin.deleteStripeConnection(appId); } catch (e) { if (e?.code !== 'unknown_app') throw e; }
            }
            if (c && clientId && c.livemode === livemode) {
                try { await stripe.oauth.deauthorize({ client_id: clientId, stripe_user_id: c.accountId }); } catch (e) {
                    log(`[stripe-connect] deauthorize failed project=${projectId} type=${e?.type || e?.code || 'error'}`);
                }
            }
            if (c) log(`[stripe-connect] disconnected project=${projectId}`);
            return { disconnected: !!c };
        },
    };
}
