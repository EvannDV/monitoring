-- =============================================================================
--  PC Monitor — 0004 : mise à jour de l'agent depuis le panneau
--  À exécuter après 0003_social.sql (SQL Editor de Supabase → Run). Rejouable.
--
--  Ajoute la commande « agent_update » à la liste fermée. L'agent ne peut installer
--  que la dernière Release GitHub du dépôt figé dans son exe (empreinte SHA-256
--  vérifiée, jamais de version plus ancienne) : la commande ne prend aucun argument.
-- =============================================================================

create or replace function public.validate_command(p_agent uuid, p_kind text, p_args jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_ids jsonb; v_known jsonb;
begin
  if p_kind in ('run_benchmark', 'net_speedtest', 'game_mode_on', 'game_mode_off', 'boost_on', 'boost_off',
                'rescan', 'driver_scan', 'agent_update') then
    return '{}'::jsonb;
  elsif p_kind = 'steam_install' then
    if public.json_int(p_args -> 'appid', 0, 100000000, 0) < 1 then raise exception 'invalid appid' using errcode = '22023'; end if;
    return jsonb_build_object('appid', public.json_int(p_args -> 'appid', 1, 100000000, 1));
  elsif p_kind = 'driver_install' then
    -- Uniquement des mises à jour que Windows Update a proposées à CE PC.
    select driver_updates into v_known from public.agents where id = p_agent;
    select coalesce(jsonb_agg(lower(e #>> '{}')), '[]'::jsonb) into v_ids
    from (select e from jsonb_array_elements(case when jsonb_typeof(p_args -> 'update_ids') = 'array' then p_args -> 'update_ids' else '[]'::jsonb end) e limit 10) s
    where exists (select 1 from jsonb_array_elements(coalesce(v_known, '[]'::jsonb)) k where k ->> 'id' = lower(e #>> '{}'));
    if jsonb_array_length(v_ids) = 0 then raise exception 'unknown driver update' using errcode = '22023'; end if;
    return jsonb_build_object('update_ids', v_ids);
  end if;
  raise exception 'invalid command' using errcode = '22023';
end $$;

revoke all on function public.validate_command(uuid, text, jsonb) from public, anon, authenticated;
