-- =============================================================================
--  PC Monitor — 0008 : retrait du relevé de prix eBay (facultatif, rejouable)
--  Les prix viennent désormais uniquement de web/data/prices.json, recalé sur le marché.
--  Cette migration supprime ce que 0007 avait ajouté (tâche planifiée, fonctions, table).
-- =============================================================================

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('pcm-market');
  end if;
exception when others then null;
end $$;

drop function if exists public.admin_market_status();
drop function if exists public.admin_market_refresh();
drop function if exists public.admin_setup_market(text, text);
drop function if exists public.market_kick();
drop table if exists public.market_prices;
delete from public.settings where key in ('market_function_url', 'market_anon_key', 'market_secret');
