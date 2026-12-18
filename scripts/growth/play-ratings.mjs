#!/usr/bin/env node
// VibeBuild's written Play reviews, counted before and after a date: how many, and how many gave 1 or 2 stars. Read-only, counts only
// (no review words, names or devices are printed). Reads Google's monthly review reports from the developer account's bucket.
//
//   node scripts/growth/play-ratings.mjs --key <service account json> --bucket <report bucket> [--from 2026-11-10] [--cutover 2026-12-04] [--json]
//
//   --key       a service account file allowed to download Play reports. It is only used to sign a short read-only token.
//   --bucket    the developer account's report bucket (Play Console, Download reports; "pubsite_prod_..."), or PLAY_REPORT_BUCKET
// Google adds days to the reports about a week late, so a fresh "after" period reads as empty at first.
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const PACKAGE = 'com.kreativekoala.vibecoder';

/** Rows of a comma separated report with quoted fields (which may hold commas, quotes and line breaks). */
export function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c; continue; }
    if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [head = [], ...rest] = rows;
  return rest.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

/** One entry per review (an edited review appears again in a later report: the first submission's date, the latest stars). */
export function countReviews(rows, { from, cutover, to }) {
  const byReview = new Map();
  for (const r of rows) {
    const t = Date.parse(r['Review Submit Date and Time']); const stars = Number(r['Star Rating']);
    if (!Number.isFinite(t) || !(stars >= 1 && stars <= 5)) continue;
    const key = r['Review Link'] || `${r['Review Submit Millis Since Epoch']}|${r.Device || ''}`;
    const updated = Date.parse(r['Review Last Update Date and Time']) || t;
    const have = byReview.get(key);
    if (!have || updated >= have.updated) byReview.set(key, { t: have ? Math.min(have.t, t) : t, stars, updated });
  }
  const period = (a, b) => {
    const list = [...byReview.values()].filter((x) => x.t >= a && x.t < b);
    const low = list.filter((x) => x.stars <= 2).length;
    return { days: Math.round((b - a) / 8640000) / 10, reviews: list.length, one_or_two_stars: low, one_or_two_stars_pct: list.length ? Math.round((low / list.length) * 1000) / 10 : null };
  };
  return { before: period(from, cutover), after: period(cutover, to), newest_review: byReview.size ? new Date(Math.max(...[...byReview.values()].map((x) => x.t))).toISOString().slice(0, 10) : null };
}

async function token(keyFile) {
  const sa = JSON.parse(readFileSync(keyFile, 'utf8'));
  const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/devstorage.read_only', aud: sa.token_uri, iat: now, exp: now + 600 })}`;
  const sig = createSign('RSA-SHA256').update(body).sign(sa.private_key).toString('base64url');
  const r = await fetch(sa.token_uri, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${body}.${sig}` }) });
  if (!r.ok) throw new Error(`sign-in refused (HTTP ${r.status})`);
  return (await r.json()).access_token;
}

async function main() {
  const { values } = parseArgs({ options: { key: { type: 'string' }, bucket: { type: 'string' }, from: { type: 'string' }, cutover: { type: 'string' }, json: { type: 'boolean' } } });
  if (!values.key) throw new Error('pass --key <service account json>');
  const bucket = values.bucket || process.env.PLAY_REPORT_BUCKET;
  if (!/^pubsite_prod[_a-z0-9]+$/.test(bucket || '')) throw new Error('pass --bucket <pubsite_prod_...> or set PLAY_REPORT_BUCKET');
  const from = Date.parse(values.from || '2026-11-10T00:00:00Z'); const cutover = Date.parse(values.cutover || '2026-12-04T08:00:00Z');
  if (!Number.isFinite(from) || !Number.isFinite(cutover)) throw new Error('not a date');
  const auth = { authorization: `Bearer ${await token(values.key)}` };
  const api = `https://storage.googleapis.com/storage/v1/b/${bucket}/o`;
  const list = await fetch(`${api}?prefix=${encodeURIComponent(`reviews/reviews_${PACKAGE}_`)}&maxResults=1000`, { headers: auth });
  if (!list.ok) throw new Error(`could not list the reports (HTTP ${list.status})`);
  const rows = [];
  for (const item of (await list.json()).items || []) {
    const r = await fetch(`${api}/${encodeURIComponent(item.name)}?alt=media`, { headers: auth });
    if (!r.ok) throw new Error(`could not read a report (HTTP ${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer());
    rows.push(...parseCsv(buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8')));
  }
  const out = countReviews(rows, { from, cutover, to: Date.now() });
  if (values.json) return console.log(JSON.stringify(out));
  console.log(`Play reviews (written reviews in Google's reports; newest ${out.newest_review || 'none'})`);
  console.log(''.padEnd(28) + 'before'.padStart(10) + 'after'.padStart(10));
  for (const k of Object.keys(out.before)) console.log(`  ${k}`.padEnd(28) + String(out.before[k] ?? '-').padStart(10) + String(out.after[k] ?? '-').padStart(10));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((e) => { console.error(e.message); process.exit(1); });
