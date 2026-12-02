-- =============================================================================
--  PC Monitor — 0007 : prix du marché de l'occasion (eBay France)
--  À exécuter après 0006_resale.sql (SQL Editor de Supabase → Run). Rejouable.
--
--  La fonction Edge « market » remplit market_prices avec le prix médian des annonces
--  d'occasion en cours (et du neuf pour les pièces encore vendues), relevé chaque jour.
--  Le site s'en sert pour l'estimation de revente et les upgrades ; la table de
--  web/data/prices.json ne sert plus qu'en secours (pièce sans assez d'annonces).
-- =============================================================================

create table if not exists public.market_prices (
  key          text primary key check (key ~ '^(gpu|cpu|laptop):[a-z0-9 .-]{1,120}$'),
  kind         text not null check (kind in ('gpu', 'cpu', 'laptop')),
  query        text not null check (char_length(query) between 2 and 140),
  has_new      boolean not null default false,
  median       integer, p25 integer, p75 integer,
  samples      integer not null default 0,
  new_median   integer,
  new_samples  integer not null default 0,
  source       text not null default 'ebay.fr',
  updated_at   timestamptz
);

-- Prix publics (aucune donnée personnelle) : lisibles par le site, y compris la page du certificat.
alter table public.market_prices enable row level security;
revoke all on public.market_prices from anon, authenticated, public;
grant select on public.market_prices to anon, authenticated;
grant all on public.market_prices to service_role;
drop policy if exists market_prices_read on public.market_prices;
create policy market_prices_read on public.market_prices for select to anon, authenticated using (true);

-- Pièces suivies (mêmes clés que web/data/prices.json).
insert into public.market_prices (key, kind, query, has_new) values
  ('gpu:rtx 5090', 'gpu', 'RTX 5090', true),
  ('gpu:rtx 5080', 'gpu', 'RTX 5080', true),
  ('gpu:rtx 5070 ti', 'gpu', 'RTX 5070 Ti', true),
  ('gpu:rtx 5070', 'gpu', 'RTX 5070', true),
  ('gpu:rtx 5060 ti', 'gpu', 'RTX 5060 Ti', true),
  ('gpu:rtx 5060', 'gpu', 'RTX 5060', true),
  ('gpu:rtx 4090', 'gpu', 'RTX 4090', false),
  ('gpu:rtx 4080 super', 'gpu', 'RTX 4080 Super', false),
  ('gpu:rtx 4080', 'gpu', 'RTX 4080', false),
  ('gpu:rtx 4070 ti super', 'gpu', 'RTX 4070 Ti Super', false),
  ('gpu:rtx 4070 ti', 'gpu', 'RTX 4070 Ti', false),
  ('gpu:rtx 4070 super', 'gpu', 'RTX 4070 Super', false),
  ('gpu:rtx 4070', 'gpu', 'RTX 4070', false),
  ('gpu:rtx 4060 ti', 'gpu', 'RTX 4060 Ti', false),
  ('gpu:rtx 4060', 'gpu', 'RTX 4060', false),
  ('gpu:rtx 3090 ti', 'gpu', 'RTX 3090 Ti', false),
  ('gpu:rtx 3090', 'gpu', 'RTX 3090', false),
  ('gpu:rtx 3080 ti', 'gpu', 'RTX 3080 Ti', false),
  ('gpu:rtx 3080', 'gpu', 'RTX 3080', false),
  ('gpu:rtx 3070 ti', 'gpu', 'RTX 3070 Ti', false),
  ('gpu:rtx 3070', 'gpu', 'RTX 3070', false),
  ('gpu:rtx 3060 ti', 'gpu', 'RTX 3060 Ti', false),
  ('gpu:rtx 3060', 'gpu', 'RTX 3060', false),
  ('gpu:rtx 3050', 'gpu', 'RTX 3050', false),
  ('gpu:rtx 2080 ti', 'gpu', 'RTX 2080 Ti', false),
  ('gpu:rtx 2080 super', 'gpu', 'RTX 2080 Super', false),
  ('gpu:rtx 2080', 'gpu', 'RTX 2080', false),
  ('gpu:rtx 2070 super', 'gpu', 'RTX 2070 Super', false),
  ('gpu:rtx 2070', 'gpu', 'RTX 2070', false),
  ('gpu:rtx 2060 super', 'gpu', 'RTX 2060 Super', false),
  ('gpu:rtx 2060', 'gpu', 'RTX 2060', false),
  ('gpu:gtx 1660 super', 'gpu', 'GTX 1660 Super', false),
  ('gpu:gtx 1660 ti', 'gpu', 'GTX 1660 Ti', false),
  ('gpu:gtx 1660', 'gpu', 'GTX 1660', false),
  ('gpu:gtx 1650 super', 'gpu', 'GTX 1650 Super', false),
  ('gpu:gtx 1650', 'gpu', 'GTX 1650', false),
  ('gpu:gtx 1080 ti', 'gpu', 'GTX 1080 Ti', false),
  ('gpu:gtx 1080', 'gpu', 'GTX 1080', false),
  ('gpu:gtx 1070 ti', 'gpu', 'GTX 1070 Ti', false),
  ('gpu:gtx 1070', 'gpu', 'GTX 1070', false),
  ('gpu:gtx 1060 6gb', 'gpu', 'GTX 1060 6 Go', false),
  ('gpu:gtx 1060 3gb', 'gpu', 'GTX 1060 3 Go', false),
  ('gpu:gtx 1060', 'gpu', 'GTX 1060', false),
  ('gpu:gtx 1050 ti', 'gpu', 'GTX 1050 Ti', false),
  ('gpu:gtx 1050', 'gpu', 'GTX 1050', false),
  ('gpu:gtx 970', 'gpu', 'GTX 970', false),
  ('gpu:gtx 960', 'gpu', 'GTX 960', false),
  ('gpu:rx 9070 xt', 'gpu', 'RX 9070 XT', true),
  ('gpu:rx 9070', 'gpu', 'RX 9070', true),
  ('gpu:rx 9060 xt', 'gpu', 'RX 9060 XT', true),
  ('gpu:rx 7900 xtx', 'gpu', 'RX 7900 XTX', false),
  ('gpu:rx 7900 xt', 'gpu', 'RX 7900 XT', false),
  ('gpu:rx 7900 gre', 'gpu', 'RX 7900 GRE', false),
  ('gpu:rx 7800 xt', 'gpu', 'RX 7800 XT', false),
  ('gpu:rx 7700 xt', 'gpu', 'RX 7700 XT', false),
  ('gpu:rx 7600 xt', 'gpu', 'RX 7600 XT', false),
  ('gpu:rx 7600', 'gpu', 'RX 7600', false),
  ('gpu:rx 6950 xt', 'gpu', 'RX 6950 XT', false),
  ('gpu:rx 6900 xt', 'gpu', 'RX 6900 XT', false),
  ('gpu:rx 6800 xt', 'gpu', 'RX 6800 XT', false),
  ('gpu:rx 6800', 'gpu', 'RX 6800', false),
  ('gpu:rx 6750 xt', 'gpu', 'RX 6750 XT', false),
  ('gpu:rx 6700 xt', 'gpu', 'RX 6700 XT', false),
  ('gpu:rx 6700', 'gpu', 'RX 6700', false),
  ('gpu:rx 6650 xt', 'gpu', 'RX 6650 XT', false),
  ('gpu:rx 6600 xt', 'gpu', 'RX 6600 XT', false),
  ('gpu:rx 6600', 'gpu', 'RX 6600', false),
  ('gpu:rx 6500 xt', 'gpu', 'RX 6500 XT', false),
  ('gpu:rx 6400', 'gpu', 'RX 6400', false),
  ('gpu:rx 5700 xt', 'gpu', 'RX 5700 XT', false),
  ('gpu:rx 5700', 'gpu', 'RX 5700', false),
  ('gpu:rx 5600 xt', 'gpu', 'RX 5600 XT', false),
  ('gpu:rx 5500 xt', 'gpu', 'RX 5500 XT', false),
  ('gpu:rx 590', 'gpu', 'RX 590', false),
  ('gpu:rx 580', 'gpu', 'RX 580', false),
  ('gpu:rx 570', 'gpu', 'RX 570', false),
  ('gpu:vega 64', 'gpu', 'RX Vega 64', false),
  ('gpu:vega 56', 'gpu', 'RX Vega 56', false),
  ('gpu:arc b580', 'gpu', 'Arc B580', true),
  ('gpu:arc b570', 'gpu', 'Arc B570', true),
  ('gpu:arc a770', 'gpu', 'Arc A770', false),
  ('gpu:arc a750', 'gpu', 'Arc A750', false),
  ('gpu:arc a580', 'gpu', 'Arc A580', false),
  ('gpu:arc a380', 'gpu', 'Arc A380', false),
  ('cpu:9950x3d', 'cpu', 'Ryzen 9 9950X3D', true),
  ('cpu:9950x', 'cpu', 'Ryzen 9 9950X', true),
  ('cpu:9900x', 'cpu', 'Ryzen 9 9900X', true),
  ('cpu:9800x3d', 'cpu', 'Ryzen 7 9800X3D', true),
  ('cpu:9700x', 'cpu', 'Ryzen 7 9700X', true),
  ('cpu:9600x', 'cpu', 'Ryzen 5 9600X', true),
  ('cpu:9600', 'cpu', 'Ryzen 5 9600', true),
  ('cpu:7950x3d', 'cpu', 'Ryzen 9 7950X3D', false),
  ('cpu:7950x', 'cpu', 'Ryzen 9 7950X', false),
  ('cpu:7900x', 'cpu', 'Ryzen 9 7900X', false),
  ('cpu:7900', 'cpu', 'Ryzen 9 7900', false),
  ('cpu:7800x3d', 'cpu', 'Ryzen 7 7800X3D', true),
  ('cpu:7700x', 'cpu', 'Ryzen 7 7700X', false),
  ('cpu:7700', 'cpu', 'Ryzen 7 7700', false),
  ('cpu:7600x', 'cpu', 'Ryzen 5 7600X', false),
  ('cpu:7600', 'cpu', 'Ryzen 5 7600', true),
  ('cpu:8700g', 'cpu', 'Ryzen 7 8700G', false),
  ('cpu:8600g', 'cpu', 'Ryzen 5 8600G', false),
  ('cpu:8500g', 'cpu', 'Ryzen 5 8500G', false),
  ('cpu:5950x', 'cpu', 'Ryzen 9 5950X', false),
  ('cpu:5900x', 'cpu', 'Ryzen 9 5900X', false),
  ('cpu:5800x3d', 'cpu', 'Ryzen 7 5800X3D', false),
  ('cpu:5700x3d', 'cpu', 'Ryzen 7 5700X3D', true),
  ('cpu:5800x', 'cpu', 'Ryzen 7 5800X', false),
  ('cpu:5700x', 'cpu', 'Ryzen 7 5700X', true),
  ('cpu:5700g', 'cpu', 'Ryzen 7 5700G', false),
  ('cpu:5600x3d', 'cpu', 'Ryzen 5 5600X3D', false),
  ('cpu:5600x', 'cpu', 'Ryzen 5 5600X', false),
  ('cpu:5600g', 'cpu', 'Ryzen 5 5600G', false),
  ('cpu:5600', 'cpu', 'Ryzen 5 5600', true),
  ('cpu:5500', 'cpu', 'Ryzen 5 5500', true),
  ('cpu:3950x', 'cpu', 'Ryzen 9 3950X', false),
  ('cpu:3900x', 'cpu', 'Ryzen 9 3900X', false),
  ('cpu:3800x', 'cpu', 'Ryzen 7 3800X', false),
  ('cpu:3700x', 'cpu', 'Ryzen 7 3700X', false),
  ('cpu:3600x', 'cpu', 'Ryzen 5 3600X', false),
  ('cpu:3600', 'cpu', 'Ryzen 5 3600', false),
  ('cpu:3400g', 'cpu', 'Ryzen 5 3400G', false),
  ('cpu:3200g', 'cpu', 'Ryzen 3 3200G', false),
  ('cpu:2700x', 'cpu', 'Ryzen 7 2700X', false),
  ('cpu:2600x', 'cpu', 'Ryzen 5 2600X', false),
  ('cpu:2600', 'cpu', 'Ryzen 5 2600', false),
  ('cpu:1700', 'cpu', 'Ryzen 7 1700', false),
  ('cpu:1600', 'cpu', 'Ryzen 5 1600', false),
  ('cpu:ultra 9 285k', 'cpu', 'Core Ultra 9 285K', true),
  ('cpu:ultra 7 265k', 'cpu', 'Core Ultra 7 265K', true),
  ('cpu:ultra 5 245k', 'cpu', 'Core Ultra 5 245K', true),
  ('cpu:i9-14900k', 'cpu', 'Intel Core i9-14900k', false),
  ('cpu:i7-14700k', 'cpu', 'Intel Core i7-14700k', true),
  ('cpu:i5-14600k', 'cpu', 'Intel Core i5-14600k', true),
  ('cpu:i5-14400', 'cpu', 'Intel Core i5-14400', true),
  ('cpu:i9-13900k', 'cpu', 'Intel Core i9-13900k', false),
  ('cpu:i7-13700k', 'cpu', 'Intel Core i7-13700k', false),
  ('cpu:i5-13600k', 'cpu', 'Intel Core i5-13600k', false),
  ('cpu:i5-13400', 'cpu', 'Intel Core i5-13400', false),
  ('cpu:i9-12900k', 'cpu', 'Intel Core i9-12900k', false),
  ('cpu:i7-12700k', 'cpu', 'Intel Core i7-12700k', false),
  ('cpu:i7-12700', 'cpu', 'Intel Core i7-12700', false),
  ('cpu:i5-12600k', 'cpu', 'Intel Core i5-12600k', false),
  ('cpu:i5-12400', 'cpu', 'Intel Core i5-12400', true),
  ('cpu:i3-12100', 'cpu', 'Intel Core i3-12100', false),
  ('cpu:i9-11900k', 'cpu', 'Intel Core i9-11900k', false),
  ('cpu:i7-11700k', 'cpu', 'Intel Core i7-11700k', false),
  ('cpu:i5-11600k', 'cpu', 'Intel Core i5-11600k', false),
  ('cpu:i5-11400', 'cpu', 'Intel Core i5-11400', false),
  ('cpu:i9-10900k', 'cpu', 'Intel Core i9-10900k', false),
  ('cpu:i7-10700k', 'cpu', 'Intel Core i7-10700k', false),
  ('cpu:i7-10700', 'cpu', 'Intel Core i7-10700', false),
  ('cpu:i5-10600k', 'cpu', 'Intel Core i5-10600k', false),
  ('cpu:i5-10400', 'cpu', 'Intel Core i5-10400', false),
  ('cpu:i3-10100', 'cpu', 'Intel Core i3-10100', false),
  ('cpu:i9-9900k', 'cpu', 'Intel Core i9-9900k', false),
  ('cpu:i7-9700k', 'cpu', 'Intel Core i7-9700k', false),
  ('cpu:i5-9600k', 'cpu', 'Intel Core i5-9600k', false),
  ('cpu:i5-9400', 'cpu', 'Intel Core i5-9400', false),
  ('cpu:i7-8700k', 'cpu', 'Intel Core i7-8700k', false),
  ('cpu:i7-8700', 'cpu', 'Intel Core i7-8700', false),
  ('cpu:i5-8600k', 'cpu', 'Intel Core i5-8600k', false),
  ('cpu:i5-8400', 'cpu', 'Intel Core i5-8400', false),
  ('cpu:i7-7700k', 'cpu', 'Intel Core i7-7700k', false),
  ('cpu:i5-7600k', 'cpu', 'Intel Core i5-7600k', false),
  ('cpu:i7-6700k', 'cpu', 'Intel Core i7-6700k', false)
on conflict (key) do update set query = excluded.query, has_new = excluded.has_new;

-- Appelle la fonction « market » (relevé des prix les plus anciens).
create or replace function public.market_kick()
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text; v_key text; v_secret text;
begin
  select value #>> '{}' into v_url from public.settings where key = 'market_function_url';
  select value #>> '{}' into v_key from public.settings where key = 'market_anon_key';
  select value #>> '{}' into v_secret from public.settings where key = 'market_secret';
  if v_url is null or v_secret is null or to_regproc('net.http_post') is null then return; end if;
  begin
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 120000)'
      using v_url, '{}'::jsonb,
            jsonb_build_object('Content-Type', 'application/json', 'x-market-secret', v_secret,
                               'Authorization', 'Bearer ' || coalesce(v_key, ''), 'apikey', coalesce(v_key, ''));
  exception when others then null;
  end;
end $$;

create or replace function public.admin_setup_market(p_function_url text, p_anon_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  if p_function_url !~ '^https://[a-z0-9-]+\.supabase\.co/functions/v1/market$' then
    raise exception 'URL de fonction invalide' using errcode = '22023';
  end if;
  if p_anon_key is null or char_length(p_anon_key) > 1024 or p_anon_key ~ '\s' then
    raise exception 'clé invalide' using errcode = '22023';
  end if;
  insert into public.settings values ('market_function_url', to_jsonb(p_function_url)) on conflict (key) do update set value = excluded.value;
  insert into public.settings values ('market_anon_key', to_jsonb(p_anon_key)) on conflict (key) do update set value = excluded.value;
  insert into public.settings values ('market_secret', to_jsonb(encode(extensions.gen_random_bytes(32), 'hex'))) on conflict (key) do nothing;
  perform public.audit('settings.market', jsonb_build_object('url', p_function_url));
  perform public.market_kick();
end $$;

create or replace function public.admin_market_refresh()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  perform public.market_kick();
end $$;

create or replace function public.admin_market_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  return jsonb_build_object(
    'configured', exists (select 1 from public.settings where key = 'market_function_url'),
    'pg_net', to_regproc('net.http_post') is not null,
    'tracked', (select count(*) from public.market_prices where kind in ('gpu', 'cpu')),
    'priced', (select count(*) from public.market_prices where kind in ('gpu', 'cpu') and samples >= 5 and updated_at > now() - interval '10 days'),
    'laptops', (select count(*) from public.market_prices where kind = 'laptop' and samples >= 5),
    'last', (select max(updated_at) from public.market_prices));
end $$;

-- Relevé toutes les 2 heures (40 pièces à chaque fois : tout est rafraîchi chaque jour).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('pcm-market', '17 */2 * * *', 'select public.market_kick()');
  end if;
exception when others then raise notice 'pg_cron indisponible : relevé des prix à lancer depuis l''administration';
end $$;

revoke execute on function public.market_kick(), public.admin_setup_market(text, text), public.admin_market_refresh(), public.admin_market_status()
from public, anon, authenticated;
grant execute on function public.admin_setup_market(text, text), public.admin_market_refresh(), public.admin_market_status() to authenticated;
