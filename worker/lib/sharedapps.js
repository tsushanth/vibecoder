// Shared apps: a request that means "everyone in the group sees the same thing" (a team poll, votes and results, a sign-up sheet, a
// shared list) is built with tables everyone with the link can read, instead of each person seeing only their own rows.
// Who may add rows:
//   - "name" (the default): the "guest" access level. Anyone adds a row without signing in and types a display name shown with it;
//     a row added that way can never be changed or deleted from the browser. Fast, and anyone can write under any name; the app says so.
//   - "signin" (when the request asks for sign-in or accounts, or the creator chose it): "public_read". Everyone reads, only signed-in
//     people add, and each person changes only their own rows, so one vote per person can be kept.
// Off unless SHARED_APPS_ENABLED is exactly "true" (lib/backendplan.js then keeps the earlier behaviour: such requests got "owner"
// tables). The guest level also needs GUEST_WRITE_ENABLED=true on the platform proxy, which refuses it otherwise.

export const sharedAppsOn = (env = process.env) => env.SHARED_APPS_ENABLED === 'true';

export const GROUP_REFERENCE_SCHEMA = '{"version":1,"tables":{"votes":{"access":"guest","columns":{"voter":{"type":"text","required":true},"choice":{"type":"text","required":true}},"indexes":[["choice"]]}}}';
export const GROUP_REFERENCE_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Team poll</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px}li{padding:6px 0}</style>
<script src="vibe.js"></script></head>
<body>
<h1>Where should we eat?</h1>
<p>Everyone with this link sees the same results. Anyone with the link can vote under any name.</p>
<input id="name" placeholder="Your name" maxlength="40">
<div id="choices"></div>
<p><button id="refresh" type="button">Refresh</button> <span id="status"></span></p>
<ul id="results"></ul>
<script>
var $ = function (id) { return document.getElementById(id); };
var CHOICES = ['Tacos', 'Sushi', 'Pizza'];
$('name').value = localStorage.getItem('poll_name') || '';
function fail(e) { $('status').textContent = e && e.status === 429 ? 'Too many requests, try again in a moment.' : e && e.status === 0 ? 'You are offline.' : 'Something went wrong, try again.'; }
function load() {
  $('status').textContent = 'Loading...';
  vibe.db.from('votes').select({ order: [{ col: 'created_at', dir: 'asc' }], limit: 500 }).then(function (r) {
    var latest = {}; r.rows.forEach(function (row) { latest[row.voter.toLowerCase()] = row; }); // a later vote under the same name replaces the earlier one
    var counts = {}; CHOICES.forEach(function (c) { counts[c] = []; });
    Object.keys(latest).forEach(function (k) { var v = latest[k]; if (counts[v.choice]) counts[v.choice].push(v.voter); });
    $('results').innerHTML = '';
    CHOICES.forEach(function (c) { var li = document.createElement('li'); li.textContent = c + ': ' + counts[c].length + (counts[c].length ? ' (' + counts[c].join(', ') + ')' : ''); $('results').appendChild(li); });
    $('status').textContent = Object.keys(latest).length ? '' : 'No votes yet';
  }).catch(fail);
}
CHOICES.forEach(function (c) {
  var b = document.createElement('button'); b.type = 'button'; b.textContent = 'Vote ' + c;
  b.onclick = function () {
    var name = $('name').value.trim();
    if (!name) { $('status').textContent = 'Type your name first'; return; }
    localStorage.setItem('poll_name', name);
    vibe.db.from('votes').insert({ voter: name, choice: c }).then(load).catch(fail);
  };
  $('choices').appendChild(b);
});
$('refresh').onclick = load;
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });
load();
</script></body></html>`;

/** The access rule for a shared app. identity: 'name' (guest tables, no sign-in) or 'signin'. */
export function groupAccessRule(identity) {
    if (identity === 'name') {
        return `- Access: what everyone in the group should see (votes, picks, sign-ups, list items, scores on a leaderboard, the results) goes in a table with access "guest": anyone with the link reads every row, and anyone adds a row WITHOUT signing in. Do NOT add sign-in for this. Every row has a column with the display name the person typed (ask once, keep it in localStorage on this device only), shown next to what they added. A row added without sign-in can never be changed or deleted, so to change a vote add a new row and count only the latest row per name. Show the results to everyone, computed from all rows. Say in the app, in one short line near the name field, that anyone with the link can add or vote under any name. Anything private (one person's own notes or settings) uses "owner", which needs sign-in; keep it out unless the request asks for it. NEVER use "authenticated". NEVER put a phone number, email address, street address, card or ID number in a "guest" or "public_read" table.`;
    }
    return `- Access: what everyone in the group should see (votes, picks, sign-ups, list items, scores on a leaderboard) goes in a table with access "public_read": anyone, even signed out, reads every row and sees the results; only signed-in people add rows, and each person changes or deletes only their own rows. Keep one row per person where the request implies one vote or one entry each: before adding, select the person's own row (where user_id is theirs) and update it instead. Every row also has a display name the person typed into a field (never the part of their email before the @). Anything private uses "owner". NEVER use "authenticated". NEVER put a phone number, email address, street address, card or ID number in a "public_read" table.`;
}

export function groupRequiredRules(needs, { guest }) {
    const identity = guest && needs.identity !== 'signin' ? 'name' : 'signin';
    const start = identity === 'name'
        ? '- Start: load the shared rows at once for everyone; nobody signs in. Use vibe.db only (no vibe.auth).'
        : '- Start: everyone sees the shared rows and results at once, signed in or not. await vibe.auth.ready, then vibe.auth.user(); adding needs sign-in (email, "Send sign-in link" or the code, the "Check your email" message), and a signed-in person sees their email and a Sign out button.';
    return `
## THIS REQUEST IS SHARED BY A GROUP (mandatory, overrides "WHEN NOT TO" above)
The request is for something everyone in a group uses together: each person must see what the others added (votes and results, a shared list, a sign-up sheet, a leaderboard). In a game, the game itself runs on the device; only each finished score (the typed name and the score) goes in the shared table, and everyone sees the top scores. localStorage cannot do that: it keeps data on one phone only, so nobody would see anyone else's vote. Build this app on vibe.db. The platform and its limits are real: no server code to write, no keys.
- index.html loads <script src="vibe.js"></script>. Write vibe.schema.json with a table for every kind of record the app keeps. Table names, column names and their types must be exactly what the code uses.
${groupAccessRule(identity)}
${start}
- Refresh lists after the person's own writes, on a visible Refresh button and when the tab becomes visible. No polling timers: the platform caps requests per app and day.
- Catch every call, show friendly states (loading, "No votes yet" or "Nothing here yet", offline, 429 slow down).
- Write every visible word in the language of the request.${identity === 'name' ? `
Reference app that passes the platform checks (a three-choice poll; copy its structure and calls, and build the full app the request describes, with its own choices, screens and language, not this sample):
<file path="index.html">
${GROUP_REFERENCE_HTML}
</file>
<file path="vibe.schema.json">
${GROUP_REFERENCE_SCHEMA}
</file>` : ''}`;
}

/** The identity the build will use, for the record and the notes. */
export const groupIdentity = (needs, { guest }) => (guest && needs.identity !== 'signin' ? 'name' : 'signin');
