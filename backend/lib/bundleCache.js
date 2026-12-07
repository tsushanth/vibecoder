// Short caches of bundles fetched from the build worker.
//
// bundleCache: the current files of a project, keyed by repo AND the project's updated_at (a tweak or revert changes it, so it can never
// serve an old version of an edited app). 60 s, at most 40 entries, nothing over 2 MB. Shared by GET /api/projects/:id and the code view.
// versionCache: the files of one saved commit. A commit never changes, so an entry is exact for as long as it is kept (10 min, 30 entries).
export const bundleCache = (() => {
    const m = new Map();
    return {
        get(repo, stamp) { const e = m.get(repo); if (e && e.stamp === String(stamp) && e.until > Date.now()) return e.bundle; if (e) m.delete(repo); return null; },
        set(repo, stamp, bundle) {
            if (typeof bundle !== 'string' || bundle.length > 2_000_000) return;
            m.delete(repo); m.set(repo, { stamp: String(stamp), bundle, until: Date.now() + 60_000 });
            while (m.size > 40) m.delete(m.keys().next().value);
        },
        clear() { m.clear(); },
    };
})();

export const versionCache = (() => {
    const m = new Map();
    return {
        get(repo, sha) { const k = `${repo}@${sha}`; const e = m.get(k); if (e && e.until > Date.now()) { m.delete(k); m.set(k, e); return e.bundle; } if (e) m.delete(k); return null; },
        set(repo, sha, bundle) {
            if (typeof bundle !== 'string' || bundle.length > 2_000_000) return;
            const k = `${repo}@${sha}`; m.delete(k); m.set(k, { bundle, until: Date.now() + 600_000 });
            while (m.size > 30) m.delete(m.keys().next().value);
        },
        clear() { m.clear(); },
    };
})();
