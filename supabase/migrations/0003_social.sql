-- =============================================================================
--  PC Monitor v3 — le « QG » entre potes
--  À exécuter APRÈS 0001 et 0002. Ré-exécutable.
--
--  Modèle de confidentialité :
--   * Chaque machine a un PROPRIÉTAIRE (owner_id). Le propriétaire et les admins
--     voient tout (processus, IP, capteurs…) et peuvent la piloter (Boost, pilotes).
--   * Les autres potes ne voient qu'une vue « sociale » choisie : statut, jeu en cours,
--     FPS, températures, config, badges, classements. Jamais les processus ni l'IP.
--     Cette vue passe uniquement par des fonctions SECURITY DEFINER qui renvoient
--     des champs listés un par un.
--   * Les mises à jour de pilotes passent exclusivement par Windows Update : seules
--     les mises à jour proposées par Microsoft pour CE PC (et signalées par l'agent)
--     peuvent être installées, et seulement par son propriétaire ou un admin.
-- =============================================================================

-- -----------------------------------------------------------------------------
--  Profils et propriété des machines
-- -----------------------------------------------------------------------------

alter table public.profiles
  add column if not exists display_name  text check (display_name is null or char_length(display_name) between 1 and 32),
  add column if not exists color         text not null default '#22d3ee' check (color ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists avatar        text check (avatar is null or char_length(avatar) between 1 and 8),
  add column if not exists bio           text check (bio is null or char_length(bio) <= 140),
  add column if not exists tz            text not null default 'Europe/Paris',
  add column if not exists share_library boolean not null default true;

alter table public.agents
  add column if not exists owner_id           uuid references public.profiles(id) on delete set null,
  add column if not exists driver_updates     jsonb,
  add column if not exists driver_updates_at  timestamptz;
create index if not exists agents_owner_idx on public.agents (owner_id);

alter table public.commands add column if not exists not_before timestamptz not null default now();
alter table public.benchmarks add column if not exists challenge_id bigint;

-- Le propriétaire voit sa machine comme un admin.
create or replace function public.owns_agent(p_agent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_active_user() and exists (
    select 1 from public.agents a where a.id = p_agent and a.owner_id = (select auth.uid()))
$$;

create or replace function public.can_control_agent(p_agent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_admin() or public.owns_agent(p_agent)
$$;

create or replace function public.can_see_agent(p_agent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_admin() or public.owns_agent(p_agent) or (
    public.is_active_user() and exists (
      select 1 from public.machine_access a where a.agent_id = p_agent and a.user_id = (select auth.uid())))
$$;

-- Les potes voient le profil des autres (nom, couleur, avatar : rien de sensible).
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (public.is_active_user());

-- -----------------------------------------------------------------------------
--  Nouvelles tables
-- -----------------------------------------------------------------------------

create table if not exists public.daily_stats (
  agent_id      uuid not null references public.agents(id) on delete cascade,
  day           date not null,
  samples       integer not null default 0,    -- 1 échantillon ≈ 5 s en ligne
  game_samples  integer not null default 0,
  max_uptime_s  integer,
  max_cpu_temp  real,
  max_gpu_temp  real,
  max_ping      real,
  primary key (agent_id, day)
);

create table if not exists public.messages (
  id      bigint generated always as identity primary key,
  ts      timestamptz not null default now(),
  user_id uuid references public.profiles(id) on delete cascade,
  kind    text not null default 'user' check (kind in ('user', 'system', 'recap', 'lfg', 'badge', 'challenge', 'title')),
  body    text not null check (char_length(body) between 1 and 1000),
  data    jsonb
);
create index if not exists messages_ts_idx on public.messages (ts desc);

create table if not exists public.lfg_calls (
  id         bigint generated always as identity primary key,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '3 hours',
  game_key   text,
  game_name  text,
  message    text check (message is null or char_length(message) <= 140)
);
create table if not exists public.lfg_responses (
  call_id    bigint not null references public.lfg_calls(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  answer     text not null check (answer in ('ready', 'soon', 'no')),
  updated_at timestamptz not null default now(),
  primary key (call_id, user_id)
);

create table if not exists public.badges (
  user_id     uuid not null references public.profiles(id) on delete cascade,
  badge       text not null,
  unlocked_at timestamptz not null default now(),
  data        jsonb,
  primary key (user_id, badge)
);

create table if not exists public.titles (
  week     date not null,
  title    text not null,
  user_id  uuid references public.profiles(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  value    real,
  label    text,
  primary key (week, title)
);

create table if not exists public.challenges (
  id         bigint generated always as identity primary key,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  title      text not null check (char_length(title) between 1 and 60),
  starts_at  timestamptz not null
);
create table if not exists public.challenge_entries (
  challenge_id bigint not null references public.challenges(id) on delete cascade,
  agent_id     uuid not null references public.agents(id) on delete cascade,
  joined_by    uuid references public.profiles(id) on delete set null,
  command_id   bigint,
  primary key (challenge_id, agent_id)
);

alter table public.daily_stats       enable row level security;
alter table public.messages          enable row level security;
alter table public.lfg_calls         enable row level security;
alter table public.lfg_responses     enable row level security;
alter table public.badges            enable row level security;
alter table public.titles            enable row level security;
alter table public.challenges        enable row level security;
alter table public.challenge_entries enable row level security;

revoke all on public.daily_stats, public.messages, public.lfg_calls, public.lfg_responses, public.badges,
              public.titles, public.challenges, public.challenge_entries from anon, authenticated, public;
grant select on public.daily_stats, public.messages, public.lfg_calls, public.lfg_responses, public.badges,
                public.titles, public.challenges, public.challenge_entries to authenticated;
grant all on public.daily_stats, public.messages, public.lfg_calls, public.lfg_responses, public.badges,
             public.titles, public.challenges, public.challenge_entries to service_role;

drop policy if exists daily_select on public.daily_stats;
create policy daily_select on public.daily_stats for select to authenticated using (public.can_see_agent(agent_id));
do $$
declare t text;
begin
  foreach t in array array['messages', 'lfg_calls', 'lfg_responses', 'badges', 'titles', 'challenges', 'challenge_entries'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_active_user())', t || '_select', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
--  Statistiques quotidiennes (alimentées à chaque ligne d'historique)
-- -----------------------------------------------------------------------------

create or replace function public.track_daily()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_up int;
begin
  select case when jsonb_typeof(last_data -> 'host' -> 'uptime_s') = 'number'
              then least((last_data -> 'host' ->> 'uptime_s')::numeric, 2000000000)::int end
    into v_up from public.agents where id = new.agent_id;
  insert into public.daily_stats as d (agent_id, day, samples, game_samples, max_uptime_s, max_cpu_temp, max_gpu_temp, max_ping)
  values (new.agent_id, current_date, 1, case when new.fps is not null then 1 else 0 end, v_up,
          new.cpu_temp, new.gpu_temp, new.ping_ms)
  on conflict (agent_id, day) do update set
    samples      = d.samples + 1,
    game_samples = d.game_samples + excluded.game_samples,
    max_uptime_s = greatest(d.max_uptime_s, excluded.max_uptime_s),
    max_cpu_temp = greatest(d.max_cpu_temp, excluded.max_cpu_temp),
    max_gpu_temp = greatest(d.max_gpu_temp, excluded.max_gpu_temp),
    max_ping     = greatest(d.max_ping, excluded.max_ping);
  return null;
end $$;

drop trigger if exists metrics_daily on public.metrics;
create trigger metrics_daily after insert on public.metrics for each row execute function public.track_daily();

-- -----------------------------------------------------------------------------
--  Agent : synchronisation (+ notifications) et rapports (+ pilotes, défis)
-- -----------------------------------------------------------------------------

drop function if exists public.agent_sync(text);
create or replace function public.agent_sync(p_token text, p_since timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_agent uuid; v_owner uuid; v_policy jsonb; v_cmds jsonb; v_notify jsonb;
begin
  v_agent := public.agent_from_token(p_token);
  update public.commands set status = 'expired'
   where agent_id = v_agent and status in ('pending', 'sent') and not_before < now() - interval '1 hour';

  with picked as (
    update public.commands set status = 'sent', sent_at = now()
     where id in (select id from public.commands
                   where agent_id = v_agent and status = 'pending' and not_before <= now()
                   order by not_before limit 10)
    returning id, kind, args, not_before
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'args', args) order by not_before), '[]'::jsonb)
    into v_cmds from picked;

  select policy, owner_id into v_policy, v_owner from public.agents where id = v_agent;

  -- Notifications pour le propriétaire du PC : appels « qui est chaud ? » récents.
  select coalesce(jsonb_agg(jsonb_build_object(
           'title', coalesce(p.display_name, split_part(p.email, '@', 1)) || ' est chaud pour une game !',
           'body', coalesce(c.game_name, 'N''importe quel jeu') || coalesce(' — ' || c.message, ''))), '[]'::jsonb)
    into v_notify
  from public.lfg_calls c join public.profiles p on p.id = c.created_by
  where c.created_at > greatest(coalesce(p_since, now() - interval '1 minute'), now() - interval '10 minutes')
    and c.expires_at > now() and c.created_by is distinct from v_owner;

  return jsonb_build_object(
    'policy', public.sanitize_policy(coalesce(v_policy, '{}'::jsonb)),
    'commands', v_cmds, 'notify', v_notify, 'server_time', now());
end $$;

create or replace function public.agent_report(p_token text, p_kind text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_agent uuid;
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_kind text; v_sev text; v_id bigint; v_recent boolean; v_ch bigint;
begin
  v_agent := public.agent_from_token(p_token);
  if jsonb_typeof(p) <> 'object' or pg_column_size(p) > 524288 then
    raise exception 'payload rejected' using errcode = '22023';
  end if;

  if p_kind = 'session' then
    if public.json_int(p -> 'duration_s', 0, 86400 * 2, 0) < 30 then
      return jsonb_build_object('ok', true, 'skipped', 'too short');
    end if;
    insert into public.game_sessions (
      agent_id, game_key, game_name, exe, launcher, started_at, ended_at, duration_s, frames,
      avg_fps, low1_fps, low01_fps, p99_frametime, stutters, max_cpu_temp, max_gpu_temp,
      avg_cpu_load, avg_gpu_load, gpu_bound_pct, bottleneck, fps_cap, cpu_throttle_pct, gpu_throttle_pct,
      avg_ping_ms, gpu_driver, resolution, frametimes, fps_timeline, background)
    values (
      v_agent,
      coalesce(public.json_text(p -> 'game_key', 120), 'unknown'),
      coalesce(public.json_text(p -> 'game_name', 120), 'Jeu inconnu'),
      public.json_text(p -> 'exe', 120), public.json_text(p -> 'launcher', 32),
      least(now(), coalesce((public.json_text(p -> 'started_at', 40))::timestamptz, now())),
      least(now(), coalesce((public.json_text(p -> 'ended_at', 40))::timestamptz, now())),
      public.json_int(p -> 'duration_s', 0, 86400 * 2, 0),
      public.json_int(p -> 'frames', 0, 2000000000, null),
      public.json_real(p -> 'avg_fps'), public.json_real(p -> 'low1_fps'), public.json_real(p -> 'low01_fps'),
      public.json_real(p -> 'p99_frametime'), public.json_int(p -> 'stutters', 0, 10000000, null),
      public.json_real(p -> 'max_cpu_temp'), public.json_real(p -> 'max_gpu_temp'),
      public.json_real(p -> 'avg_cpu_load'), public.json_real(p -> 'avg_gpu_load'),
      public.json_real(p -> 'gpu_bound_pct'),
      case when p ->> 'bottleneck' in ('gpu', 'cpu', 'balanced', 'capped', 'unknown') then p ->> 'bottleneck' else 'unknown' end,
      public.json_real(p -> 'fps_cap'),
      public.json_real(p -> 'cpu_throttle_pct'), public.json_real(p -> 'gpu_throttle_pct'),
      public.json_real(p -> 'avg_ping_ms'),
      public.json_text(p -> 'gpu_driver', 40), public.json_text(p -> 'resolution', 20),
      public.json_real_array(p -> 'frametimes', 4000), public.json_real_array(p -> 'fps_timeline', 1800),
      case when jsonb_typeof(p -> 'background') = 'array' and pg_column_size(p -> 'background') < 8192 then p -> 'background' end)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'id', v_id);

  elsif p_kind = 'event' then
    v_kind := p ->> 'kind';
    if v_kind not in ('temp_critical', 'network_degraded', 'crash', 'download_complete', 'agent_started',
                      'agent_stopping', 'throttling', 'bandwidth_hog', 'dust', 'disk_space', 'game_mode', 'driver_update') then
      raise exception 'invalid event' using errcode = '22023';
    end if;
    if v_kind = 'agent_stopping' then
      update public.agents set online_state = 'stopped' where id = v_agent;
      return jsonb_build_object('ok', true);
    end if;
    v_sev := case when p ->> 'severity' in ('info', 'warning', 'critical') then p ->> 'severity' else 'info' end;
    select exists (select 1 from public.alerts where agent_id = v_agent and kind = v_kind and ts > now() - interval '10 minutes') into v_recent;
    if v_recent and v_kind not in ('crash', 'driver_update') then
      return jsonb_build_object('ok', true, 'deduplicated', true);
    end if;
    insert into public.alerts (agent_id, kind, severity, title, message, data)
    values (v_agent, v_kind, v_sev, coalesce(public.json_text(p -> 'title', 120), v_kind), public.json_text(p -> 'message', 600),
            case when jsonb_typeof(p -> 'data') = 'object' and pg_column_size(p -> 'data') < 4096 then p -> 'data' end);
    return jsonb_build_object('ok', true);

  elsif p_kind = 'inventory' then
    update public.agents set inventory = p, inventory_at = now() where id = v_agent;
    return jsonb_build_object('ok', true);

  elsif p_kind = 'driver_updates' then
    -- Liste des pilotes proposés par Windows Update pour ce PC (≤ 50, champs nettoyés).
    update public.agents set driver_updates_at = now(), driver_updates = (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', lower(u ->> 'id'),
               'title', public.json_text(u -> 'title', 200),
               'class', public.json_text(u -> 'class', 40),
               'manufacturer', public.json_text(u -> 'manufacturer', 80),
               'model', public.json_text(u -> 'model', 120),
               'date', public.json_text(u -> 'date', 20),
               'size', public.json_real(u -> 'size'))), '[]'::jsonb)
      from (select u from jsonb_array_elements(case when jsonb_typeof(p -> 'updates') = 'array' then p -> 'updates' else '[]'::jsonb end) u limit 50) s
      where u ->> 'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    where id = v_agent;
    return jsonb_build_object('ok', true);

  elsif p_kind = 'command_result' then
    update public.commands
       set status = case when public.json_bool(p -> 'ok', false) then 'done'
                         when p ->> 'status' = 'rejected' then 'rejected' else 'failed' end,
           done_at = now(),
           result = case when pg_column_size(p -> 'result') < 16384 then p -> 'result' end
     where id = public.json_int(p -> 'id', 0, 2147483647, 0)::bigint and agent_id = v_agent and status = 'sent';
    return jsonb_build_object('ok', true);

  elsif p_kind = 'benchmark' then
    v_ch := public.json_int(p -> 'challenge_id', 0, 2147483647, null)::bigint;
    if v_ch is not null and not exists (select 1 from public.challenge_entries where challenge_id = v_ch and agent_id = v_agent) then
      v_ch := null;
    end if;
    insert into public.benchmarks (agent_id, cpu_single, cpu_multi, mem_bw, disk_read, disk_write, net_down, details, challenge_id)
    values (v_agent, public.json_real(p -> 'cpu_single'), public.json_real(p -> 'cpu_multi'),
            public.json_real(p -> 'mem_bw'), public.json_real(p -> 'disk_read'), public.json_real(p -> 'disk_write'),
            public.json_real(p -> 'net_down'), case when pg_column_size(p -> 'details') < 8192 then p -> 'details' end, v_ch);
    return jsonb_build_object('ok', true);
  end if;

  raise exception 'invalid kind' using errcode = '22023';
end $$;

-- -----------------------------------------------------------------------------
--  Commandes : liste fermée, propriétaire ou admin
-- -----------------------------------------------------------------------------

create or replace function public.validate_command(p_agent uuid, p_kind text, p_args jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_ids jsonb; v_known jsonb;
begin
  if p_kind in ('run_benchmark', 'net_speedtest', 'game_mode_on', 'game_mode_off', 'boost_on', 'boost_off', 'rescan', 'driver_scan') then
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

create or replace function public.queue_my_command(p_agent uuid, p_kind text, p_args jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_args jsonb; v_id bigint;
begin
  if not public.can_control_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  if (select count(*) from public.commands where created_by = (select auth.uid()) and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'rate limited' using errcode = '54000';
  end if;
  v_args := public.validate_command(p_agent, p_kind, coalesce(p_args, '{}'::jsonb));
  insert into public.commands (agent_id, created_by, kind, args) values (p_agent, (select auth.uid()), p_kind, v_args) returning id into v_id;
  perform public.audit('command.queue', jsonb_build_object('agent_id', p_agent, 'kind', p_kind, 'args', v_args));
  return v_id;
end $$;

-- Version admin (groupée) : mêmes règles, sauf l'installation de pilotes (machine par machine).
create or replace function public.admin_queue_command(p_agents uuid[], p_kind text, p_args jsonb default '{}'::jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int := 0; v_agent uuid; v_args jsonb;
begin
  perform public.assert_admin();
  if p_kind = 'driver_install' then raise exception 'invalid command' using errcode = '22023'; end if;
  if p_agents is null or cardinality(p_agents) = 0 or cardinality(p_agents) > 200 then
    raise exception 'invalid agents' using errcode = '22023';
  end if;
  foreach v_agent in array p_agents loop
    if not exists (select 1 from public.agents where id = v_agent and not revoked) then continue; end if;
    v_args := public.validate_command(v_agent, p_kind, coalesce(p_args, '{}'::jsonb));
    insert into public.commands (agent_id, created_by, kind, args) values (v_agent, (select auth.uid()), p_kind, v_args);
    v_n := v_n + 1;
  end loop;
  perform public.audit('command.queue', jsonb_build_object('agents', to_jsonb(p_agents), 'kind', p_kind));
  return v_n;
end $$;

-- Le propriétaire peut régler la politique de SA machine.
create or replace function public.set_my_policy(p_agent uuid, p_policy jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_control_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.agents set policy = public.sanitize_policy(coalesce(p_policy, '{}'::jsonb)) where id = p_agent;
  perform public.audit('policy.set', jsonb_build_object('agents', jsonb_build_array(p_agent)));
end $$;

-- -----------------------------------------------------------------------------
--  Profil, machines personnelles
-- -----------------------------------------------------------------------------

create or replace function public.update_my_profile(p_display_name text, p_color text, p_avatar text, p_bio text, p_tz text, p_share_library boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_tz is not null and not exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    raise exception 'invalid timezone' using errcode = '22023';
  end if;
  update public.profiles set
    display_name  = nullif(left(regexp_replace(trim(coalesce(p_display_name, '')), '[\x00-\x1f\x7f]', '', 'g'), 32), ''),
    color         = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color else color end,
    avatar        = nullif(left(regexp_replace(trim(coalesce(p_avatar, '')), '[\x00-\x1f\x7f]', '', 'g'), 8), ''),
    bio           = nullif(left(regexp_replace(trim(coalesce(p_bio, '')), '[\x00-\x1f\x7f]', '', 'g'), 140), ''),
    tz            = coalesce(p_tz, tz),
    share_library = coalesce(p_share_library, share_library)
  where id = (select auth.uid());
end $$;

-- Chaque pote peut ajouter SON PC (3 au maximum) : le token n'est affiché qu'une fois.
create or replace function public.create_my_agent(p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_token text;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if (select count(*) from public.agents where owner_id = (select auth.uid())) >= 3 then
    raise exception 'limite de 3 machines atteinte' using errcode = '54000';
  end if;
  p_name := trim(coalesce(p_name, ''));
  if char_length(p_name) not between 1 and 64 then raise exception 'invalid name' using errcode = '22023'; end if;
  v_token := 'pcm_' || encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.agents (name, created_by, owner_id) values (p_name, (select auth.uid()), (select auth.uid())) returning id into v_id;
  insert into public.agent_tokens (agent_id, token_hash) values (v_id, extensions.digest(v_token, 'sha256'));
  perform public.audit('agent.create', jsonb_build_object('agent_id', v_id, 'name', p_name, 'self', true));
  return jsonb_build_object('agent_id', v_id, 'token', v_token);
end $$;

create or replace function public.rotate_my_agent_token(p_agent uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  if not public.can_control_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  v_token := 'pcm_' || encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.agent_tokens (agent_id, token_hash) values (p_agent, extensions.digest(v_token, 'sha256'))
  on conflict (agent_id) do update set token_hash = excluded.token_hash, rotated_at = now();
  perform public.audit('agent.rotate_token', jsonb_build_object('agent_id', p_agent));
  return jsonb_build_object('agent_id', p_agent, 'token', v_token);
end $$;

create or replace function public.admin_set_owner(p_agent uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  update public.agents set owner_id = p_user where id = p_agent;
  perform public.audit('agent.set_owner', jsonb_build_object('agent_id', p_agent, 'user_id', p_user));
end $$;

-- -----------------------------------------------------------------------------
--  Vue sociale (QG) : champs choisis un par un, jamais de processus ni d'IP
-- -----------------------------------------------------------------------------

create or replace function public.social_machine(a public.agents)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', a.id, 'name', a.name,
    'status', case
      when a.revoked or a.last_seen is null or a.last_seen < now() - interval '60 seconds' then 'offline'
      when jsonb_typeof(a.last_data -> 'game') = 'object' then 'game'
      when coalesce(public.json_real(a.last_data -> 'presence' -> 'idle_s'), 0) >= 600 then 'afk'
      else 'online' end,
    'last_seen', a.last_seen,
    'idle_s', a.last_data -> 'presence' -> 'idle_s',
    'game', case when jsonb_typeof(a.last_data -> 'game') = 'object' then jsonb_build_object(
      'key', a.last_data -> 'game' ->> 'key', 'name', a.last_data -> 'game' ->> 'name',
      'fps', a.last_data -> 'game' -> 'fps', 'low1_fps', a.last_data -> 'game' -> 'low1_fps',
      'duration_s', a.last_data -> 'game' -> 'duration_s', 'bottleneck', a.last_data -> 'game' ->> 'bottleneck',
      'stutters', a.last_data -> 'game' -> 'stutters') end,
    'live', jsonb_build_object(
      'cpu_load', a.last_data -> 'summary' -> 'cpu_load', 'cpu_temp', a.last_data -> 'summary' -> 'cpu_temp',
      'gpu_load', a.last_data -> 'summary' -> 'gpu_load', 'gpu_temp', a.last_data -> 'summary' -> 'gpu_temp',
      'ram_pct', a.last_data -> 'summary' -> 'ram_pct', 'vram_pct', a.last_data -> 'summary' -> 'vram_pct',
      'cpu_throttle', a.last_data -> 'summary' -> 'cpu_throttle', 'gpu_throttle', a.last_data -> 'summary' -> 'gpu_throttle',
      'ping_ms', a.last_data -> 'summary' -> 'ping_ms', 'jitter_ms', a.last_data -> 'summary' -> 'jitter_ms',
      'loss_pct', a.last_data -> 'summary' -> 'loss_pct',
      'net_verdict', a.last_data -> 'network' -> 'diagnosis' ->> 'verdict',
      'link', a.last_data -> 'network' -> 'link' ->> 'type', 'wifi_signal', a.last_data -> 'network' -> 'link' -> 'signal',
      'uptime_s', a.last_data -> 'host' -> 'uptime_s', 'boost', a.last_data -> 'game_mode' -> 'boost'),
    'specs', jsonb_build_object(
      'cpu', a.inventory -> 'hardware' ->> 'cpu', 'gpu', a.inventory -> 'hardware' -> 'gpus' -> 0 ->> 'name',
      'ram_bytes', a.inventory -> 'hardware' -> 'ram_bytes', 'ram_mts', a.inventory -> 'hardware' ->> 'ram_mts',
      'ram_sticks', a.inventory -> 'hardware' -> 'ram_sticks', 'board', a.inventory -> 'hardware' ->> 'board',
      'resolution', a.inventory -> 'hardware' -> 'gpus' -> 0 ->> 'resolution', 'refresh', a.inventory -> 'hardware' -> 'gpus' -> 0 ->> 'refresh',
      'os', a.inventory -> 'hardware' ->> 'os',
      'gpu_driver', (select d ->> 'friendly' from jsonb_array_elements(coalesce(a.inventory -> 'drivers', '[]'::jsonb)) d where d ->> 'kind' = 'gpu' limit 1),
      'gpu_driver_date', (select d ->> 'date' from jsonb_array_elements(coalesce(a.inventory -> 'drivers', '[]'::jsonb)) d where d ->> 'kind' = 'gpu' limit 1)))
$$;

create or replace function public.social_board()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(u order by (u ->> 'rank')::int, u ->> 'name'), '[]'::jsonb) into v from (
    select jsonb_build_object(
      'id', p.id, 'name', coalesce(p.display_name, split_part(p.email, '@', 1)), 'color', p.color, 'avatar', p.avatar, 'bio', p.bio,
      'me', p.id = (select auth.uid()),
      'machines', coalesce(m.list, '[]'::jsonb),
      'status', coalesce(m.best, 'offline'),
      'rank', case coalesce(m.best, 'offline') when 'game' then 0 when 'online' then 1 when 'afk' then 2 else 3 end,
      'badges', (select count(*) from public.badges b where b.user_id = p.id)) as u
    from public.profiles p
    left join lateral (
      select jsonb_agg(public.social_machine(a) order by a.name) as list,
             (array_agg(public.social_machine(a) ->> 'status' order by case public.social_machine(a) ->> 'status'
                when 'game' then 0 when 'online' then 1 when 'afk' then 2 else 3 end))[1] as best
      from public.agents a where a.owner_id = p.id and not a.revoked) m on true
    where not p.disabled) s;
  return v;
end $$;

-- Jeux en commun : « vous êtes 4 à l'avoir, 3 sont en ligne ».
create or replace function public.social_common_games()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  with owned as (
    select distinct p.id as user_id, coalesce(p.display_name, split_part(p.email, '@', 1)) as uname, p.color,
           g ->> 'key' as key, g ->> 'name' as gname,
           bool_or(a.last_seen > now() - interval '60 seconds') over (partition by p.id) as online
    from public.agents a
    join public.profiles p on p.id = a.owner_id and p.share_library and not p.disabled
    cross join lateral jsonb_array_elements(case when jsonb_typeof(a.inventory -> 'games') = 'array' then a.inventory -> 'games' else '[]'::jsonb end) g
    where not a.revoked
  ), per_game as (
    select key, max(gname) as name,
           jsonb_agg(distinct jsonb_build_object('id', user_id, 'name', uname, 'color', color, 'online', online)) as owners,
           count(distinct user_id) as n, count(distinct user_id) filter (where online) as n_online
    from owned group by key having count(distinct user_id) >= 2
  )
  select coalesce(jsonb_agg(jsonb_build_object('key', key, 'name', name, 'owners', owners, 'count', n, 'online', n_online)
                            order by n_online desc, n desc, name), '[]'::jsonb)
    into v from (select * from per_game order by n_online desc, n desc limit 40) x;
  return v;
end $$;

-- Récap d'une période (hebdo, annuel) : base du message du dimanche et du « Wrapped ».
create or replace function public.group_recap(p_from timestamptz, p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not (public.is_active_user() or (select auth.uid()) is null) then raise exception 'forbidden' using errcode = '42501'; end if;
  with s as (
    select g.*, a.owner_id as user_id, coalesce(p.display_name, split_part(p.email, '@', 1)) as uname, p.color
    from public.game_sessions g join public.agents a on a.id = g.agent_id join public.profiles p on p.id = a.owner_id
    where g.started_at >= p_from and g.started_at < p_to and not p.disabled
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'total_hours', round(coalesce(sum(duration_s), 0) / 3600.0, 1),
    'sessions', count(*),
    'players', count(distinct user_id),
    'top_players', (select coalesce(jsonb_agg(x order by (x ->> 'hours')::numeric desc), '[]'::jsonb) from (
        select jsonb_build_object('id', user_id, 'name', uname, 'color', color, 'hours', round(sum(duration_s) / 3600.0, 1),
                                  'favorite', (select game_name from s s2 where s2.user_id = s.user_id group by game_name order by sum(duration_s) desc limit 1)) x
        from s group by user_id, uname, color order by sum(duration_s) desc limit 10) t),
    'top_games', (select coalesce(jsonb_agg(x order by (x ->> 'players')::int desc, (x ->> 'hours')::numeric desc), '[]'::jsonb) from (
        select jsonb_build_object('key', game_key, 'name', max(game_name), 'players', count(distinct user_id), 'hours', round(sum(duration_s) / 3600.0, 1)) x
        from s group by game_key order by count(distinct user_id) desc, sum(duration_s) desc limit 5) t),
    'best_fps', (select jsonb_build_object('name', uname, 'color', color, 'game', game_name, 'key', game_key, 'fps', avg_fps)
                   from s where duration_s >= 900 and avg_fps is not null order by avg_fps desc limit 1),
    'worst_ping', (select jsonb_build_object('name', uname, 'color', color, 'game', game_name, 'ping', avg_ping_ms)
                   from s where duration_s >= 600 and avg_ping_ms is not null order by avg_ping_ms desc limit 1),
    'longest', (select jsonb_build_object('name', uname, 'color', color, 'game', game_name, 'key', game_key, 'duration_s', duration_s, 'id', id)
                   from s order by duration_s desc limit 1),
    'most_games_day', (select jsonb_build_object('name', uname, 'color', color, 'day', d, 'count', n) from (
        select uname, color, (started_at at time zone 'Europe/Paris')::date as d, count(distinct game_key) as n
        from s group by 1, 2, 3 order by 4 desc limit 1) t),
    'hottest', (select jsonb_build_object('name', coalesce(p.display_name, split_part(p.email, '@', 1)), 'color', p.color, 'machine', a.name,
                                          'temp', greatest(d.max_cpu_temp, d.max_gpu_temp))
                  from public.daily_stats d join public.agents a on a.id = d.agent_id join public.profiles p on p.id = a.owner_id
                  where d.day >= p_from::date and d.day < p_to::date order by greatest(d.max_cpu_temp, d.max_gpu_temp) desc nulls last limit 1),
    'monthly_hours', (select coalesce(jsonb_agg(jsonb_build_object('month', m, 'hours', h) order by m), '[]'::jsonb) from (
        select to_char(started_at, 'YYYY-MM') as m, round(sum(duration_s) / 3600.0, 1) as h from s group by 1) t),
    'badges', (select count(*) from public.badges b where b.unlocked_at >= p_from and b.unlocked_at < p_to)
  ) into v from s;
  return v;
end $$;

-- Classements, titres et records.
create or replace function public.social_leaderboards(p_days int default 7)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_from timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 3650)); v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  with owners as (
    select a.id as agent_id, a.name as machine, p.id as user_id, coalesce(p.display_name, split_part(p.email, '@', 1)) as uname, p.color, p.avatar
    from public.agents a join public.profiles p on p.id = a.owner_id where not a.revoked and not p.disabled
  ), lb as (
    select distinct on (b.agent_id) b.agent_id, b.cpu_single, b.cpu_multi, b.mem_bw, b.disk_read
    from public.benchmarks b where b.cpu_multi is not null order by b.agent_id, b.ts desc
  ), ses as (
    select g.*, o.user_id, o.uname, o.color, o.machine from public.game_sessions g join owners o using (agent_id) where g.started_at >= v_from
  ), day as (
    select d.*, o.user_id, o.uname, o.color, o.machine from public.daily_stats d join owners o using (agent_id) where d.day >= v_from::date
  )
  select jsonb_build_object(
    'benchmarks', (select coalesce(jsonb_agg(jsonb_build_object('user_id', o.user_id, 'name', o.uname, 'color', o.color, 'machine', o.machine,
                    'cpu_multi', lb.cpu_multi, 'cpu_single', lb.cpu_single, 'mem_bw', lb.mem_bw, 'disk_read', lb.disk_read) order by lb.cpu_multi desc), '[]'::jsonb)
                   from lb join owners o using (agent_id)),
    'playtime', (select coalesce(jsonb_agg(x order by (x ->> 'value')::numeric desc), '[]'::jsonb) from (
                   select jsonb_build_object('user_id', user_id, 'name', uname, 'color', color, 'value', sum(duration_s)) x from ses group by user_id, uname, color) t),
    'hottest', (select coalesce(jsonb_agg(x order by (x ->> 'value')::numeric desc), '[]'::jsonb) from (
                   select jsonb_build_object('user_id', user_id, 'name', uname, 'color', color, 'machine', machine,
                                             'value', max(greatest(max_cpu_temp, max_gpu_temp))) x
                   from day group by user_id, uname, color, machine having max(greatest(max_cpu_temp, max_gpu_temp)) is not null) t),
    'uptime', (select coalesce(jsonb_agg(x order by (x ->> 'value')::numeric desc), '[]'::jsonb) from (
                   select jsonb_build_object('user_id', user_id, 'name', uname, 'color', color, 'machine', machine, 'value', max(max_uptime_s)) x
                   from day group by user_id, uname, color, machine having max(max_uptime_s) is not null) t),
    'games_fps', (select coalesce(jsonb_agg(x order by (x ->> 'players')::int desc), '[]'::jsonb) from (
                   select jsonb_build_object('key', game_key, 'name', max(game_name), 'players', count(distinct user_id),
                     'entries', (select jsonb_agg(e order by (e ->> 'fps')::numeric desc) from (
                        select distinct on (s2.user_id, coalesce(s2.label, '')) jsonb_build_object('user_id', s2.user_id, 'name', s2.uname, 'color', s2.color,
                               'machine', s2.machine, 'fps', s2.avg_fps, 'low1', s2.low1_fps, 'label', s2.label, 'gpu', o2.gpu) e
                        from ses s2 left join lateral (select a.inventory -> 'hardware' -> 'gpus' -> 0 ->> 'name' as gpu from public.agents a where a.id = s2.agent_id) o2 on true
                        where s2.game_key = ses.game_key and s2.duration_s >= 600 and s2.avg_fps is not null
                        order by s2.user_id, coalesce(s2.label, ''), s2.avg_fps desc) z)) x
                   from ses group by game_key having count(distinct user_id) >= 1 order by count(distinct user_id) desc, sum(duration_s) desc limit 8) t),
    'records', jsonb_build_object(
       'longest', (select jsonb_build_object('name', uname, 'color', color, 'game', game_name, 'key', game_key, 'value', duration_s, 'id', id)
                     from ses order by duration_s desc limit 1),
       'most_games_day', (select jsonb_build_object('name', uname, 'color', color, 'day', d, 'value', n) from (
                     select uname, color, (started_at at time zone 'Europe/Paris')::date d, count(distinct game_key) n from ses group by 1, 2, 3 order by 4 desc limit 1) t),
       'best_fps', (select jsonb_build_object('name', uname, 'color', color, 'game', game_name, 'key', game_key, 'value', avg_fps, 'id', id)
                     from ses where duration_s >= 900 and avg_fps is not null order by avg_fps desc limit 1),
       'worst_ping', (select jsonb_build_object('name', uname, 'color', color, 'game', game_name, 'value', avg_ping_ms, 'id', id)
                     from ses where duration_s >= 600 and avg_ping_ms is not null order by avg_ping_ms desc limit 1)),
    'titles', (select coalesce(jsonb_agg(jsonb_build_object('week', t.week, 'title', t.title, 'user_id', t.user_id, 'value', t.value, 'label', t.label,
                     'name', coalesce(p.display_name, split_part(p.email, '@', 1)), 'color', p.color) order by t.title), '[]'::jsonb)
               from public.titles t left join public.profiles p on p.id = t.user_id
               where t.week = (select max(week) from public.titles))
  ) into v;
  return v;
end $$;

create or replace function public.social_profile(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_build_object(
    'id', p.id, 'name', coalesce(p.display_name, split_part(p.email, '@', 1)), 'color', p.color, 'avatar', p.avatar, 'bio', p.bio,
    'since', p.created_at, 'me', p.id = (select auth.uid()),
    'machines', (select coalesce(jsonb_agg(public.social_machine(a) order by a.name), '[]'::jsonb) from public.agents a where a.owner_id = p.id and not a.revoked),
    'badges', (select coalesce(jsonb_agg(jsonb_build_object('badge', badge, 'at', unlocked_at, 'data', data) order by unlocked_at desc), '[]'::jsonb)
               from public.badges where user_id = p.id),
    'titles', (select coalesce(jsonb_agg(jsonb_build_object('title', title, 'week', week, 'value', value, 'label', label) order by week desc), '[]'::jsonb)
               from (select * from public.titles where user_id = p.id order by week desc limit 20) t),
    'stats', (select jsonb_build_object('hours', round(coalesce(sum(g.duration_s), 0) / 3600.0, 1), 'sessions', count(*),
                                        'games', count(distinct g.game_key), 'best_fps', max(g.avg_fps))
              from public.game_sessions g join public.agents a on a.id = g.agent_id where a.owner_id = p.id),
    'top_games', (select coalesce(jsonb_agg(x order by (x ->> 'hours')::numeric desc), '[]'::jsonb) from (
        select jsonb_build_object('key', g.game_key, 'name', max(g.game_name), 'hours', round(sum(g.duration_s) / 3600.0, 1), 'sessions', count(*),
                                  'best_fps', max(g.avg_fps)) x
        from public.game_sessions g join public.agents a on a.id = g.agent_id where a.owner_id = p.id
        group by g.game_key order by sum(g.duration_s) desc limit 8) t),
    'recent', (select coalesce(jsonb_agg(x order by x ->> 'started_at' desc), '[]'::jsonb) from (
        select jsonb_build_object('game_key', g.game_key, 'game_name', g.game_name, 'started_at', g.started_at, 'duration_s', g.duration_s,
                                  'avg_fps', g.avg_fps, 'low1_fps', g.low1_fps) x
        from public.game_sessions g join public.agents a on a.id = g.agent_id where a.owner_id = p.id
        order by g.started_at desc limit 10) t)
  ) into v
  from public.profiles p where p.id = p_user and not p.disabled;
  return v;
end $$;

-- Comparaison de deux configurations (« même GPU, pourquoi 30 FPS de moins ? »).
create or replace function public.social_compare(p_a uuid, p_b uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_build_object(
    'machines', (select jsonb_agg(jsonb_build_object(
        'id', a.id, 'owner', coalesce(p.display_name, split_part(p.email, '@', 1)), 'color', p.color, 'avatar', p.avatar,
        'social', public.social_machine(a),
        'policy_power', a.policy -> 'game_mode' -> 'power_plan',
        'bench', (select jsonb_build_object('cpu_multi', b.cpu_multi, 'cpu_single', b.cpu_single, 'mem_bw', b.mem_bw, 'disk_read', b.disk_read)
                  from public.benchmarks b where b.agent_id = a.id and b.cpu_multi is not null order by b.ts desc limit 1),
        'throttle', (select jsonb_build_object('cpu', avg(g.cpu_throttle_pct), 'gpu', avg(g.gpu_throttle_pct), 'max_gpu_temp', max(g.max_gpu_temp))
                     from public.game_sessions g where g.agent_id = a.id and g.started_at > now() - interval '30 days'),
        'background', (select coalesce(jsonb_agg(distinct e ->> 'name'), '[]'::jsonb)
                       from public.game_sessions g, jsonb_array_elements(coalesce(g.background, '[]'::jsonb)) e
                       where g.agent_id = a.id and g.started_at > now() - interval '14 days' and (e ->> 'cpu')::numeric >= 3))
        order by a.id = p_b)
      from public.agents a left join public.profiles p on p.id = a.owner_id where a.id in (p_a, p_b) and not a.revoked),
    'games', (select coalesce(jsonb_agg(x order by x ->> 'name'), '[]'::jsonb) from (
        select jsonb_build_object('key', g.game_key, 'name', max(g.game_name),
          'a', jsonb_build_object('fps', round((sum(g.avg_fps * g.duration_s) filter (where g.agent_id = p_a) / nullif(sum(g.duration_s) filter (where g.agent_id = p_a), 0))::numeric, 1),
                                  'low1', round((sum(g.low1_fps * g.duration_s) filter (where g.agent_id = p_a) / nullif(sum(g.duration_s) filter (where g.agent_id = p_a), 0))::numeric, 1),
                                  'labels', (select jsonb_agg(distinct g2.label) from public.game_sessions g2 where g2.agent_id = p_a and g2.game_key = g.game_key and g2.label is not null),
                                  'bottleneck', mode() within group (order by g.bottleneck) filter (where g.agent_id = p_a)),
          'b', jsonb_build_object('fps', round((sum(g.avg_fps * g.duration_s) filter (where g.agent_id = p_b) / nullif(sum(g.duration_s) filter (where g.agent_id = p_b), 0))::numeric, 1),
                                  'low1', round((sum(g.low1_fps * g.duration_s) filter (where g.agent_id = p_b) / nullif(sum(g.duration_s) filter (where g.agent_id = p_b), 0))::numeric, 1),
                                  'labels', (select jsonb_agg(distinct g2.label) from public.game_sessions g2 where g2.agent_id = p_b and g2.game_key = g.game_key and g2.label is not null),
                                  'bottleneck', mode() within group (order by g.bottleneck) filter (where g.agent_id = p_b))) x
        from public.game_sessions g
        where g.agent_id in (p_a, p_b) and g.started_at > now() - interval '90 days' and g.duration_s >= 300 and g.avg_fps is not null
        group by g.game_key having count(distinct g.agent_id) = 2) t)
  ) into v;
  return v;
end $$;

-- -----------------------------------------------------------------------------
--  Chat du groupe, « Qui est chaud ? », défis
-- -----------------------------------------------------------------------------

create or replace function public.post_message(p_body text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_body text;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  v_body := left(regexp_replace(trim(coalesce(p_body, '')), '[\x00-\x08\x0b-\x1f\x7f]', '', 'g'), 1000);
  if v_body = '' then raise exception 'empty' using errcode = '22023'; end if;
  if exists (select 1 from public.messages where user_id = (select auth.uid()) and kind = 'user' and ts > now() - interval '1500 milliseconds') then
    raise exception 'rate limited' using errcode = '54000';
  end if;
  insert into public.messages (user_id, kind, body) values ((select auth.uid()), 'user', v_body) returning id into v_id;
  return v_id;
end $$;

create or replace function public.delete_message(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from public.messages where id = p_id and (user_id = (select auth.uid()) or public.is_admin());
end $$;

create or replace function public.create_lfg(p_game_key text, p_game_name text, p_message text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_name text; v_game text;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.lfg_calls where created_by = (select auth.uid()) and created_at > now() - interval '5 minutes') then
    raise exception 'un appel toutes les 5 minutes maximum' using errcode = '54000';
  end if;
  v_game := nullif(left(regexp_replace(trim(coalesce(p_game_name, '')), '[\x00-\x1f\x7f]', '', 'g'), 120), '');
  insert into public.lfg_calls (created_by, game_key, game_name, message)
  values ((select auth.uid()),
          case when p_game_key ~ '^[a-z]{2,12}:[A-Za-z0-9._-]{1,100}$' then p_game_key end, v_game,
          nullif(left(regexp_replace(trim(coalesce(p_message, '')), '[\x00-\x1f\x7f]', '', 'g'), 140), ''))
  returning id into v_id;
  insert into public.lfg_responses (call_id, user_id, answer) values (v_id, (select auth.uid()), 'ready');
  select coalesce(display_name, split_part(email, '@', 1)) into v_name from public.profiles where id = (select auth.uid());
  insert into public.messages (user_id, kind, body, data)
  values ((select auth.uid()), 'lfg', v_name || ' est chaud pour ' || coalesce(v_game, 'une game') || ' !', jsonb_build_object('call_id', v_id));
  insert into public.alerts (agent_id, kind, severity, title, message)
  values (null, 'lfg', 'info', '🎮 ' || v_name || ' est chaud pour ' || coalesce(v_game, 'une game') || ' !',
          coalesce(nullif(left(trim(coalesce(p_message, '')), 140), ''), 'Réponds sur le QG : prêt, dans 10 min ou pas ce soir.'));
  return v_id;
end $$;

create or replace function public.respond_lfg(p_call bigint, p_answer text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_answer not in ('ready', 'soon', 'no') then raise exception 'invalid answer' using errcode = '22023'; end if;
  if not exists (select 1 from public.lfg_calls where id = p_call and expires_at > now()) then
    raise exception 'appel expiré' using errcode = '22023';
  end if;
  insert into public.lfg_responses (call_id, user_id, answer) values (p_call, (select auth.uid()), p_answer)
  on conflict (call_id, user_id) do update set answer = excluded.answer, updated_at = now();
end $$;

create or replace function public.create_challenge(p_title text, p_starts_at timestamptz)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_name text;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_starts_at < now() + interval '2 minutes' or p_starts_at > now() + interval '7 days' then
    raise exception 'le défi doit commencer entre 2 minutes et 7 jours' using errcode = '22023';
  end if;
  if (select count(*) from public.challenges where created_by = (select auth.uid()) and created_at > now() - interval '1 day') >= 5 then
    raise exception 'rate limited' using errcode = '54000';
  end if;
  insert into public.challenges (created_by, title, starts_at)
  values ((select auth.uid()), left(regexp_replace(trim(coalesce(p_title, 'Défi benchmark')), '[\x00-\x1f\x7f]', '', 'g'), 60), p_starts_at)
  returning id into v_id;
  select coalesce(display_name, split_part(email, '@', 1)) into v_name from public.profiles where id = (select auth.uid());
  insert into public.messages (user_id, kind, body, data)
  values ((select auth.uid()), 'challenge', v_name || ' lance un défi benchmark : ' || p_title, jsonb_build_object('challenge_id', v_id, 'starts_at', p_starts_at));
  return v_id;
end $$;

-- Chacun inscrit SA machine : c'est lui qui accepte qu'elle lance le test à l'heure dite.
create or replace function public.join_challenge(p_challenge bigint, p_agent uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_start timestamptz; v_cmd bigint;
begin
  if not public.owns_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  select starts_at into v_start from public.challenges where id = p_challenge;
  if v_start is null or v_start < now() then raise exception 'défi terminé ou introuvable' using errcode = '22023'; end if;
  if exists (select 1 from public.challenge_entries where challenge_id = p_challenge and agent_id = p_agent) then return; end if;
  insert into public.commands (agent_id, created_by, kind, args, not_before)
  values (p_agent, (select auth.uid()), 'run_benchmark', jsonb_build_object('challenge_id', p_challenge), v_start)
  returning id into v_cmd;
  insert into public.challenge_entries (challenge_id, agent_id, joined_by, command_id) values (p_challenge, p_agent, (select auth.uid()), v_cmd);
end $$;

create or replace function public.challenge_results(p_challenge bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_build_object(
    'challenge', (select jsonb_build_object('id', c.id, 'title', c.title, 'starts_at', c.starts_at,
                    'by', coalesce(p.display_name, split_part(p.email, '@', 1))) from public.challenges c join public.profiles p on p.id = c.created_by where c.id = p_challenge),
    'entries', (select coalesce(jsonb_agg(jsonb_build_object(
        'agent_id', e.agent_id, 'machine', a.name, 'name', coalesce(p.display_name, split_part(p.email, '@', 1)), 'color', p.color,
        'gpu', a.inventory -> 'hardware' -> 'gpus' -> 0 ->> 'name', 'cpu', a.inventory -> 'hardware' ->> 'cpu',
        'status', c.status, 'error', c.result ->> 'error',
        'result', (select jsonb_build_object('cpu_multi', b.cpu_multi, 'cpu_single', b.cpu_single, 'mem_bw', b.mem_bw, 'disk_read', b.disk_read)
                   from public.benchmarks b where b.challenge_id = p_challenge and b.agent_id = e.agent_id order by b.ts desc limit 1))), '[]'::jsonb)
      from public.challenge_entries e join public.agents a on a.id = e.agent_id left join public.profiles p on p.id = a.owner_id
      left join public.commands c on c.id = e.command_id where e.challenge_id = p_challenge)
  ) into v;
  return v;
end $$;

-- -----------------------------------------------------------------------------
--  Badges (calculés toutes les 15 min) et récap du dimanche
-- -----------------------------------------------------------------------------

create or replace function public.award_badges()
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  with o as (
    select a.id as agent_id, p.id as user_id, p.tz from public.agents a join public.profiles p on p.id = a.owner_id
  ), s as (
    select g.*, o.user_id, o.tz from public.game_sessions g join o using (agent_id)
  ), cand as (
    select user_id, 'noctambule' as badge, jsonb_build_object('game', max(game_name)) as data from s
      where extract(hour from started_at at time zone tz) between 3 and 4 or extract(hour from ended_at at time zone tz) between 3 and 4
         or (ended_at - started_at > interval '1 hour' and (started_at at time zone tz)::date < (ended_at at time zone tz)::date
             and extract(hour from ended_at at time zone tz) >= 3) group by user_id
    union all select user_id, 'leve_tot', jsonb_build_object('game', max(game_name)) from s
      where extract(hour from started_at at time zone tz) between 5 and 6 group by user_id
    union all select user_id, 'pompier', jsonb_build_object('temp', max(max_gpu_temp)) from s where max_gpu_temp > 85 group by user_id
    union all select o.user_id, 'pompier', jsonb_build_object('temp', max(d.max_gpu_temp)) from public.daily_stats d join o using (agent_id)
      where d.max_gpu_temp > 85 group by o.user_id
    union all select user_id, 'fidele', jsonb_build_object('game', max(game_name), 'hours', round(sum(duration_s) / 3600.0))
      from s group by user_id, game_key having sum(duration_s) >= 360000
    union all select o.user_id, 'collectionneur', jsonb_build_object('count', count(*))
      from o join public.agents a on a.id = o.agent_id
      cross join lateral jsonb_array_elements(case when jsonb_typeof(a.inventory -> 'games') = 'array' then a.inventory -> 'games' else '[]'::jsonb end) g
      where g ->> 'launcher' = 'steam' and (g ->> 'last_played') is null group by o.user_id having count(*) >= 3
    union all select user_id, 'pingu', jsonb_build_object('ping', max(avg_ping_ms)) from s where avg_ping_ms > 150 group by user_id
    union all select user_id, 'marathon', jsonb_build_object('game', max(game_name), 'hours', round(max(duration_s) / 3600.0, 1)) from s
      where duration_s >= 6 * 3600 group by user_id
    union all select user_id, 'centurion', jsonb_build_object('sessions', count(*)) from s group by user_id having count(*) >= 100
    union all select user_id, 'polyvalent', jsonb_build_object('games', max(n)) from (
        select user_id, date_trunc('week', started_at) w, count(distinct game_key) n from s group by 1, 2) t where n >= 10 group by user_id
    union all select user_id, 'fluide', jsonb_build_object('game', max(game_name)) from s
      where duration_s >= 1800 and avg_fps > 30 and low1_fps >= 0.85 * avg_fps group by user_id
    union all select user_id, 'glacon', jsonb_build_object('temp', min(max_gpu_temp)) from s
      where duration_s >= 3600 and max_gpu_temp between 1 and 59 group by user_id
    union all select user_id, 'overclockeur', jsonb_build_object('label', max(label)) from s
      where label ~* '(^|[^a-z])(oc|overclock|undervolt|uv)([^a-z]|$)' group by user_id
    union all select o.user_id, 'increvable', jsonb_build_object('days', round(max(d.max_uptime_s) / 86400.0)) from public.daily_stats d join o using (agent_id)
      where d.max_uptime_s >= 7 * 86400 group by o.user_id
    union all select o.user_id, 'chrono', jsonb_build_object('challenges', count(*)) from public.challenge_entries e join o using (agent_id) group by o.user_id
    union all select o.user_id, 'boost', '{}'::jsonb from public.commands c join o using (agent_id) where c.kind = 'boost_on' and c.status = 'done' group by o.user_id
  ), ins as (
    insert into public.badges (user_id, badge, data)
    select distinct on (user_id, badge) user_id, badge, data from cand where user_id is not null
    on conflict (user_id, badge) do nothing
    returning user_id, badge
  ), msg as (
    insert into public.messages (user_id, kind, body, data)
    select i.user_id, 'badge', coalesce(p.display_name, split_part(p.email, '@', 1)) || ' a débloqué un badge !', jsonb_build_object('badge', i.badge)
    from ins i join public.profiles p on p.id = i.user_id
    returning 1
  )
  select count(*) into v_n from msg;
  return v_n;
end $$;

create or replace function public.weekly_recap()
returns void language plpgsql security definer set search_path = '' as $$
declare v_to timestamptz := date_trunc('day', now()) + interval '1 day'; v_from timestamptz; v jsonb; v_week date; v_lines text;
begin
  v_from := v_to - interval '7 days';
  v_week := v_from::date;
  v := public.group_recap(v_from, v_to);

  -- Titres honorifiques (ou moqueurs) de la semaine.
  delete from public.titles where week = v_week;
  insert into public.titles (week, title, user_id, agent_id, value, label)
  select v_week, 'volcan', a.owner_id, a.id, greatest(max(d.max_cpu_temp), max(d.max_gpu_temp)), a.name
    from public.daily_stats d join public.agents a on a.id = d.agent_id
    where d.day >= v_from::date and d.day < v_to::date and a.owner_id is not null
    group by a.owner_id, a.id, a.name order by 5 desc nulls last limit 1;
  insert into public.titles (week, title, user_id, agent_id, value, label)
  select v_week, 'increvable', a.owner_id, a.id, max(d.max_uptime_s), a.name
    from public.daily_stats d join public.agents a on a.id = d.agent_id
    where d.day >= v_from::date and d.day < v_to::date and a.owner_id is not null
    group by a.owner_id, a.id, a.name having max(d.max_uptime_s) is not null order by 5 desc limit 1;
  insert into public.titles (week, title, user_id, value)
  select v_week, 'no_life', a.owner_id, sum(g.duration_s) from public.game_sessions g join public.agents a on a.id = g.agent_id
    where g.started_at >= v_from and g.started_at < v_to and a.owner_id is not null group by a.owner_id order by 4 desc limit 1;
  insert into public.titles (week, title, user_id, value)
  select v_week, 'touriste', a.owner_id, sum(g.duration_s) from public.game_sessions g join public.agents a on a.id = g.agent_id
    where g.started_at >= v_from and g.started_at < v_to and a.owner_id is not null group by a.owner_id
    having (select count(distinct a2.owner_id) from public.game_sessions g2 join public.agents a2 on a2.id = g2.agent_id
            where g2.started_at >= v_from and g2.started_at < v_to) >= 2
    order by 4 asc limit 1;
  insert into public.titles (week, title, user_id, value, label)
  select v_week, 'escargot', a.owner_id, g.avg_ping_ms, g.game_name from public.game_sessions g join public.agents a on a.id = g.agent_id
    where g.started_at >= v_from and g.started_at < v_to and a.owner_id is not null and g.avg_ping_ms is not null and g.duration_s >= 600
    order by g.avg_ping_ms desc limit 1;
  insert into public.titles (week, title, user_id, value, label)
  select v_week, 'fusee', a.owner_id, g.avg_fps, g.game_name from public.game_sessions g join public.agents a on a.id = g.agent_id
    where g.started_at >= v_from and g.started_at < v_to and a.owner_id is not null and g.avg_fps is not null and g.duration_s >= 900
    order by g.avg_fps desc limit 1;
  insert into public.titles (week, title, user_id, value)
  select v_week, 'zappeur', a.owner_id, count(distinct g.game_key) from public.game_sessions g join public.agents a on a.id = g.agent_id
    where g.started_at >= v_from and g.started_at < v_to and a.owner_id is not null group by a.owner_id order by 4 desc limit 1;

  if coalesce((v ->> 'sessions')::int, 0) = 0 then
    insert into public.messages (kind, body, data) values ('recap', 'Récap de la semaine : personne n''a joué… tout va bien ? 😴', v);
    return;
  end if;

  insert into public.messages (kind, body, data)
  values ('recap', 'Récap de la semaine : ' || (v ->> 'total_hours') || ' h de jeu à ' || (v ->> 'players') || ' joueur(s).', v);

  v_lines := '🏆 Plus gros joueur : ' || coalesce(v -> 'top_players' -> 0 ->> 'name', '—') || ' (' || coalesce(v -> 'top_players' -> 0 ->> 'hours', '0') || ' h)'
    || E'\n🎮 Jeu du groupe : ' || coalesce(v -> 'top_games' -> 0 ->> 'name', '—')
    || E'\n🚀 Meilleurs FPS : ' || coalesce((v -> 'best_fps' ->> 'name') || ' — ' || round((v -> 'best_fps' ->> 'fps')::numeric) || ' FPS sur ' || (v -> 'best_fps' ->> 'game'), '—')
    || E'\n🐌 Pire ping : ' || coalesce((v -> 'worst_ping' ->> 'name') || ' — ' || round((v -> 'worst_ping' ->> 'ping')::numeric) || ' ms', '—')
    || E'\n⏱️ Plus longue session : ' || coalesce((v -> 'longest' ->> 'name') || ' — ' || round((v -> 'longest' ->> 'duration_s')::numeric / 3600, 1) || ' h de ' || (v -> 'longest' ->> 'game'), '—');
  insert into public.alerts (agent_id, kind, severity, title, message) values (null, 'recap', 'info', '📊 Récap de la semaine', v_lines);
end $$;

create or replace function public.admin_run_recap()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  perform public.award_badges();
  perform public.weekly_recap();
end $$;

-- Discord : accepter aussi les nouveaux types d'alertes.
create or replace function public.admin_set_setting(p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  if p_key = 'discord_webhook' then
    if p_value is null or p_value = 'null'::jsonb or (p_value #>> '{}') = '' then
      delete from public.settings where key = p_key;
    elsif (p_value #>> '{}') ~ '^https://(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)/api/webhooks/[0-9]{5,25}/[A-Za-z0-9_-]{20,100}$' then
      insert into public.settings values (p_key, to_jsonb(p_value #>> '{}')) on conflict (key) do update set value = excluded.value;
    else
      raise exception 'invalid webhook url' using errcode = '22023';
    end if;
    perform public.audit('settings.discord_webhook', jsonb_build_object('set', p_value is not null and (p_value #>> '{}') <> ''));
  elsif p_key = 'discord_kinds' then
    insert into public.settings values (p_key,
      (select coalesce(jsonb_agg(distinct e), '[]'::jsonb) from jsonb_array_elements(p_value) e
        where e #>> '{}' in ('temp_critical', 'network_degraded', 'crash', 'download_complete', 'offline', 'back_online', 'throttling',
                             'bandwidth_hog', 'disk_space', 'game_mode', 'lfg', 'recap', 'driver_update')))
    on conflict (key) do update set value = excluded.value;
    perform public.audit('settings.discord_kinds', jsonb_build_object('kinds', p_value));
  else
    raise exception 'invalid key' using errcode = '22023';
  end if;
end $$;

-- Rattache les machines existantes à leur créateur, s'il n'y a pas encore de propriétaire.
update public.agents set owner_id = created_by where owner_id is null and created_by is not null;

-- -----------------------------------------------------------------------------
--  Tâches planifiées
-- -----------------------------------------------------------------------------

do $$
begin
  begin
    perform cron.unschedule(jobid) from cron.job where jobname in ('pcm-badges', 'pcm-weekly');
    perform cron.schedule('pcm-badges', '*/15 * * * *', 'select public.award_badges()');
    perform cron.schedule('pcm-weekly', '0 19 * * 0', 'select public.weekly_recap()');  -- dimanche 19 h UTC (20 h/21 h à Paris)
  exception when others then raise notice 'pg_cron indisponible : badges et récap hebdo à lancer depuis l''administration';
  end;
end $$;

-- -----------------------------------------------------------------------------
--  Droits d'exécution
-- -----------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.ingest_metrics(text, jsonb), public.agent_sync(text, timestamptz),
                          public.agent_report(text, text, jsonb) to anon;

grant execute on function
  public.is_mfa(), public.is_active_user(), public.is_admin(), public.can_see_agent(uuid), public.owns_agent(uuid),
  public.can_control_agent(uuid),
  public.get_history(uuid, int), public.get_thermal_drift(uuid),
  public.admin_create_agent(text), public.admin_rotate_agent_token(uuid),
  public.admin_set_agent_revoked(uuid, boolean), public.admin_rename_agent(uuid, text),
  public.admin_delete_agent(uuid), public.admin_set_role(uuid, text),
  public.admin_set_access(uuid, uuid, boolean), public.clear_must_change_password(),
  public.admin_set_policy(uuid[], jsonb), public.admin_queue_command(uuid[], text, jsonb),
  public.admin_set_setting(text, jsonb), public.admin_get_settings(), public.admin_test_discord(),
  public.ack_alerts(bigint[]), public.set_session_label(bigint, text), public.mark_cleaned(uuid),
  public.sanitize_policy(jsonb),
  public.queue_my_command(uuid, text, jsonb), public.set_my_policy(uuid, jsonb),
  public.update_my_profile(text, text, text, text, text, boolean), public.create_my_agent(text),
  public.rotate_my_agent_token(uuid), public.admin_set_owner(uuid, uuid),
  public.social_board(), public.social_common_games(), public.group_recap(timestamptz, timestamptz),
  public.social_leaderboards(int), public.social_profile(uuid), public.social_compare(uuid, uuid),
  public.post_message(text), public.delete_message(bigint), public.create_lfg(text, text, text),
  public.respond_lfg(bigint, text), public.create_challenge(text, timestamptz), public.join_challenge(bigint, uuid),
  public.challenge_results(bigint), public.admin_run_recap()
to authenticated;

grant execute on function public.admin_mark_user(uuid, uuid, boolean, boolean, text, jsonb) to service_role;
