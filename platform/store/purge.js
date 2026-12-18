// Removes an app and everything its end users stored, in an order that is safe to repeat after a failure:
//   1. switch the app off, so no new data arrives;
//   2. stored files (object first, then its record): a failure stops here with the app still registered, and a retry finds the rest;
//   3. the app's own Postgres schema (all tables and rows);
//   4. the registry row, which removes by foreign key the keys, sign-in accounts and sessions, file records, orders, jobs, limits and
//      verify records, plus the usage log.
// Nothing here logs a name or a value. Returns { ok: true, existed, files, schema } or { ok: false, code }.
export function createAppPurger({ stores, executor, storageService, storageStore }) {
    return async function purgeApp(appId) {
        const app = await stores.appStore.get(appId);
        if (!app) return { ok: true, existed: false, files: 0, schema: false };
        await stores.setEnabled(appId, false);
        let files = 0;
        if (storageService) {
            const out = await storageService.removeAll({ appId });
            files = out.files;
            if (!out.ok) return { ok: false, code: 'files_not_removed' };
        } else if (storageStore && (await storageStore.usage({ appId })).files > 0) {
            return { ok: false, code: 'storage_unavailable' }; // files exist but the object store is not configured: never drop their records
        }
        const dropped = await executor.dropAppSchema(appId);
        await stores.purgeApp(appId);
        return { ok: true, existed: true, files, schema: dropped.dropped };
    };
}
