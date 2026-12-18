import '../helpers/env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAppAnalyticsRouter, shapeAnalytics, shapeApk } from '../../routes/appAnalytics.routes.js';
import { listen } from '../helpers/http.mjs';

const P = '11111111-1111-4111-8111-111111111111';
const RAW = {
    from: '2026-12-10', to: '2026-12-16', since: '2026-12-12',
    totals: { pageviews: 12, visitors: '5', returning: 2, signups: 1 },
    series: { pageviews: [{ day: '2026-12-15', value: 7 }, { day: '2026-12-16', value: 5 }], visitors: [{ day: '2026-12-16', value: 3 }], returning: [], signups: [{ day: '2026-12-16', value: 1 }] },
    events: [{ name: 'signup_click', count: 4 }, { name: '<b>bad</b>', count: 9 }],
};

const APK = { totals: { installs: 3, active: 4, opens: 9, downloads: 2 }, series: { installs: [{ day: '2026-12-16', value: 3 }], opens: [{ day: '2026-12-16', value: 9 }], downloads: [] } };

async function serve({ user = 'u1', data = RAW, error = null, apk = { data: APK, error: null } } = {}) {
    const calls = []; const reports = []; const apkCalls = [];
    const app = express();
    const rpc = async (name, args) => {
        if (name === 'vibebuild_app_apk_usage') { apkCalls.push([name, args]); if (apk instanceof Error) throw apk; return apk; }
        calls.push([name, args]); return { data, error };
    };
    app.use('/api/projects/:id/analytics', createAppAnalyticsRouter({ verifyUser: async () => user, report: (f) => reports.push(f), client: { rpc } }));
    const s = await listen(app);
    return { calls, apkCalls, reports, get: (path) => fetch(`${s.base}/api/projects/${path}`), close: s.close };
}

test('the creator gets totals, daily series per metric and top events; identity comes from the token', async () => {
    const s = await serve();
    const r = await s.get(`${P}/analytics?days=30&userId=someone-else`);
    const body = await r.json();
    await s.close();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(s.calls, [['vibebuild_app_analytics', { p_project: P, p_user: 'u1', p_days: 30 }]]);
    assert.deepEqual(body.totals, { pageviews: 12, visitors: 5, returning: 2, signups: 1 });
    assert.deepEqual(body.series.pageviews, [{ day: '2026-12-15', value: 7 }, { day: '2026-12-16', value: 5 }]);
    assert.deepEqual(body.events, [{ name: 'signup_click', count: 4 }], 'a name that is not a clean event name is never passed on');
    assert.equal(body.since, '2026-12-12');
    assert.equal(body.days, 30);
});

test('days other than 7, 30 or 90 fall back to 7', async () => {
    const s = await serve();
    await s.get(`${P}/analytics?days=1000`);
    await s.close();
    assert.equal(s.calls[0][1].p_days, 7);
});

test('signed out 401; a bad id or another creator\'s project 404; a database error 503, reported, never zeros', async () => {
    const out = await serve({ user: null });
    assert.equal((await out.get(`${P}/analytics`)).status, 401);
    await out.close();
    const bad = await serve();
    assert.equal((await bad.get('not-a-uuid/analytics')).status, 404);
    assert.equal(bad.calls.length, 0);
    await bad.close();
    const other = await serve({ data: null });
    assert.equal((await other.get(`${P}/analytics`)).status, 404);
    await other.close();
    const broken = await serve({ data: null, error: { code: '42883' } });
    assert.equal((await broken.get(`${P}/analytics`)).status, 503);
    assert.deepEqual(broken.reports, ['analytics:read']);
    await broken.close();
});

test('shapeAnalytics tolerates an empty answer', () => {
    const b = shapeAnalytics({}, 7);
    assert.deepEqual(b.totals, { pageviews: 0, visitors: 0, returning: 0, signups: 0 });
    assert.deepEqual(b.series.visitors, []);
    assert.equal(b.since, null);
});

test('the exported-app block (installs, active installs, opens, downloads) rides along; same identity and days', async () => {
    const s = await serve();
    const body = await (await s.get(`${P}/analytics?days=30`)).json();
    await s.close();
    assert.deepEqual(s.apkCalls, [['vibebuild_app_apk_usage', { p_project: P, p_user: 'u1', p_days: 30 }]]);
    assert.deepEqual(body.apk.totals, { installs: 3, active: 4, opens: 9, downloads: 2 });
    assert.deepEqual(body.apk.series.opens, [{ day: '2026-12-16', value: 9 }]);
});

test('when the APK numbers fail (migration missing) the visitor answer still comes, without an apk block, and it is reported', async () => {
    for (const apk of [{ data: null, error: { code: '42883' } }, new Error('down')]) {
        const s = await serve({ apk });
        const r = await s.get(`${P}/analytics`);
        const body = await r.json();
        await s.close();
        assert.equal(r.status, 200);
        assert.equal(body.apk, undefined);
        assert.deepEqual(body.totals, { pageviews: 12, visitors: 5, returning: 2, signups: 1 });
        assert.deepEqual(s.reports, ['analytics:apk']);
    }
});

test('shapeApk: null for nothing, clean counts otherwise', () => {
    assert.equal(shapeApk(null), null);
    assert.equal(shapeApk({}), null);
    assert.deepEqual(shapeApk({ totals: { installs: '2', active: -1 } }), { totals: { installs: 2, active: 0, opens: 0, downloads: 0 }, series: { installs: [], opens: [], downloads: [] } });
});
