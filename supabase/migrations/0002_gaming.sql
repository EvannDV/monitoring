-- =============================================================================
--  PC Monitor v2 — jeux, réseau, entretien, alertes, commandes, multi-PC
--  À exécuter APRÈS 0001_init.sql, puis exécuter 0003_social.sql. Pour rejouer : 0002 puis 0003.
--
--  Nouveaux principes :
--   * L'agent ne parle qu'à 3 fonctions : ingest_metrics (mesures), agent_sync
--     (récupère sa politique + ses commandes) et agent_report (sessions de jeu,
--     événements, inventaire, résultats). Toutes authentifiées par son token.
--   * Les commandes à distance sont une LISTE FERMÉE (benchmark, mode jeu, …) :
--     aucune exécution arbitraire n'est possible, même par un admin.
--     L'agent doit en plus avoir été autorisé localement à les accepter.
--   * Les alertes partent vers Discord depuis le serveur (pg_net) : l'URL du
--     webhook ne quitte jamais Supabase et n'est jamais renvoyée au navigateur.
-- =============================================================================

-- -----------------------------------------------------------------------------
--  Colonnes supplémentaires
-- -----------------------------------------------------------------------------

alter table public.metrics
  add column if not exists cpu_power    real,
  add column if not exists gpu_power    real,
  add column if not exists cpu_clock    real,
  add column if not exists gpu_clock    real,
  add column if not exists vram_pct     real,
  add column if not exists ssd_temp     real,
  add column if not exists mb_temp      real,
  add column if not exists fps          real,
  add column if not exists ping_ms      real,
  add column if not exists jitter_ms    real,
  add column if not exists loss_pct     real,
  add column if not exists cpu_throttle smallint,
  add column if not exists gpu_throttle smallint;

alter table public.agents
  add column if not exists last_metric_at timestamptz,
  add column if not exists last_sensors   jsonb,
  add column if not exists inventory      jsonb,
  add column if not exists inventory_at   timestamptz,
  add column if not exists policy         jsonb not null default '{}'::jsonb,
  add column if not exists maintenance    jsonb not null default '{}'::jsonb,
  add column if not exists online_state   text  not null default 'unknown';

-- -----------------------------------------------------------------------------
--  Nouvelles tables
-- -----------------------------------------------------------------------------

-- Agrégats quotidiens température / charge (conservés 13 mois) : base de la
-- détection de dérive thermique (poussière, pâte thermique).
create table if not exists public.thermal_daily (
  agent_id uuid not null references public.agents(id) on delete cascade,
  day      date not null,
  kind     text not null check (kind in ('cpu', 'gpu')),
  bucket   smallint not null check (bucket between 0 and 9),  -- tranche de charge de 10 %
  n        integer not null default 0,
  sum_temp double precision not null default 0,
  primary key (agent_id, day, kind, bucket)
);

create table if not exists public.game_sessions (
  id              bigint generated always as identity primary key,
  agent_id        uuid not null references public.agents(id) on delete cascade,
  game_key        text not null,
  game_name       text not null,
  exe             text,
  launcher        text,
  started_at      timestamptz not null,
  ended_at        timestamptz not null,
  duration_s      integer not null,
  frames          integer,
  avg_fps         real,
  low1_fps        real,
  low01_fps       real,
  p99_frametime   real,
  stutters        integer,
  max_cpu_temp    real,
  max_gpu_temp    real,
  avg_cpu_load    real,
  avg_gpu_load    real,
  gpu_bound_pct   real,
  bottleneck      text,
  fps_cap         real,
  cpu_throttle_pct real,
  gpu_throttle_pct real,
  avg_ping_ms     real,
  gpu_driver      text,
  resolution      text,
  label           text,           -- annotation libre (« OC +100 MHz », « DLSS Qualité »…)
  frametimes      real[],         -- échantillon (≤ 4000 valeurs, ms)
  fps_timeline    real[],         -- FPS par intervalle (≤ 1800 points)
  background      jsonb,          -- processus gourmands pendant la session
  created_at      timestamptz not null default now()
);
create index if not exists game_sessions_agent_idx on public.game_sessions (agent_id, started_at desc);
create index if not exists game_sessions_game_idx  on public.game_sessions (game_key, started_at desc);

create table if not exists public.alerts (
  id        bigint generated always as identity primary key,
  agent_id  uuid references public.agents(id) on delete cascade,
  ts        timestamptz not null default now(),
  kind      text not null,
  severity  text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  title     text not null,
  message   text,
  data      jsonb,
  acknowledged boolean not null default false,
  notified  boolean not null default false
);
create index if not exists alerts_ts_idx on public.alerts (ts desc);
create index if not exists alerts_agent_kind_idx on public.alerts (agent_id, kind, ts desc);

create table if not exists public.commands (
  id         bigint generated always as identity primary key,
  agent_id   uuid not null references public.agents(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  kind       text not null,
  args       jsonb not null default '{}'::jsonb,
  status     text not null default 'pending' check (status in ('pending', 'sent', 'done', 'failed', 'rejected', 'expired')),
  sent_at    timestamptz,
  done_at    timestamptz,
  result     jsonb
);
create index if not exists commands_agent_idx on public.commands (agent_id, status, created_at);

create table if not exists public.benchmarks (
  id          bigint generated always as identity primary key,
  agent_id    uuid not null references public.agents(id) on delete cascade,
  ts          timestamptz not null default now(),
  cpu_single  real,
  cpu_multi   real,
  mem_bw      real,   -- Go/s
  disk_read   real,   -- Mo/s
  disk_write  real,   -- Mo/s
  net_down    real,   -- Mbit/s
  details     jsonb
);
create index if not exists benchmarks_agent_idx on public.benchmarks (agent_id, ts desc);

-- Réglages globaux (webhook Discord…). Jamais lisibles directement.
create table if not exists public.settings (
  key   text primary key,
  value jsonb not null
);

-- -----------------------------------------------------------------------------
--  RLS
-- -----------------------------------------------------------------------------

alter table public.thermal_daily enable row level security;
alter table public.game_sessions enable row level security;
alter table public.alerts        enable row level security;
alter table public.commands      enable row level security;
alter table public.benchmarks    enable row level security;
alter table public.settings      enable row level security;

revoke all on public.thermal_daily, public.game_sessions, public.alerts, public.commands,
              public.benchmarks, public.settings from anon, authenticated, public;
grant select on public.thermal_daily, public.game_sessions, public.alerts, public.commands,
                public.benchmarks to authenticated;
grant all on public.thermal_daily, public.game_sessions, public.alerts, public.commands,
             public.benchmarks, public.settings to service_role;

drop policy if exists thermal_select on public.thermal_daily;
create policy thermal_select on public.thermal_daily for select to authenticated using (public.can_see_agent(agent_id));
drop policy if exists sessions_select on public.game_sessions;
create policy sessions_select on public.game_sessions for select to authenticated using (public.can_see_agent(agent_id));
drop policy if exists bench_select on public.benchmarks;
create policy bench_select on public.benchmarks for select to authenticated using (public.can_see_agent(agent_id));
drop policy if exists alerts_select on public.alerts;
create policy alerts_select on public.alerts for select to authenticated
  using (case when agent_id is null then public.is_admin() else public.can_see_agent(agent_id) end);
drop policy if exists commands_select on public.commands;
create policy commands_select on public.commands for select to authenticated using (public.is_admin());
-- settings : aucune policy => inaccessible via l'API.

-- -----------------------------------------------------------------------------
--  Fonctions utilitaires
-- -----------------------------------------------------------------------------

create or replace function public.json_text(v jsonb, maxlen int)
returns text language sql immutable set search_path = '' as $$
  select case when v is not null and jsonb_typeof(v) = 'string'
              then left(regexp_replace(v #>> '{}', '[\x00-\x1f\x7f]', '', 'g'), maxlen) end
$$;

create or replace function public.json_bool(v jsonb, dflt boolean)
returns boolean language sql immutable set search_path = '' as $$
  select case when v is not null and jsonb_typeof(v) = 'boolean' then (v #>> '{}')::boolean else dflt end
$$;

create or replace function public.json_int(v jsonb, lo int, hi int, dflt int)
returns int language sql immutable set search_path = '' as $$
  select case when public.json_real(v) is null then dflt
              else least(hi, greatest(lo, round(public.json_real(v))::int)) end
$$;

-- Tableau JSON de nombres -> real[] (tronqué à maxn valeurs, non-nombres ignorés).
create or replace function public.json_real_array(v jsonb, maxn int)
returns real[] language sql immutable set search_path = '' as $$
  select case when v is null or jsonb_typeof(v) <> 'array' then null else
    (select array_agg(public.json_real(e) order by i)
       from jsonb_array_elements(v) with ordinality as t(e, i)
      where i <= maxn and public.json_real(e) is not null)
  end
$$;

-- Liste de noms de processus sûre (jamais de processus système critique).
create or replace function public.clean_process_list(v jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(distinct lower(e #>> '{}')), '[]'::jsonb)
  from (select e from jsonb_array_elements(case when jsonb_typeof(v) = 'array' then v else '[]'::jsonb end) e limit 30) s
  where jsonb_typeof(e) = 'string'
    and (e #>> '{}') ~ '^[A-Za-z0-9 ._()+-]{1,64}$'
    and lower(regexp_replace(e #>> '{}', '\.exe$', '', 'i')) not in (
      'system','idle','smss','csrss','wininit','winlogon','services','lsass','lsaiso','svchost','dwm',
      'explorer','fontdrvhost','sihost','ctfmon','taskhostw','runtimebroker','searchhost','startmenuexperiencehost',
      'securityhealthservice','msmpeng','nissrv','audiodg','spoolsv','conhost','dllhost','wudfhost','registry',
      'memory compression','pcmonitoragent','presentmon','steam','steamservice','easyanticheat','easyanticheat_eos',
      'beservice','vgc','vgk','faceit','faceitservice','gameguard','xigncode','ricochet')
$$;

-- Politique d'un agent : seules ces clés et valeurs bornées sont acceptées.
create or replace function public.sanitize_policy(p jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  gm jsonb := coalesce(p -> 'game_mode', '{}'::jsonb);
  rgb jsonb := coalesce(p -> 'rgb', '{}'::jsonb);
  net jsonb := coalesce(p -> 'net', '{}'::jsonb);
  al jsonb := coalesce(p -> 'alerts', '{}'::jsonb);
  pr jsonb := coalesce(p -> 'privacy', '{}'::jsonb);
  targets jsonb;
  color_re constant text := '^#[0-9a-fA-F]{6}$';
begin
  select coalesce(jsonb_agg(e), '[]'::jsonb) into targets
  from (select e from jsonb_array_elements(case when jsonb_typeof(net -> 'targets') = 'array' then net -> 'targets' else '[]'::jsonb end) e limit 5) s
  where jsonb_typeof(e) = 'string' and (e #>> '{}') ~ '^[A-Za-z0-9.:-]{1,253}$';

  return jsonb_build_object(
    'game_mode', jsonb_build_object(
      'enabled',      public.json_bool(gm -> 'enabled', false),
      'power_plan',   public.json_bool(gm -> 'power_plan', true),
      'suspend',      public.clean_process_list(gm -> 'suspend'),
      'close',        public.clean_process_list(gm -> 'close')),
    'rgb', jsonb_build_object(
      'enabled',    public.json_bool(rgb -> 'enabled', false),
      'source',     case when rgb ->> 'source' = 'cpu_temp' then 'cpu_temp' else 'gpu_temp' end,
      'cool',       public.json_int(rgb -> 'cool', 20, 100, 50),
      'hot',        public.json_int(rgb -> 'hot', 30, 110, 80),
      'cool_color', case when rgb ->> 'cool_color' ~ color_re then rgb ->> 'cool_color' else '#00d4ff' end,
      'hot_color',  case when rgb ->> 'hot_color'  ~ color_re then rgb ->> 'hot_color'  else '#ff2d55' end),
    'net', jsonb_build_object('targets', targets),
    'alerts', jsonb_build_object(
      'cpu_temp', public.json_int(al -> 'cpu_temp', 60, 110, 95),
      'gpu_temp', public.json_int(al -> 'gpu_temp', 60, 110, 88),
      'ssd_temp', public.json_int(al -> 'ssd_temp', 40, 95, 70),
      'ping_ms',  public.json_int(al -> 'ping_ms', 20, 2000, 150),
      'loss_pct', public.json_int(al -> 'loss_pct', 1, 50, 5)),
    'privacy', jsonb_build_object('send_processes', public.json_bool(pr -> 'send_processes', true))
  );
end $$;

-- Identifie un agent par son token (erreur générique sinon).
create or replace function public.agent_from_token(p_token text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  if p_token is null or p_token !~ '^pcm_[0-9a-f]{64}$' then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  select t.agent_id into v
  from public.agent_tokens t join public.agents a on a.id = t.agent_id
  where t.token_hash = extensions.digest(p_token, 'sha256') and not a.revoked;
  if v is null then raise exception 'invalid token' using errcode = '28000'; end if;
  return v;
end $$;

-- -----------------------------------------------------------------------------
--  Réception des mesures (v2) — remplace la version 0001
-- -----------------------------------------------------------------------------

create or replace function public.ingest_metrics(p_token text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_agent   uuid;
  v_last    timestamptz;
  v_last_m  timestamptz;
  v_state   text;
  s         jsonb;
  v_ip      text;
  v_cpu_load real; v_cpu_temp real; v_gpu_load real; v_gpu_temp real;
begin
  v_agent := public.agent_from_token(p_token);

  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 262144 then
    raise exception 'payload rejected' using errcode = '22023';
  end if;

  select last_seen, last_metric_at, online_state into v_last, v_last_m, v_state
  from public.agents where id = v_agent for update;
  if v_last is not null and v_last > now() - interval '900 milliseconds' then
    raise exception 'rate limited' using errcode = '54000';
  end if;

  s := coalesce(p_data -> 'summary', '{}'::jsonb);
  if jsonb_typeof(s) <> 'object' then s := '{}'::jsonb; end if;

  begin
    v_ip := split_part(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ',', 1);
  exception when others then v_ip := null;
  end;

  update public.agents
     set last_seen    = now(),
         last_data    = p_data - 'sensors',
         last_sensors = case when jsonb_typeof(p_data -> 'sensors') = 'array' then p_data -> 'sensors' else last_sensors end,
         last_ip      = nullif(trim(v_ip), ''),
         online_state = 'online'
   where id = v_agent;

  if v_state = 'offline' then
    insert into public.alerts (agent_id, kind, severity, title)
    values (v_agent, 'back_online', 'info', 'Machine de nouveau en ligne');
  end if;

  -- Historique : au plus une ligne toutes les 5 s.
  if v_last_m is null or v_last_m < now() - interval '4500 milliseconds' then
    v_cpu_load := public.json_real(s -> 'cpu_load');
    v_cpu_temp := public.json_real(s -> 'cpu_temp');
    v_gpu_load := public.json_real(s -> 'gpu_load');
    v_gpu_temp := public.json_real(s -> 'gpu_temp');

    insert into public.metrics (agent_id, cpu_load, cpu_temp, gpu_load, gpu_temp, ram_pct, net_up, net_down,
                                cpu_power, gpu_power, cpu_clock, gpu_clock, vram_pct, ssd_temp, mb_temp,
                                fps, ping_ms, jitter_ms, loss_pct, cpu_throttle, gpu_throttle)
    values (v_agent, v_cpu_load, v_cpu_temp, v_gpu_load, v_gpu_temp,
            public.json_real(s -> 'ram_pct'), public.json_real(s -> 'net_up'), public.json_real(s -> 'net_down'),
            public.json_real(s -> 'cpu_power'), public.json_real(s -> 'gpu_power'),
            public.json_real(s -> 'cpu_clock'), public.json_real(s -> 'gpu_clock'),
            public.json_real(s -> 'vram_pct'), public.json_real(s -> 'ssd_temp'), public.json_real(s -> 'mb_temp'),
            public.json_real(s -> 'fps'), public.json_real(s -> 'ping_ms'), public.json_real(s -> 'jitter_ms'),
            public.json_real(s -> 'loss_pct'),
            public.json_int(s -> 'cpu_throttle', 0, 32767, null)::smallint,
            public.json_int(s -> 'gpu_throttle', 0, 32767, null)::smallint);

    update public.agents set last_metric_at = now() where id = v_agent;

    -- Agrégats thermiques par tranche de charge.
    if v_cpu_load is not null and v_cpu_temp is not null and v_cpu_temp between 1 and 130 then
      insert into public.thermal_daily (agent_id, day, kind, bucket, n, sum_temp)
      values (v_agent, current_date, 'cpu', least(9, greatest(0, floor(v_cpu_load / 10)))::smallint, 1, v_cpu_temp)
      on conflict (agent_id, day, kind, bucket) do update
        set n = public.thermal_daily.n + 1, sum_temp = public.thermal_daily.sum_temp + excluded.sum_temp;
    end if;
    if v_gpu_load is not null and v_gpu_temp is not null and v_gpu_temp between 1 and 130 then
      insert into public.thermal_daily (agent_id, day, kind, bucket, n, sum_temp)
      values (v_agent, current_date, 'gpu', least(9, greatest(0, floor(v_gpu_load / 10)))::smallint, 1, v_gpu_temp)
      on conflict (agent_id, day, kind, bucket) do update
        set n = public.thermal_daily.n + 1, sum_temp = public.thermal_daily.sum_temp + excluded.sum_temp;
    end if;

    if random() < 0.005 then
      delete from public.metrics where agent_id = v_agent and ts < now() - interval '7 days';
    end if;
  end if;

  return jsonb_build_object('ok', true);
end $$;

-- -----------------------------------------------------------------------------
--  Synchronisation de l'agent : politique + commandes en attente
-- -----------------------------------------------------------------------------

create or replace function public.agent_sync(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_agent uuid; v_policy jsonb; v_cmds jsonb;
begin
  v_agent := public.agent_from_token(p_token);

  update public.commands set status = 'expired'
   where agent_id = v_agent and status in ('pending', 'sent') and created_at < now() - interval '1 hour';

  with picked as (
    update public.commands set status = 'sent', sent_at = now()
     where id in (select id from public.commands
                   where agent_id = v_agent and status = 'pending'
                   order by created_at limit 10)
    returning id, kind, args, created_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'args', args) order by created_at), '[]'::jsonb)
    into v_cmds from picked;

  select policy into v_policy from public.agents where id = v_agent;
  return jsonb_build_object(
    'policy', public.sanitize_policy(coalesce(v_policy, '{}'::jsonb)),
    'commands', v_cmds,
    'server_time', now());
end $$;

-- -----------------------------------------------------------------------------
--  Rapports de l'agent : sessions de jeu, événements, inventaire, résultats
-- -----------------------------------------------------------------------------

create or replace function public.agent_report(p_token text, p_kind text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_agent uuid;
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_kind text; v_sev text; v_id bigint; v_recent boolean;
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
      public.json_text(p -> 'exe', 120),
      public.json_text(p -> 'launcher', 32),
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
      public.json_real_array(p -> 'frametimes', 4000),
      public.json_real_array(p -> 'fps_timeline', 1800),
      case when jsonb_typeof(p -> 'background') = 'array' and pg_column_size(p -> 'background') < 8192 then p -> 'background' end)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'id', v_id);

  elsif p_kind = 'event' then
    v_kind := p ->> 'kind';
    if v_kind not in ('temp_critical', 'network_degraded', 'crash', 'download_complete', 'agent_started',
                      'agent_stopping', 'throttling', 'bandwidth_hog', 'dust', 'disk_space', 'game_mode') then
      raise exception 'invalid event' using errcode = '22023';
    end if;
    if v_kind = 'agent_stopping' then
      update public.agents set online_state = 'stopped' where id = v_agent;
      return jsonb_build_object('ok', true);
    end if;
    v_sev := case when p ->> 'severity' in ('info', 'warning', 'critical') then p ->> 'severity' else 'info' end;
    -- Anti-spam : même type d'alerte au plus une fois toutes les 10 minutes.
    select exists (select 1 from public.alerts where agent_id = v_agent and kind = v_kind
                   and ts > now() - interval '10 minutes') into v_recent;
    if v_recent and v_kind <> 'crash' then
      return jsonb_build_object('ok', true, 'deduplicated', true);
    end if;
    insert into public.alerts (agent_id, kind, severity, title, message, data)
    values (v_agent, v_kind, v_sev,
            coalesce(public.json_text(p -> 'title', 120), v_kind),
            public.json_text(p -> 'message', 600),
            case when jsonb_typeof(p -> 'data') = 'object' and pg_column_size(p -> 'data') < 4096 then p -> 'data' end);
    return jsonb_build_object('ok', true);

  elsif p_kind = 'inventory' then
    update public.agents set inventory = p, inventory_at = now() where id = v_agent;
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
    insert into public.benchmarks (agent_id, cpu_single, cpu_multi, mem_bw, disk_read, disk_write, net_down, details)
    values (v_agent, public.json_real(p -> 'cpu_single'), public.json_real(p -> 'cpu_multi'),
            public.json_real(p -> 'mem_bw'), public.json_real(p -> 'disk_read'), public.json_real(p -> 'disk_write'),
            public.json_real(p -> 'net_down'),
            case when pg_column_size(p -> 'details') < 8192 then p -> 'details' end);
    return jsonb_build_object('ok', true);
  end if;

  raise exception 'invalid kind' using errcode = '22023';
end $$;

-- -----------------------------------------------------------------------------
--  Détection hors ligne (appelée chaque minute par pg_cron)
-- -----------------------------------------------------------------------------

create or replace function public.check_offline_agents()
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in
    update public.agents set online_state = 'offline'
     where online_state = 'online' and not revoked and last_seen < now() - interval '90 seconds'
    returning id, name
  loop
    insert into public.alerts (agent_id, kind, severity, title, message)
    values (r.id, 'offline', 'critical', 'Machine injoignable',
            r.name || ' ne répond plus sans s''être arrêtée proprement (plantage, coupure de courant ou réseau ?).');
  end loop;
  -- Les machines arrêtées proprement passent hors ligne sans alerte.
  update public.agents set online_state = 'offline'
   where online_state = 'stopped' and last_seen < now() - interval '90 seconds';
end $$;

create or replace function public.purge_old_data()
returns void language sql security definer set search_path = '' as $$
  delete from public.metrics       where ts  < now() - interval '7 days';
  delete from public.alerts        where ts  < now() - interval '90 days';
  delete from public.commands      where created_at < now() - interval '30 days';
  delete from public.thermal_daily where day < current_date - 400;
$$;

-- -----------------------------------------------------------------------------
--  Envoi Discord (pg_net) à chaque nouvelle alerte
-- -----------------------------------------------------------------------------

create or replace function public.notify_alert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_url text; v_kinds jsonb; v_name text; v_color int; v_body jsonb;
begin
  select value #>> '{}' into v_url from public.settings where key = 'discord_webhook';
  if v_url is null then return new; end if;
  select value into v_kinds from public.settings where key = 'discord_kinds';
  if v_kinds is not null and jsonb_typeof(v_kinds) = 'array' and not (v_kinds ? new.kind) then return new; end if;
  if to_regproc('net.http_post') is null then return new; end if;

  select name into v_name from public.agents where id = new.agent_id;
  v_color := case new.severity when 'critical' then 16723541 when 'warning' then 16498468 else 3447003 end;
  v_body := jsonb_build_object(
    'username', 'PC Monitor',
    'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb),
    'embeds', jsonb_build_array(jsonb_build_object(
      'title', left(coalesce(v_name || ' — ', '') || new.title, 250),
      'description', left(coalesce(new.message, ''), 1500),
      'color', v_color,
      'timestamp', to_char(new.ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))));
  begin
    execute 'select net.http_post(url := $1, body := $2, headers := $3)'
      using v_url, v_body, '{"Content-Type": "application/json"}'::jsonb;
    update public.alerts set notified = true where id = new.id;
  exception when others then
    -- Ne jamais bloquer l'insertion d'une alerte à cause de Discord.
    null;
  end;
  return new;
end $$;

drop trigger if exists alerts_notify on public.alerts;
create trigger alerts_notify after insert on public.alerts
  for each row execute function public.notify_alert();

-- -----------------------------------------------------------------------------
--  Lecture : dérive thermique (poussière / pâte thermique)
-- -----------------------------------------------------------------------------

-- Compare la température à charge égale (tranches ≥ 50 %) : 7 derniers jours vs
-- la période de référence (14 jours après le dernier nettoyage, sinon les plus anciens).
create or replace function public.get_thermal_drift(p_agent uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_clean date; v_first date; v_base_from date; v_out jsonb := '{}'::jsonb; k text; v_delta double precision;
  v_weeks jsonb; v_samples bigint;
begin
  if not public.can_see_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  select (maintenance ->> 'last_cleaned')::date into v_clean from public.agents where id = p_agent;
  select min(day) into v_first from public.thermal_daily where agent_id = p_agent and (v_clean is null or day >= v_clean);
  v_base_from := coalesce(v_first, current_date);

  foreach k in array array['cpu', 'gpu'] loop
    with base as (
      select bucket, sum(sum_temp) / sum(n) as t, sum(n) as n
      from public.thermal_daily
      where agent_id = p_agent and kind = k and bucket >= 5
        and day between v_base_from and v_base_from + 13
      group by bucket having sum(n) >= 60
    ), recent as (
      select bucket, sum(sum_temp) / sum(n) as t, sum(n) as n
      from public.thermal_daily
      where agent_id = p_agent and kind = k and bucket >= 5
        and day > current_date - 7 and day > v_base_from + 13
      group by bucket having sum(n) >= 60
    )
    select sum((r.t - b.t) * least(r.n, b.n)) / nullif(sum(least(r.n, b.n)), 0), sum(r.n)
      into v_delta, v_samples
    from base b join recent r using (bucket);

    select coalesce(jsonb_agg(jsonb_build_object('week', w, 'temp', round(t::numeric, 1), 'samples', n) order by w), '[]'::jsonb)
      into v_weeks
    from (select date_trunc('week', day)::date as w, sum(sum_temp) / sum(n) as t, sum(n) as n
            from public.thermal_daily
           where agent_id = p_agent and kind = k and bucket >= 5 and day > current_date - 365
           group by 1 having sum(n) >= 30) x;

    v_out := v_out || jsonb_build_object(k, jsonb_build_object(
      'delta', round(v_delta::numeric, 1), 'samples', v_samples, 'weeks', v_weeks));
  end loop;

  return v_out || jsonb_build_object('baseline_from', v_base_from, 'last_cleaned', v_clean);
end $$;

-- -----------------------------------------------------------------------------
--  Historique v2 (remplace la version 0001 : plus de colonnes)
-- -----------------------------------------------------------------------------

drop function if exists public.get_history(uuid, int);
create or replace function public.get_history(p_agent uuid, p_minutes int default 60)
returns table (
  ts timestamptz, cpu_load real, cpu_temp real, gpu_load real, gpu_temp real, ram_pct real,
  net_up real, net_down real, cpu_power real, gpu_power real, cpu_clock real, gpu_clock real,
  vram_pct real, ssd_temp real, mb_temp real, fps real, ping_ms real, jitter_ms real, loss_pct real,
  cpu_throttle real, gpu_throttle real
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_mins int := least(greatest(coalesce(p_minutes, 60), 5), 10080);
  v_step interval := make_interval(secs => greatest(5, (v_mins * 60) / 360));
begin
  if not public.can_see_agent(p_agent) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select date_bin(v_step, m.ts, timestamptz '2000-01-01'),
           avg(m.cpu_load)::real, max(m.cpu_temp)::real, avg(m.gpu_load)::real, max(m.gpu_temp)::real,
           avg(m.ram_pct)::real, avg(m.net_up)::real, avg(m.net_down)::real,
           avg(m.cpu_power)::real, avg(m.gpu_power)::real, avg(m.cpu_clock)::real, avg(m.gpu_clock)::real,
           avg(m.vram_pct)::real, max(m.ssd_temp)::real, max(m.mb_temp)::real,
           avg(m.fps)::real, avg(m.ping_ms)::real, avg(m.jitter_ms)::real, avg(m.loss_pct)::real,
           (avg(case when m.cpu_throttle > 0 then 100 else 0 end) filter (where m.cpu_throttle is not null))::real,
           (avg(case when m.gpu_throttle > 0 then 100 else 0 end) filter (where m.gpu_throttle is not null))::real
    from public.metrics m
    where m.agent_id = p_agent and m.ts > now() - make_interval(mins => v_mins)
    group by 1 order by 1;
end $$;

-- -----------------------------------------------------------------------------
--  Administration v2
-- -----------------------------------------------------------------------------

-- Applique une politique à une ou plusieurs machines (déploiement de config groupé).
create or replace function public.admin_set_policy(p_agents uuid[], p_policy jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int; v_pol jsonb := public.sanitize_policy(coalesce(p_policy, '{}'::jsonb));
begin
  perform public.assert_admin();
  if p_agents is null or cardinality(p_agents) = 0 or cardinality(p_agents) > 200 then
    raise exception 'invalid agents' using errcode = '22023';
  end if;
  update public.agents set policy = v_pol where id = any(p_agents);
  get diagnostics v_n = row_count;
  perform public.audit('policy.set', jsonb_build_object('agents', to_jsonb(p_agents), 'policy', v_pol));
  return v_n;
end $$;

-- File d'attente de commandes : liste fermée, arguments validés.
create or replace function public.admin_queue_command(p_agents uuid[], p_kind text, p_args jsonb default '{}'::jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_args jsonb := '{}'::jsonb; v_n int;
begin
  perform public.assert_admin();
  if p_kind not in ('run_benchmark', 'net_speedtest', 'game_mode_on', 'game_mode_off', 'rescan', 'steam_install') then
    raise exception 'invalid command' using errcode = '22023';
  end if;
  if p_agents is null or cardinality(p_agents) = 0 or cardinality(p_agents) > 200 then
    raise exception 'invalid agents' using errcode = '22023';
  end if;
  if p_kind = 'steam_install' then
    if public.json_int(p_args -> 'appid', 0, 100000000, 0) < 1 then
      raise exception 'invalid appid' using errcode = '22023';
    end if;
    v_args := jsonb_build_object('appid', public.json_int(p_args -> 'appid', 1, 100000000, 1));
  end if;
  insert into public.commands (agent_id, created_by, kind, args)
  select a.id, (select auth.uid()), p_kind, v_args from public.agents a where a.id = any(p_agents) and not a.revoked;
  get diagnostics v_n = row_count;
  perform public.audit('command.queue', jsonb_build_object('agents', to_jsonb(p_agents), 'kind', p_kind, 'args', v_args));
  return v_n;
end $$;

create or replace function public.admin_set_setting(p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  if p_key = 'discord_webhook' then
    if p_value is null or p_value = 'null'::jsonb or (p_value #>> '{}') = '' then
      delete from public.settings where key = p_key;
    elsif (p_value #>> '{}') ~ '^https://(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)/api/webhooks/[0-9]{5,25}/[A-Za-z0-9_-]{20,100}$' then
      insert into public.settings values (p_key, to_jsonb(p_value #>> '{}'))
      on conflict (key) do update set value = excluded.value;
    else
      raise exception 'invalid webhook url' using errcode = '22023';
    end if;
    perform public.audit('settings.discord_webhook', jsonb_build_object('set', p_value is not null and (p_value #>> '{}') <> ''));
  elsif p_key = 'discord_kinds' then
    insert into public.settings values (p_key,
      (select coalesce(jsonb_agg(distinct e), '[]'::jsonb) from jsonb_array_elements(p_value) e
        where e #>> '{}' in ('temp_critical', 'network_degraded', 'crash', 'download_complete', 'offline',
                             'back_online', 'throttling', 'bandwidth_hog', 'dust', 'disk_space', 'game_mode')))
    on conflict (key) do update set value = excluded.value;
    perform public.audit('settings.discord_kinds', jsonb_build_object('kinds', p_value));
  else
    raise exception 'invalid key' using errcode = '22023';
  end if;
end $$;

-- Ne renvoie JAMAIS l'URL complète du webhook.
create or replace function public.admin_get_settings()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_url text; v_kinds jsonb;
begin
  perform public.assert_admin();
  select value #>> '{}' into v_url from public.settings where key = 'discord_webhook';
  select value into v_kinds from public.settings where key = 'discord_kinds';
  return jsonb_build_object(
    'discord_webhook_set', v_url is not null,
    'discord_webhook_hint', case when v_url is not null then '…' || right(v_url, 6) end,
    'discord_kinds', v_kinds);
end $$;

create or replace function public.admin_test_discord()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  insert into public.alerts (agent_id, kind, severity, title, message)
  values (null, 'test', 'info', 'Test de notification', 'Si tu lis ceci sur Discord, les alertes fonctionnent.');
end $$;

create or replace function public.ack_alerts(p_ids bigint[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.alerts a set acknowledged = true
   where a.id = any(p_ids)
     and (case when a.agent_id is null then public.is_admin() else public.can_see_agent(a.agent_id) end);
end $$;

create or replace function public.set_session_label(p_id bigint, p_label text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_agent uuid;
begin
  select agent_id into v_agent from public.game_sessions where id = p_id;
  if v_agent is null or not public.can_see_agent(v_agent) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.game_sessions
     set label = nullif(left(regexp_replace(trim(coalesce(p_label, '')), '[\x00-\x1f\x7f]', '', 'g'), 60), '')
   where id = p_id;
end $$;

create or replace function public.mark_cleaned(p_agent uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_see_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.agents set maintenance = maintenance || jsonb_build_object('last_cleaned', current_date)
   where id = p_agent;
  perform public.audit('maintenance.cleaned', jsonb_build_object('agent_id', p_agent));
end $$;

-- -----------------------------------------------------------------------------
--  Tâches planifiées (pg_cron) — ignorées si l'extension n'est pas disponible
-- -----------------------------------------------------------------------------

do $$
begin
  begin
    create extension if not exists pg_net;
  exception when others then raise notice 'pg_net indisponible : alertes Discord désactivées';
  end;
  begin
    create extension if not exists pg_cron;
    perform cron.unschedule(jobid) from cron.job where jobname in ('pcm-offline', 'pcm-purge');
    perform cron.schedule('pcm-offline', '* * * * *', 'select public.check_offline_agents()');
    perform cron.schedule('pcm-purge', '17 4 * * *', 'select public.purge_old_data()');
  exception when others then raise notice 'pg_cron indisponible : détection hors ligne désactivée';
  end;
end $$;

-- -----------------------------------------------------------------------------
--  Droits d'exécution
-- -----------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.ingest_metrics(text, jsonb), public.agent_sync(text),
                          public.agent_report(text, text, jsonb) to anon;

grant execute on function
  public.is_mfa(), public.is_active_user(), public.is_admin(), public.can_see_agent(uuid),
  public.get_history(uuid, int), public.get_thermal_drift(uuid),
  public.admin_create_agent(text), public.admin_rotate_agent_token(uuid),
  public.admin_set_agent_revoked(uuid, boolean), public.admin_rename_agent(uuid, text),
  public.admin_delete_agent(uuid), public.admin_set_role(uuid, text),
  public.admin_set_access(uuid, uuid, boolean), public.clear_must_change_password(),
  public.admin_set_policy(uuid[], jsonb), public.admin_queue_command(uuid[], text, jsonb),
  public.admin_set_setting(text, jsonb), public.admin_get_settings(), public.admin_test_discord(),
  public.ack_alerts(bigint[]), public.set_session_label(bigint, text), public.mark_cleaned(uuid),
  public.sanitize_policy(jsonb)
to authenticated;

grant execute on function public.admin_mark_user(uuid, uuid, boolean, boolean, text, jsonb) to service_role;
