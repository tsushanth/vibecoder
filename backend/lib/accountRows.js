// Every table row that names a deleted account, besides the ones the route in routes/auth.routes.js already handles by name
// (project_chats, project_feedback, push_tokens, deployments and projects by project, coin_transactions.user_id, user_coins, users,
// app_events, channel_events). Account deletion must leave no row tied to the person (a Play policy requirement), and several of
// these also hold a foreign key to users(user_id) without ON DELETE, so one leftover row made the users delete fail.
//
// The same list is applied in the database when a login is removed by any other path (dashboard, admin API, iOS self-delete):
// supabase/migrations/20261222120000_account_row_purge.sql, function public.vibebuild_purge_account_rows. A unit test keeps the two
// in step (test/unit/accountRows.test.mjs).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Rows keyed by the person's id. `uuid: true` = the column is a uuid, so only a uuid id is matched (any other id cannot be there). */
export const USER_ROWS = Object.freeze([
    { table: 'deployments', column: 'user_id' },                // a site the person deployed on any project
    { table: 'custom_domains', column: 'user_id' },
    { table: 'coin_transactions', column: 'creator_id' },
    { table: 'creator_earnings', column: 'creator_id' },
    { table: 'creator_earnings', column: 'spender_id' },
    { table: 'payout_requests', column: 'creator_id' },
    { table: 'stripe_accounts', column: 'user_id' },
    { table: 'project_likes', column: 'user_id' },
    { table: 'subscription_usage', column: 'user_id' },
    { table: 'user_subscriptions', column: 'user_id' },
    { table: 'next_step_notifications', column: 'user_id' },
    { table: 'vibebuild_autopilot_proposals', column: 'user_id' },
    { table: 'vibebuild_autopilot_settings', column: 'user_id' },
    { table: 'chat_identities', column: 'user_id' },
    { table: 'chat_app_active', column: 'user_id' },
    { table: 'user_emails', column: 'user_id' },
    { table: 'offer_events', column: 'user_id', uuid: true },
    { table: 'offer_grants', column: 'user_id', uuid: true },
]);

/** Rows that point at the person's projects without ON DELETE CASCADE; they must go (or be unlinked) before the projects can. */
export const PROJECT_ROWS = Object.freeze([
    { table: 'coin_transactions', column: 'project_id' },
    { table: 'creator_earnings', column: 'project_id' },
]);

/** The USER_ROWS entries that apply to this id. */
export const userRowsFor = (userId) => USER_ROWS.filter((r) => !r.uuid || UUID.test(String(userId)));
