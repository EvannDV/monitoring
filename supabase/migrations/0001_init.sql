-- =============================================================================
--  PC Monitor — schéma Supabase
--  À exécuter UNE fois dans : Supabase > SQL Editor (ou `supabase db push`),
--  puis 0002_gaming.sql et 0003_social.sql. (Pour rejouer : 0002 puis 0003, jamais 0001.)
--
--  Principes de sécurité :
--   * RLS activé sur toutes les tables, AUCUNE écriture directe depuis le client.
--   * Toute lecture exige une session A2F validée (JWT aal = 'aal2').
--   * Les écritures passent par des fonctions SECURITY DEFINER qui vérifient
--     elles-mêmes le rôle admin + l'A2F, et journalisent l'action.
--   * Les tokens d'agent (256 bits) ne sont jamais stockés en clair (SHA-256),
--     dans une table inaccessible depuis l'API.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

-- -----------------------------------------------------------------------------
--  Tables
-- -----------------------------------------------------------------------------

create table if not exists public.profiles (
  id                   uuid primary key references auth.users(id) on delete cascade,
  email                text not null,
  role                 text not null default 'viewer' check (role in ('admin', 'viewer')),
  disabled             boolean not null default false,
  must_change_password boolean not null default false,
  created_at           timestamptz not null default now()
);

create table if not exists public.agents (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 64),
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  revoked     boolean not null default false,
  last_seen   timestamptz,
  last_ip     text,
  last_data   jsonb
);

-- Hash des tokens : RLS activé SANS aucune policy => illisible via l'API.
create table if not exists public.agent_tokens (
  agent_id   uuid primary key references public.agents(id) on delete cascade,
  token_hash bytea not null unique,
  rotated_at timestamptz not null default now()
);

-- Historique compact (une ligne ≈ 60 octets) pour les graphiques.
create table if not exists public.metrics (
  id        bigint generated always as identity primary key,
  agent_id  uuid not null references public.agents(id) on delete cascade,
  ts        timestamptz not null default now(),
  cpu_load  real,
  cpu_temp  real,
  gpu_load  real,
  gpu_temp  real,
  ram_pct   real,
  net_up    real,   -- octets/s
  net_down  real    -- octets/s
);
create index if not exists metrics_agent_ts_idx on public.metrics (agent_id, ts desc);

-- Qui (viewer) peut voir quelle machine. Les admins voient tout.
create table if not exists public.machine_access (
  user_id  uuid not null references public.profiles(id) on delete cascade,
  agent_id uuid not null references public.agents(id)   on delete cascade,
  primary key (user_id, agent_id)
);

create table if not exists public.audit_log (
  id      bigint generated always as identity primary key,
  ts      timestamptz not null default now(),
  actor   uuid,
  action  text not null,
  details jsonb not null default '{}'::jsonb
);
create index if not exists audit_log_ts_idx on public.audit_log (ts desc);

-- -----------------------------------------------------------------------------
--  Fonctions d'aide (contrôle d'accès)
-- -----------------------------------------------------------------------------

-- Session validée par un second facteur ?
create or replace function public.is_mfa()
returns boolean language sql stable set search_path = '' as $$
  select coalesce((select auth.jwt() ->> 'aal') = 'aal2', false)
$$;

-- Utilisateur actif (profil existant, non désactivé) ET A2F validée.
create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_mfa() and exists (
    select 1 from public.profiles p where p.id = (select auth.uid()) and not p.disabled
  )
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_mfa() and exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin' and not p.disabled
  )
$$;

create or replace function public.can_see_agent(p_agent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_admin() or (
    public.is_active_user() and exists (
      select 1 from public.machine_access a
      where a.agent_id = p_agent and a.user_id = (select auth.uid())
    )
  )
$$;

create or replace function public.assert_admin()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end $$;

create or replace function public.audit(p_action text, p_details jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_log (actor, action, details)
  values ((select auth.uid()), p_action, coalesce(p_details, '{}'::jsonb))
$$;

-- Convertit une valeur JSON en réel, ou NULL si ce n'est pas un nombre fini.
create or replace function public.json_real(v jsonb)
returns real language plpgsql immutable set search_path = '' as $$
declare r double precision;
begin
  if v is null or jsonb_typeof(v) <> 'number' then return null; end if;
  r := (v #>> '{}')::double precision;
  if r > 1e12 or r < -1e12 then return null; end if;
  return r::real;
end $$;

-- -----------------------------------------------------------------------------
--  Création automatique du profil à la création d'un compte
-- -----------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email) values (new.id, coalesce(new.email, ''))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- -----------------------------------------------------------------------------
--  Row Level Security
-- -----------------------------------------------------------------------------

alter table public.profiles       enable row level security;
alter table public.agents         enable row level security;
alter table public.agent_tokens   enable row level security;
alter table public.metrics        enable row level security;
alter table public.machine_access enable row level security;
alter table public.audit_log      enable row level security;

-- Aucun droit d'écriture direct, et rien pour anon.
revoke all on public.profiles, public.agents, public.agent_tokens, public.metrics,
              public.machine_access, public.audit_log from anon, authenticated, public;
grant select on public.profiles, public.agents, public.metrics,
                public.machine_access, public.audit_log to authenticated;
grant all on public.profiles, public.agents, public.agent_tokens, public.metrics,
             public.machine_access, public.audit_log to service_role;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (public.is_mfa() and (id = (select auth.uid()) or public.is_admin()));

drop policy if exists agents_select on public.agents;
create policy agents_select on public.agents for select to authenticated
  using (public.can_see_agent(id));

drop policy if exists metrics_select on public.metrics;
create policy metrics_select on public.metrics for select to authenticated
  using (public.can_see_agent(agent_id));

drop policy if exists access_select on public.machine_access;
create policy access_select on public.machine_access for select to authenticated
  using (public.is_admin() or (public.is_active_user() and user_id = (select auth.uid())));

drop policy if exists audit_select on public.audit_log;
create policy audit_select on public.audit_log for select to authenticated
  using (public.is_admin());

-- agent_tokens : pas de policy => aucune ligne visible, même pour les admins.

-- -----------------------------------------------------------------------------
--  Réception des mesures (appelée par l'agent avec la clé publique « anon »)
-- -----------------------------------------------------------------------------

create or replace function public.ingest_metrics(p_token text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_agent   uuid;
  v_last    timestamptz;
  v_summary jsonb;
  v_ip      text;
begin
  -- Format du token : "pcm_" + 64 caractères hexadécimaux.
  if p_token is null or p_token !~ '^pcm_[0-9a-f]{64}$' then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  select t.agent_id, a.last_seen into v_agent, v_last
  from public.agent_tokens t
  join public.agents a on a.id = t.agent_id
  where t.token_hash = extensions.digest(p_token, 'sha256') and not a.revoked;

  if v_agent is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  -- Garde-fous : taille et cadence.
  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 131072 then
    raise exception 'payload rejected' using errcode = '22023';
  end if;
  if v_last is not null and v_last > now() - interval '1500 milliseconds' then
    raise exception 'rate limited' using errcode = '54000';
  end if;

  v_summary := coalesce(p_data -> 'summary', '{}'::jsonb);
  if jsonb_typeof(v_summary) <> 'object' then v_summary := '{}'::jsonb; end if;

  begin
    v_ip := split_part(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ',', 1);
  exception when others then v_ip := null;
  end;

  update public.agents
     set last_seen = now(), last_data = p_data, last_ip = nullif(trim(v_ip), '')
   where id = v_agent;

  insert into public.metrics (agent_id, cpu_load, cpu_temp, gpu_load, gpu_temp, ram_pct, net_up, net_down)
  values (
    v_agent,
    public.json_real(v_summary -> 'cpu_load'),
    public.json_real(v_summary -> 'cpu_temp'),
    public.json_real(v_summary -> 'gpu_load'),
    public.json_real(v_summary -> 'gpu_temp'),
    public.json_real(v_summary -> 'ram_pct'),
    public.json_real(v_summary -> 'net_up'),
    public.json_real(v_summary -> 'net_down')
  );

  -- Purge occasionnelle de l'historique (> 7 jours) pour rester dans le quota gratuit.
  if random() < 0.01 then
    delete from public.metrics where agent_id = v_agent and ts < now() - interval '7 days';
  end if;

  return jsonb_build_object('ok', true);
end $$;

-- -----------------------------------------------------------------------------
--  Historique sous-échantillonné (~300 points max) pour les graphiques
-- -----------------------------------------------------------------------------

create or replace function public.get_history(p_agent uuid, p_minutes int default 60)
returns table (
  ts timestamptz, cpu_load real, cpu_temp real, gpu_load real, gpu_temp real,
  ram_pct real, net_up real, net_down real
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_mins int := least(greatest(coalesce(p_minutes, 60), 5), 10080);  -- 5 min .. 7 jours
  v_step interval := make_interval(secs => greatest(5, (v_mins * 60) / 300));
begin
  -- Contrôle d'accès vérifié une seule fois (au lieu de la RLS ligne par ligne).
  if not public.can_see_agent(p_agent) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select date_bin(v_step, m.ts, timestamptz '2000-01-01') as bts,
           avg(m.cpu_load)::real, max(m.cpu_temp)::real, avg(m.gpu_load)::real, max(m.gpu_temp)::real,
           avg(m.ram_pct)::real, avg(m.net_up)::real, avg(m.net_down)::real
    from public.metrics m
    where m.agent_id = p_agent
      and m.ts > now() - make_interval(mins => v_mins)
    group by 1
    order by 1;
end $$;

-- -----------------------------------------------------------------------------
--  Fonctions d'administration (admin + A2F obligatoires, journalisées)
-- -----------------------------------------------------------------------------

create or replace function public.admin_create_agent(p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_token text;
begin
  perform public.assert_admin();
  p_name := trim(coalesce(p_name, ''));
  if char_length(p_name) not between 1 and 64 then
    raise exception 'invalid name' using errcode = '22023';
  end if;
  v_token := 'pcm_' || encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.agents (name, created_by) values (p_name, (select auth.uid())) returning id into v_id;
  insert into public.agent_tokens (agent_id, token_hash) values (v_id, extensions.digest(v_token, 'sha256'));
  perform public.audit('agent.create', jsonb_build_object('agent_id', v_id, 'name', p_name));
  -- Le token n'est renvoyé qu'UNE seule fois.
  return jsonb_build_object('agent_id', v_id, 'token', v_token);
end $$;

create or replace function public.admin_rotate_agent_token(p_agent uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  perform public.assert_admin();
  if not exists (select 1 from public.agents where id = p_agent) then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  v_token := 'pcm_' || encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.agent_tokens (agent_id, token_hash) values (p_agent, extensions.digest(v_token, 'sha256'))
  on conflict (agent_id) do update set token_hash = excluded.token_hash, rotated_at = now();
  perform public.audit('agent.rotate_token', jsonb_build_object('agent_id', p_agent));
  return jsonb_build_object('agent_id', p_agent, 'token', v_token);
end $$;

create or replace function public.admin_set_agent_revoked(p_agent uuid, p_revoked boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  update public.agents set revoked = coalesce(p_revoked, true) where id = p_agent;
  perform public.audit(case when p_revoked then 'agent.revoke' else 'agent.unrevoke' end,
                       jsonb_build_object('agent_id', p_agent));
end $$;

create or replace function public.admin_rename_agent(p_agent uuid, p_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  p_name := trim(coalesce(p_name, ''));
  if char_length(p_name) not between 1 and 64 then
    raise exception 'invalid name' using errcode = '22023';
  end if;
  update public.agents set name = p_name where id = p_agent;
  perform public.audit('agent.rename', jsonb_build_object('agent_id', p_agent, 'name', p_name));
end $$;

create or replace function public.admin_delete_agent(p_agent uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  delete from public.agents where id = p_agent;
  perform public.audit('agent.delete', jsonb_build_object('agent_id', p_agent));
end $$;

create or replace function public.admin_set_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  if p_role not in ('admin', 'viewer') then
    raise exception 'invalid role' using errcode = '22023';
  end if;
  if p_user = (select auth.uid()) and p_role <> 'admin' then
    raise exception 'cannot demote yourself' using errcode = '42501';
  end if;
  update public.profiles set role = p_role where id = p_user;
  perform public.audit('user.set_role', jsonb_build_object('user_id', p_user, 'role', p_role));
end $$;

create or replace function public.admin_set_access(p_user uuid, p_agent uuid, p_grant boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  if p_grant then
    insert into public.machine_access (user_id, agent_id) values (p_user, p_agent) on conflict do nothing;
  else
    delete from public.machine_access where user_id = p_user and agent_id = p_agent;
  end if;
  perform public.audit(case when p_grant then 'access.grant' else 'access.revoke' end,
                       jsonb_build_object('user_id', p_user, 'agent_id', p_agent));
end $$;

-- Utilisé par l'Edge Function (clé service) — pas exposé aux clients.
create or replace function public.admin_mark_user(p_actor uuid, p_user uuid, p_disabled boolean,
                                                  p_must_change boolean, p_action text, p_details jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles
     set disabled = coalesce(p_disabled, disabled),
         must_change_password = coalesce(p_must_change, must_change_password)
   where id = p_user;
  insert into public.audit_log (actor, action, details)
  values (p_actor, p_action, coalesce(p_details, '{}'::jsonb) || jsonb_build_object('user_id', p_user));
end $$;

-- L'utilisateur confirme avoir changé son mot de passe provisoire.
create or replace function public.clear_must_change_password()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.profiles set must_change_password = false where id = (select auth.uid());
  perform public.audit('user.password_changed', '{}'::jsonb);
end $$;

-- -----------------------------------------------------------------------------
--  Droits d'exécution : les fonctions sont exécutables par PUBLIC par défaut,
--  on retire tout puis on n'accorde que le strict nécessaire.
-- -----------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.ingest_metrics(text, jsonb) to anon;

grant execute on function
  public.is_mfa(), public.is_active_user(), public.is_admin(), public.can_see_agent(uuid),
  public.get_history(uuid, int),
  public.admin_create_agent(text), public.admin_rotate_agent_token(uuid),
  public.admin_set_agent_revoked(uuid, boolean), public.admin_rename_agent(uuid, text),
  public.admin_delete_agent(uuid), public.admin_set_role(uuid, text),
  public.admin_set_access(uuid, uuid, boolean), public.clear_must_change_password()
to authenticated;

-- admin_mark_user : uniquement service_role (Edge Function).
grant execute on function public.admin_mark_user(uuid, uuid, boolean, boolean, text, jsonb) to service_role;

-- Les nouvelles fonctions créées plus tard ne seront pas exécutables par défaut.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
