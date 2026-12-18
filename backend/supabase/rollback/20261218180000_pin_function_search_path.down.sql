-- Rollback for the search_path pin of 2026-12-18: back to the caller's search_path.
BEGIN;
ALTER FUNCTION public.add_purchased_coins(p_user_id character varying, p_amount integer, p_reason character varying, p_platform character varying, p_iap_transaction_id character varying) RESET search_path;
ALTER FUNCTION public.increment_ai_calls(uid uuid) RESET search_path;
ALTER FUNCTION public.recompute_company_rank(company_keys text[]) RESET search_path;
ALTER FUNCTION public.spend_coins(p_user_id character varying, p_amount integer, p_reason character varying, p_game_id uuid, p_creator_id character varying, p_platform character varying) RESET search_path;
ALTER FUNCTION public.update_updated_at_column() RESET search_path;
COMMIT;
