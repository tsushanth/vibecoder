#!/usr/bin/env node
// "Did behaving like a collaborator work?" Before and after numbers for VibeBuild, as counts only (lib/collabReport.js).
// Read-only: SELECTs on the database and, with --history, GETs of version history from the build server. Writes nothing.
// Prints no ids, names, addresses or words a person wrote.
//
// Runs where the database settings already are (the API machine), so no key is typed or copied anywhere:
//   flyctl ssh console -a vibecoder-api -C "node /app/scripts/collaborator-report.mjs --history"
//
//   --from ISO      start of "before" (default 2026-11-10, when usage events began)
//   --cutover ISO   where "after" begins (default 2026-12-04T08:00Z, when the phase 1 server releases were all live)
//   --history       also count "fix it" changes from each changed app's version history (one request per app to the build server)
//   --json          machine output
import { parseArgs } from 'node:util';
import { collaboratorReport, outsideCreators } from '../lib/collabReport.js';

const { values } = parseArgs({ options: { from: { type: 'string' }, cutover: { type: 'string' }, history: { type: 'boolean' }, json: { type: 'boolean' } } });
const when = (v, fallback) => { const t = Date.parse(v || fallback); if (!Number.isFinite(t)) throw new Error(`not a date: ${v}`); return t; };
const from = when(values.from, '2026-11-10T00:00:00Z');
const cutover = when(values.cutover, '2026-12-04T08:00:00Z');
const asOf = Date.now();

const { supabase } = await import('../config/database.js');

// Pages through a table in a stable order (its first listed column, a unique one).
async function all(table, columns, narrow = (q) => q) {
    const rows = [];
    const key = columns.split(',')[0].trim();
    for (let page = 0; page < 200; page++) {
        const { data, error } = await narrow(supabase.from(table).select(columns)).order(key).range(page * 1000, page * 1000 + 999);
        if (error?.code === 'PGRST103') return rows; // past the last row (count is a multiple of 1000): no more rows
        if (error) throw new Error(`could not read ${table}: ${error.code || 'unknown'}`);
        rows.push(...data);
        if (data.length < 1000) return rows;
    }
    throw new Error(`${table} is larger than this report reads`);
}

const since = new Date(from).toISOString();
const [users, projects, usage, deployments, events, feedback] = await Promise.all([
    all('users', 'user_id, email'),
    all('projects', 'id, creator_id, status, created_at, parent_project_id, forked_from, github_repo'),
    all('subscription_usage', 'id, user_id, action_type, project_id, created_at', (q) => q.gte('created_at', since)),
    all('deployments', 'id, project_id, subdomain, deployed_at'),
    all('app_events', 'id, user_id, event, props, created_at', (q) => q.gte('created_at', since)),
    all('project_feedback', 'id, user_id, rating, created_at', (q) => q.gte('created_at', since)),
]);

let history = null; let unread = 0; let read = 0;
if (values.history) {
    const worker = process.env.WORKER_URL; const secret = process.env.WORKER_SECRET;
    if (!worker || !secret) throw new Error('the build server settings are not here: run this on the API machine');
    const isOutside = outsideCreators(users);
    const changed = new Set(usage.filter((u) => u.action_type === 'tweak').map((u) => u.project_id));
    history = [];
    for (const p of projects.filter((x) => x.github_repo && changed.has(x.id) && isOutside(x.creator_id))) {
        try {
            const r = await fetch(`${worker}/versions/${encodeURIComponent(p.github_repo)}?limit=100`, { headers: { 'x-worker-secret': secret }, signal: AbortSignal.timeout(20000) });
            if (!r.ok) { unread++; continue; }
            read++;
            for (const v of (await r.json()).versions || []) {
                const m = /^Tweak:\s*([\s\S]*)$/.exec(v.message || '');
                if (m) history.push({ projectId: p.id, creatorId: p.creator_id, date: v.date, text: m[1] });
            }
        } catch { unread++; }
    }
}

const report = collaboratorReport({ users, projects, usage, deployments, events, feedback }, { from, cutover, asOf, history });
if (values.history) report.history_read = { apps_read: read, apps_not_readable: unread };

if (values.json) console.log(JSON.stringify(report));
else {
    console.log(`VibeBuild collaborator report. Outside creators only.\nbefore: ${report.from} to ${report.cutover}\nafter:  ${report.cutover} to ${report.as_of}\n`);
    const show = (v) => (v === null || v === undefined ? '-' : String(v));
    for (const section of Object.keys(report.before)) {
        console.log(section.padEnd(46) + 'before'.padStart(10) + 'after'.padStart(10));
        for (const k of Object.keys(report.before[section])) console.log(`  ${k}`.padEnd(46) + show(report.before[section][k]).padStart(10) + show(report.after[section]?.[k]).padStart(10));
        console.log('');
    }
    if (report.history_read) console.log(`version history: ${read} apps read, ${unread} not readable`);
}
