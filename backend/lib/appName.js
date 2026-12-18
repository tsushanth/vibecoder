// Name checks for publishing: whether a project may publish under a name, and whether a stored address of a project may still be
// written to. An app name carries things kept under that name by the platform proxy, so a name that was ever used stays with the
// project that holds it.

const NO_ROWS = 'PGRST116';

/**
 * Resolves { status, holds }. status: 'ok' | 'taken' | 'unavailable' (could not be checked; try again). holds is true when the
 * project already has a deployment record for the name.
 * A project's own name (its deployment record, or its published address) is never checked against the proxy, so republishing does
 * not depend on the proxy being up.
 */
export async function checkAppName({ db, proxyAdmin, projectId, subdomain, publishedUrl, baseDomain = process.env.BASE_DOMAIN || 'vibebuild.cc', log = console.warn }) {
    const unavailable = (what, code) => { log(`[app-name] ${what} check failed code=${String(code || 'error').slice(0, 30)}`); return { status: 'unavailable', holds: false }; };
    const own = await db.from('deployments').select('id').eq('subdomain', subdomain).eq('project_id', projectId).single();
    if (own.error && own.error.code !== NO_ROWS) return unavailable('own record', own.error.code);
    if (own.data) return { status: 'ok', holds: true };

    const urls = [`https://${subdomain}.${baseDomain}`, `https://${subdomain}.${baseDomain}/`];
    if (urls.includes(publishedUrl)) return { status: 'ok', holds: false };

    const others = await db.from('projects').select('id').in('published_url', urls).neq('id', projectId).limit(1);
    if (others.error) return unavailable('published address', others.error.code);
    if (others.data?.length) return { status: 'taken', holds: false };

    if (!proxyAdmin?.configured) return { status: 'ok', holds: false };
    try {
        await proxyAdmin.getApp(subdomain);
        return { status: 'taken', holds: false };
    } catch (e) {
        if (e?.code === 'unknown_app' || e?.code === 'not_configured') return { status: 'ok', holds: false };
        return unavailable('proxy', e?.code);
    }
}

/** Whether another project's deployment record holds this name. A failed read counts as held, so nothing is written on a guess. */
export async function heldByAnotherProject(db, subdomain, projectId) {
    const { data, error } = await db.from('deployments').select('project_id').eq('subdomain', subdomain).neq('project_id', projectId).limit(1);
    return Boolean(error) || Boolean(data?.length);
}
