-- vibe.pay.confirm: a paid Checkout Session can be confirmed to a browser once ("single use"). The first confirm stores the sha256 of a
-- random claim token that only that browser gets; later confirms of the same session must present it (or be the signed-in buyer the
-- order belongs to). A session id copied out of a success URL therefore cannot unlock the purchase in another browser.
-- Additive only: existing rows keep null (not yet confirmed) and every existing query is unchanged.
alter table platform.orders add column if not exists confirmed_at timestamptz;
alter table platform.orders add column if not exists claim_hash text check (claim_hash is null or claim_hash ~ '^[0-9a-f]{64}$');
