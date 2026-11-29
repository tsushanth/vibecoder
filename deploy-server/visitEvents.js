// app_visit usage events from the deploy server (table app_events, same table and rules as backend/lib/appEvents.js; this server
// cannot import that file, so the few rules that matter are repeated here and pinned by test/visitEvents.test.mjs).
//
// One row per counted visit, and one per 30 minutes for the creator's own browser (which the counter leaves out), with only:
// project_id (uuid), is_owner, referrer_kind (a closed list) and source. A visitor's row has no user id; an owner row carries the
// creator's id. No address, user agent, URL or page content. Off unless VISIT_EVENTS_ENABLED is set; never throws; never waits.
import { REFERRER_KINDS } from "./visits.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;

/** The app_events row for one visit, or null when the deployment has no usable project id. */
export function visitEventRow(deployment, { isOwner, referrerKind }) {
  const projectId = deployment?.project_id;
  if (typeof projectId !== "string" || !UUID.test(projectId)) return null;
  const owner = isOwner === true;
  const userId = owner && typeof deployment.user_id === "string" && ID.test(deployment.user_id) ? deployment.user_id : null;
  return {
    user_id: userId,
    anon_id: null,
    event: "app_visit",
    props: { project_id: projectId.toLowerCase(), is_owner: owner, referrer_kind: REFERRER_KINDS.includes(referrerKind) ? referrerKind : "none", source: "web" },
  };
}

// A database that never answers must not hold a slot: every call is raced against a timeout (the slot is released when the race ends).
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); timer.unref?.(); });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

const MISSING = (e) => e && (e.code === "42P01" || e.code === "PGRST205");

export function createVisitEventWriter({ client, enabled = () => process.env.VISIT_EVENTS_ENABLED === "true", now = () => Date.now(), maxInFlight = 20, timeoutMs = 2000, backoffMs = 60_000, ttlMs = 10 * 60_000, maxKeys = 2000 } = {}) {
  const apps = new Map(); // subdomain -> { dep, at }
  let inFlight = 0;
  let backoffUntil = 0;

  async function deploymentOf(subdomain) {
    const hit = apps.get(subdomain);
    if (hit && now() - hit.at < ttlMs) return hit.dep;
    const { data } = await withTimeout(client.from("deployments").select("project_id, user_id").eq("subdomain", subdomain).eq("status", "active").order("deployed_at", { ascending: false }).limit(1), timeoutMs);
    const dep = Array.isArray(data) && data[0] ? data[0] : null;
    apps.delete(subdomain);
    apps.set(subdomain, { dep, at: now() });
    while (apps.size > maxKeys) apps.delete(apps.keys().next().value);
    return dep;
  }

  /** Fire and forget friendly: resolves when done, never rejects. */
  async function write({ subdomain, isOwner, referrerKind }) {
    try {
      if (!enabled() || !client || now() < backoffUntil || inFlight >= maxInFlight) return;
      inFlight++;
      try {
        const row = visitEventRow(await deploymentOf(subdomain), { isOwner, referrerKind });
        if (!row) return;
        const { error } = (await withTimeout(client.from("app_events").insert(row), timeoutMs)) || {};
        if (MISSING(error)) backoffUntil = now() + backoffMs;
      } finally { inFlight--; }
    } catch { /* an analytics failure never affects a page */ }
  }

  return { write };
}
