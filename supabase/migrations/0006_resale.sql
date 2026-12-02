-- =============================================================================
--  PC Monitor — 0006 : certificat de santé pour la revente, valeur et garantie
--  À exécuter après 0005_pings_push.sql (SQL Editor de Supabase → Run). Rejouable.
--
--  * L'agent envoie un bilan de santé (commande « health_check ») : disques, batterie,
--    Windows, températures pendant un test de charge, benchmark.
--  * Le propriétaire crée un certificat : une COPIE FIGÉE de ce bilan, construite ici
--    côté serveur à partir des seules données envoyées par l'agent (le vendeur ne peut
--    rien modifier, seulement ajouter une note marquée « déclaration du vendeur »).
--  * Le certificat est lisible sans compte, uniquement avec son lien (identifiant
--    aléatoire de 128 bits), 30 jours maximum, révocable à tout moment.
-- =============================================================================

alter table public.agents
  add column if not exists health             jsonb,
  add column if not exists health_at          timestamptz,
  add column if not exists purchase_date      date,
  add column if not exists purchase_condition text check (purchase_condition is null or purchase_condition in ('new', 'used_pro', 'used_private')),
  add column if not exists purchase_price     integer check (purchase_price is null or purchase_price between 0 and 100000);

create table if not exists public.certificates (
  id          text primary key,
  agent_id    uuid not null references public.agents(id) on delete cascade,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '30 days',
  revoked     boolean not null default false,
  show_value  boolean not null default true,
  note        text check (note is null or char_length(note) <= 300),
  views       integer not null default 0,
  data        jsonb not null
);
create index if not exists certificates_agent_idx on public.certificates (agent_id, created_at desc);

alter table public.certificates enable row level security;
revoke all on public.certificates from anon, authenticated, public;
grant select on public.certificates to authenticated;
grant all on public.certificates to service_role;
drop policy if exists certificates_select on public.certificates;
create policy certificates_select on public.certificates for select to authenticated
  using (public.can_control_agent(agent_id));

-- -----------------------------------------------------------------------------
--  Agent : réception du bilan de santé
-- -----------------------------------------------------------------------------

create or replace function public.agent_health(p_token text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_agent uuid;
begin
  v_agent := public.agent_from_token(p_token);
  if jsonb_typeof(p_payload) <> 'object' or pg_column_size(p_payload) > 65536 then
    raise exception 'payload rejected' using errcode = '22023';
  end if;
  if exists (select 1 from public.agents where id = v_agent and health_at > now() - interval '30 seconds') then
    raise exception 'rate limited' using errcode = '54000';
  end if;
  update public.agents set health = p_payload, health_at = now() where id = v_agent;
  return jsonb_build_object('ok', true);
end $$;

-- Liste fermée des commandes : ajout de « health_check » (aucun argument).
create or replace function public.validate_command(p_agent uuid, p_kind text, p_args jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_ids jsonb; v_known jsonb;
begin
  if p_kind in ('run_benchmark', 'net_speedtest', 'game_mode_on', 'game_mode_off', 'boost_on', 'boost_off',
                'rescan', 'driver_scan', 'agent_update', 'health_check') then
    return '{}'::jsonb;
  elsif p_kind = 'steam_install' then
    if public.json_int(p_args -> 'appid', 0, 100000000, 0) < 1 then raise exception 'invalid appid' using errcode = '22023'; end if;
    return jsonb_build_object('appid', public.json_int(p_args -> 'appid', 1, 100000000, 1));
  elsif p_kind = 'driver_install' then
    select driver_updates into v_known from public.agents where id = p_agent;
    select coalesce(jsonb_agg(lower(e #>> '{}')), '[]'::jsonb) into v_ids
    from (select e from jsonb_array_elements(case when jsonb_typeof(p_args -> 'update_ids') = 'array' then p_args -> 'update_ids' else '[]'::jsonb end) e limit 10) s
    where exists (select 1 from jsonb_array_elements(coalesce(v_known, '[]'::jsonb)) k where k ->> 'id' = lower(e #>> '{}'));
    if jsonb_array_length(v_ids) = 0 then raise exception 'unknown driver update' using errcode = '22023'; end if;
    return jsonb_build_object('update_ids', v_ids);
  end if;
  raise exception 'invalid command' using errcode = '22023';
end $$;

-- -----------------------------------------------------------------------------
--  Achat (pour la garantie et la valeur)
-- -----------------------------------------------------------------------------

create or replace function public.set_machine_purchase(p_agent uuid, p_date date, p_condition text, p_price integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_control_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_date is not null and (p_date > current_date or p_date < date '2000-01-01') then
    raise exception 'date invalide' using errcode = '22023';
  end if;
  update public.agents
     set purchase_date = p_date,
         purchase_condition = case when p_condition in ('new', 'used_pro', 'used_private') then p_condition end,
         purchase_price = case when p_price between 0 and 100000 then p_price end
   where id = p_agent;
end $$;

-- -----------------------------------------------------------------------------
--  Certificats
-- -----------------------------------------------------------------------------

-- Copie figée et filtrée : uniquement des champs utiles à un acheteur.
-- Jamais : nom du PC, IP, utilisateur, processus, numéro de série complet.
create or replace function public.certificate_snapshot(p_agent uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.agents%rowtype; hw jsonb; he jsonb; sys jsonb; v_serial text;
begin
  select * into a from public.agents where id = p_agent;
  hw := coalesce(a.inventory -> 'hardware', '{}'::jsonb);
  he := coalesce(a.health, '{}'::jsonb);
  sys := coalesce(he -> 'system', '{}'::jsonb);
  v_serial := nullif(regexp_replace(coalesce(sys ->> 'serial', ''), '[^A-Za-z0-9-]', '', 'g'), '');
  return jsonb_build_object(
    'measured_at', a.health_at,
    'agent_version', left(he ->> 'agent_version', 20),
    'system', jsonb_build_object(
      'manufacturer', left(sys ->> 'manufacturer', 60),
      'model', left(sys ->> 'model', 80),
      'laptop', coalesce((sys ->> 'laptop')::boolean, false),
      'serial_hint', case when v_serial is not null and char_length(v_serial) >= 6 then '••••' || right(v_serial, 4) end,
      'windows', left(sys ->> 'windows', 60),
      'windows_activated', (sys ->> 'windows_activated')::boolean,
      'windows_installed', left(sys ->> 'windows_installed', 10)),
    'hardware', jsonb_build_object(
      'cpu', left(hw ->> 'cpu', 100),
      'cores', left(hw ->> 'cores', 4), 'threads', left(hw ->> 'threads', 4),
      'gpus', (select coalesce(jsonb_agg(left(g ->> 'name', 100)), '[]'::jsonb)
                 from jsonb_array_elements(case when jsonb_typeof(hw -> 'gpus') = 'array' then hw -> 'gpus' else '[]'::jsonb end) g),
      'ram_bytes', case when jsonb_typeof(hw -> 'ram_bytes') = 'number' then hw -> 'ram_bytes' end,
      'ram_mts', left(hw ->> 'ram_mts', 6), 'ram_sticks', case when jsonb_typeof(hw -> 'ram_sticks') = 'number' then hw -> 'ram_sticks' end,
      'board', left(hw ->> 'board', 100),
      'bios_date', left(hw ->> 'bios_date', 10)),
    'disks', (select coalesce(jsonb_agg(jsonb_build_object(
                 'name', left(d ->> 'name', 80), 'type', left(d ->> 'type', 8), 'bus', left(d ->> 'bus', 8),
                 'size', case when jsonb_typeof(d -> 'size') = 'number' then d -> 'size' end,
                 'health', left(d ->> 'health', 12),
                 'wear_pct', case when jsonb_typeof(d -> 'wear_pct') = 'number' then d -> 'wear_pct' end,
                 'power_on_hours', case when jsonb_typeof(d -> 'power_on_hours') = 'number' then d -> 'power_on_hours' end,
                 'temp_max', case when jsonb_typeof(d -> 'temp_max') = 'number' then d -> 'temp_max' end,
                 'read_errors', case when jsonb_typeof(d -> 'read_errors') = 'number' then d -> 'read_errors' end,
                 'write_errors', case when jsonb_typeof(d -> 'write_errors') = 'number' then d -> 'write_errors' end)), '[]'::jsonb)
               from (select d from jsonb_array_elements(case when jsonb_typeof(he -> 'disks') = 'array' then he -> 'disks' else '[]'::jsonb end) d limit 8) x),
    'battery', case when jsonb_typeof(he -> 'battery') = 'object' then jsonb_build_object(
                 'wear_pct', he -> 'battery' -> 'wear_pct', 'cycles', he -> 'battery' -> 'cycles',
                 'design_mwh', he -> 'battery' -> 'design_mwh', 'full_mwh', he -> 'battery' -> 'full_mwh') end,
    'temps', jsonb_build_object(
      'idle_cpu', he -> 'temps' -> 'idle_cpu', 'idle_gpu', he -> 'temps' -> 'idle_gpu',
      'load_cpu_max', he -> 'temps' -> 'load_cpu_max', 'load_gpu_max', he -> 'temps' -> 'load_gpu_max',
      'cpu_thermal_throttle', he -> 'temps' -> 'cpu_thermal_throttle',
      'max_cpu_7d', (select max(max_cpu_temp) from public.daily_stats where agent_id = p_agent and day > current_date - 7),
      'max_gpu_7d', (select max(max_gpu_temp) from public.daily_stats where agent_id = p_agent and day > current_date - 7)),
    'benchmark', case when jsonb_typeof(he -> 'benchmark') = 'object' then jsonb_build_object(
                 'cpu_single', he -> 'benchmark' -> 'cpu_single', 'cpu_multi', he -> 'benchmark' -> 'cpu_multi',
                 'mem_bw', he -> 'benchmark' -> 'mem_bw', 'disk_read', he -> 'benchmark' -> 'disk_read',
                 'disk_write', he -> 'benchmark' -> 'disk_write') end,
    'purchase', jsonb_build_object('year', extract(year from a.purchase_date)::int, 'condition', a.purchase_condition));
end $$;

create or replace function public.create_certificate(p_agent uuid, p_note text, p_show_value boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id text; v_at timestamptz;
begin
  if not public.can_control_agent(p_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  select health_at into v_at from public.agents where id = p_agent;
  if v_at is null or v_at < now() - interval '24 hours' then
    raise exception 'bilan de santé trop ancien : lance une nouvelle analyse' using errcode = 'P0001';
  end if;
  if (select count(*) from public.certificates where agent_id = p_agent and created_at > now() - interval '1 day') >= 10 then
    raise exception '10 certificats par jour maximum' using errcode = '54000';
  end if;
  -- 128 bits aléatoires, en base64 « url » (22 caractères).
  v_id := rtrim(translate(encode(extensions.gen_random_bytes(16), 'base64'), '+/', '-_'), '=');
  insert into public.certificates (id, agent_id, created_by, note, show_value, data)
  values (v_id, p_agent, (select auth.uid()), public.clean_text(p_note, 300), coalesce(p_show_value, true), public.certificate_snapshot(p_agent));
  perform public.audit('certificate.create', jsonb_build_object('agent_id', p_agent, 'id', v_id));
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.revoke_certificate(p_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_agent uuid;
begin
  select agent_id into v_agent from public.certificates where id = p_id;
  if v_agent is null or not public.can_control_agent(v_agent) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.certificates set revoked = true where id = p_id;
  perform public.audit('certificate.revoke', jsonb_build_object('agent_id', v_agent, 'id', p_id));
end $$;

-- Lecture publique (sans compte) : uniquement avec l'identifiant exact, ni révoqué ni expiré.
create or replace function public.public_certificate(p_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.certificates%rowtype;
begin
  if p_id is null or p_id !~ '^[A-Za-z0-9_-]{22}$' then return null; end if;
  update public.certificates set views = views + 1
   where id = p_id and not revoked and expires_at > now()
  returning * into c;
  if not found then return null; end if;
  return jsonb_build_object('id', c.id, 'created_at', c.created_at, 'expires_at', c.expires_at,
                            'note', c.note, 'show_value', c.show_value, 'data', c.data);
end $$;

-- -----------------------------------------------------------------------------
--  Droits
-- -----------------------------------------------------------------------------

revoke execute on function public.agent_health(text, jsonb), public.set_machine_purchase(uuid, date, text, integer),
  public.certificate_snapshot(uuid), public.create_certificate(uuid, text, boolean), public.revoke_certificate(text),
  public.public_certificate(text)
from public, anon, authenticated;

grant execute on function public.agent_health(text, jsonb), public.public_certificate(text) to anon;
grant execute on function public.set_machine_purchase(uuid, date, text, integer), public.create_certificate(uuid, text, boolean),
  public.revoke_certificate(text), public.public_certificate(text)
to authenticated;
