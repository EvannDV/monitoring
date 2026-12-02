-- =============================================================================
--  PC Monitor — 0009 : estimation du prix par IA (Gemini + recherche Google)
--  À exécuter après 0008_drop_market.sql (SQL Editor de Supabase → Run). Rejouable.
--
--  La fonction Edge « estimate » demande à Gemini, avec une recherche Google en direct,
--  le prix de revente actuel du PC. L'autorisation et les limites sont décidées ici :
--  ai_estimate_begin() vérifie que l'appelant contrôle le PC (propriétaire ou admin, A2F),
--  applique les limites et renvoie uniquement la configuration (jamais nom, IP, n° de série).
-- =============================================================================

create table if not exists public.ai_estimates (
  agent_id    uuid primary key references public.agents(id) on delete cascade,
  created_at  timestamptz not null default now(),
  created_by  uuid references public.profiles(id) on delete set null,
  model       text,
  data        jsonb not null,
  sources     jsonb not null default '[]'::jsonb,
  queries     jsonb not null default '[]'::jsonb
);

create table if not exists public.ai_estimate_log (
  id       bigint generated always as identity primary key,
  user_id  uuid not null references public.profiles(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  at       timestamptz not null default now()
);
create index if not exists ai_estimate_log_user_idx on public.ai_estimate_log (user_id, at desc);

alter table public.ai_estimates enable row level security;
alter table public.ai_estimate_log enable row level security;
revoke all on public.ai_estimates, public.ai_estimate_log from anon, authenticated, public;
grant select on public.ai_estimates to authenticated;
grant all on public.ai_estimates, public.ai_estimate_log to service_role;
drop policy if exists ai_estimates_select on public.ai_estimates;
create policy ai_estimates_select on public.ai_estimates for select to authenticated
  using (public.can_control_agent(agent_id));

-- Appelée par la fonction « estimate » AVEC le jeton de l'utilisateur.
create or replace function public.ai_estimate_begin(p_agent uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me uuid := (select auth.uid()); a public.agents%rowtype;
begin
  if not public.can_control_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.ai_estimate_log where agent_id = p_agent and at > now() - interval '2 minutes') then
    raise exception 'une estimation vient d''être faite : réessaie dans 2 minutes' using errcode = '54000';
  end if;
  if (select count(*) from public.ai_estimate_log where user_id = v_me and at > now() - interval '1 day') >= 20 then
    raise exception '20 estimations par jour maximum' using errcode = '54000';
  end if;
  select * into a from public.agents where id = p_agent;
  if a.inventory -> 'hardware' ->> 'cpu' is null then
    raise exception 'le PC n''a pas encore envoyé sa configuration' using errcode = 'P0001';
  end if;
  insert into public.ai_estimate_log (user_id, agent_id) values (v_me, p_agent);
  return jsonb_build_object(
    'hardware', jsonb_build_object(
      'cpu', a.inventory -> 'hardware' ->> 'cpu',
      'gpus', (select coalesce(jsonb_agg(g ->> 'name'), '[]'::jsonb) from jsonb_array_elements(coalesce(a.inventory -> 'hardware' -> 'gpus', '[]'::jsonb)) g),
      'ram_bytes', a.inventory -> 'hardware' -> 'ram_bytes', 'ram_mts', a.inventory -> 'hardware' ->> 'ram_mts',
      'board', a.inventory -> 'hardware' ->> 'board',
      'disks', (select coalesce(jsonb_agg(jsonb_build_object('name', d ->> 'name', 'type', d ->> 'type', 'size', d -> 'size')), '[]'::jsonb)
                  from jsonb_array_elements(coalesce(a.health -> 'disks', a.inventory -> 'hardware' -> 'disks', '[]'::jsonb)) d)),
    'system', jsonb_build_object(
      'manufacturer', a.health -> 'system' ->> 'manufacturer', 'model', a.health -> 'system' ->> 'model',
      'laptop', coalesce((a.health -> 'system' ->> 'laptop')::boolean, false),
      'windows', a.health -> 'system' ->> 'windows', 'windows_activated', a.health -> 'system' -> 'windows_activated'),
    'condition', jsonb_build_object(
      'battery_wear_pct', a.health -> 'battery' -> 'wear_pct',
      'disks_wear_pct', (select jsonb_agg(d -> 'wear_pct') from jsonb_array_elements(coalesce(a.health -> 'disks', '[]'::jsonb)) d),
      'cpu_load_max_c', a.health -> 'temps' -> 'load_cpu_max',
      'thermal_throttle', a.health -> 'temps' -> 'cpu_thermal_throttle'),
    'purchase', jsonb_build_object('year', extract(year from a.purchase_date)::int, 'condition', a.purchase_condition));
end $$;

-- Le certificat reprend l'estimation IA si elle a moins de 7 jours (copie figée, comme le reste).
create or replace function public.create_certificate(p_agent uuid, p_note text, p_show_value boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id text; v_at timestamptz; v_snap jsonb; v_ai jsonb;
begin
  if not public.can_control_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  select health_at into v_at from public.agents where id = p_agent;
  if v_at is null or v_at < now() - interval '24 hours' then
    raise exception 'bilan de santé trop ancien : lance une nouvelle analyse' using errcode = 'P0001';
  end if;
  if (select count(*) from public.certificates where agent_id = p_agent and created_at > now() - interval '1 day') >= 10 then
    raise exception '10 certificats par jour maximum' using errcode = '54000';
  end if;
  v_snap := public.certificate_snapshot(p_agent);
  select jsonb_build_object('low', data -> 'low', 'high', data -> 'high', 'mid', data -> 'mid', 'summary', data -> 'summary',
                            'at', created_at, 'sources', sources)
    into v_ai from public.ai_estimates where agent_id = p_agent and created_at > now() - interval '7 days';
  if v_ai is not null then v_snap := v_snap || jsonb_build_object('value_ai', v_ai); end if;
  v_id := rtrim(translate(encode(extensions.gen_random_bytes(16), 'base64'), '+/', '-_'), '=');
  insert into public.certificates (id, agent_id, created_by, note, show_value, data)
  values (v_id, p_agent, (select auth.uid()), public.clean_text(p_note, 300), coalesce(p_show_value, true), v_snap);
  perform public.audit('certificate.create', jsonb_build_object('agent_id', p_agent, 'id', v_id));
  return jsonb_build_object('id', v_id);
end $$;

revoke execute on function public.ai_estimate_begin(uuid), public.create_certificate(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.ai_estimate_begin(uuid), public.create_certificate(uuid, text, boolean) to authenticated;
