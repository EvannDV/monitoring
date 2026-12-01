-- =============================================================================
--  PC Monitor — 0005 : pings en jeu + notifications push (iPhone / Android / PC)
--  À exécuter après 0004_update.sql (SQL Editor de Supabase → Run). Rejouable.
--
--  * pings            : message court d'un pote, affiché dans l'overlay en jeu et sur le téléphone.
--  * push_subscriptions : appareils abonnés aux notifications (Web Push standard).
--  * push_outbox      : file d'envoi vidée par l'Edge Function « push » (déclenchée via pg_net
--                       à chaque ajout, et chaque minute par pg_cron en secours).
--
--  Aucune de ces tables n'est modifiable directement : tout passe par des fonctions qui
--  vérifient « compte actif + A2F ». Les adresses d'envoi sont limitées aux services
--  push officiels (Apple, Google, Mozilla, Microsoft) : la fonction ne peut pas servir
--  à contacter d'autres serveurs.
-- =============================================================================

alter table public.profiles
  add column if not exists pings_enabled      boolean not null default true,
  add column if not exists pings_paused_until timestamptz;

create table if not exists public.pings (
  id         bigint generated always as identity primary key,
  from_user  uuid not null references public.profiles(id) on delete cascade,
  to_user    uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  body       text not null check (char_length(body) between 1 and 60)
);
create index if not exists pings_to_idx on public.pings (to_user, created_at desc);
create index if not exists pings_from_idx on public.pings (from_user, created_at desc);

create table if not exists public.push_subscriptions (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  endpoint   text not null unique check (char_length(endpoint) <= 1024),
  p256dh     text not null check (p256dh ~ '^[A-Za-z0-9_-]{80,100}$'),
  auth       text not null check (auth ~ '^[A-Za-z0-9_-]{16,32}$'),
  label      text check (label is null or char_length(label) <= 60),
  prefs      jsonb not null default '{"pings": true, "lfg": true, "alerts": true, "social": false}'::jsonb,
  created_at timestamptz not null default now(),
  last_ok_at timestamptz
);
create index if not exists push_subs_user_idx on public.push_subscriptions (user_id);

create table if not exists public.push_outbox (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  category   text not null check (category in ('pings', 'lfg', 'alerts', 'social', 'test')),
  title      text not null,
  body       text,
  url        text,
  tag        text,
  ttl        integer not null default 3600,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create index if not exists push_outbox_pending_idx on public.push_outbox (created_at) where sent_at is null;

alter table public.pings              enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.push_outbox        enable row level security;
revoke all on public.pings, public.push_subscriptions, public.push_outbox from anon, authenticated, public;
grant select on public.pings to authenticated;
grant all on public.pings, public.push_subscriptions, public.push_outbox to service_role;

-- On ne voit que les pings qu'on a envoyés ou reçus. Abonnements et file : aucune policy (fonctions uniquement).
drop policy if exists pings_select on public.pings;
create policy pings_select on public.pings for select to authenticated
  using (public.is_active_user() and (from_user = (select auth.uid()) or to_user = (select auth.uid())));

create or replace function public.display_name_of(p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(display_name, split_part(email, '@', 1)) from public.profiles where id = p_user
$$;

create or replace function public.clean_text(p text, p_max int)
returns text language sql immutable set search_path = '' as $$
  select nullif(left(regexp_replace(trim(coalesce(p, '')), '[\x00-\x1f\x7f​-‏‪-‮⁦-⁩]', '', 'g'), p_max), '')
$$;

-- -----------------------------------------------------------------------------
--  Envoi d'un ping
-- -----------------------------------------------------------------------------

create or replace function public.send_ping(p_to uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_body text; v_to public.profiles%rowtype; v_name text;
  v_pcs int; v_phones int;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_to is null or p_to = v_me then raise exception 'destinataire invalide' using errcode = '22023'; end if;
  select * into v_to from public.profiles where id = p_to and not disabled;
  if not found then raise exception 'destinataire invalide' using errcode = '22023'; end if;
  if not v_to.pings_enabled or coalesce(v_to.pings_paused_until > now(), false) then
    raise exception '% a coupé les pings pour le moment', coalesce(v_to.display_name, split_part(v_to.email, '@', 1)) using errcode = 'P0001';
  end if;
  v_body := public.clean_text(p_body, 60);
  if v_body is null then raise exception 'message vide' using errcode = '22023'; end if;

  -- Anti-spam : 6 pings par minute au total, 1 toutes les 10 s et 20 par heure vers la même personne.
  if (select count(*) from public.pings where from_user = v_me and created_at > now() - interval '1 minute') >= 6
     or exists (select 1 from public.pings where from_user = v_me and to_user = p_to and created_at > now() - interval '10 seconds')
     or (select count(*) from public.pings where from_user = v_me and to_user = p_to and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'doucement : trop de pings, réessaie dans quelques secondes' using errcode = '54000';
  end if;

  insert into public.pings (from_user, to_user, body) values (v_me, p_to, v_body);
  v_name := public.display_name_of(v_me);
  insert into public.push_outbox (user_id, category, title, body, url, tag, ttl)
  values (p_to, 'pings', '📣 ' || v_name, v_body, '#/', 'ping-' || v_me::text, 300);

  select count(*) into v_pcs from public.agents a
   where a.owner_id = p_to and not a.revoked and a.last_seen > now() - interval '60 seconds'
     and coalesce((a.last_data -> 'features' ->> 'overlay_clients')::int, 0) > 0;
  select count(*) into v_phones from public.push_subscriptions s
   where s.user_id = p_to and coalesce((s.prefs ->> 'pings')::boolean, true);
  return jsonb_build_object('pcs', v_pcs, 'devices', v_phones);
end $$;

create or replace function public.set_my_pings(p_enabled boolean, p_pause_minutes int default 0)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.profiles
     set pings_enabled = coalesce(p_enabled, true),
         pings_paused_until = case when coalesce(p_pause_minutes, 0) > 0
                                   then now() + make_interval(mins => least(p_pause_minutes, 24 * 60)) end
   where id = (select auth.uid());
end $$;

create or replace function public.my_ping_settings()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_build_object('enabled', pings_enabled,
                            'paused_until', case when pings_paused_until > now() then pings_paused_until end)
    into v from public.profiles where id = (select auth.uid());
  return v;
end $$;

-- -----------------------------------------------------------------------------
--  Abonnements push (un par appareil)
-- -----------------------------------------------------------------------------

create or replace function public.valid_push_endpoint(p text)
returns boolean language sql immutable set search_path = '' as $$
  select char_length(p) <= 1024
     and p ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[A-Za-z0-9/_:.%=+~-]+$'
$$;

create or replace function public.sanitize_push_prefs(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'pings',  coalesce((p ->> 'pings')::boolean, true),
    'lfg',    coalesce((p ->> 'lfg')::boolean, true),
    'alerts', coalesce((p ->> 'alerts')::boolean, true),
    'social', coalesce((p ->> 'social')::boolean, false))
$$;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_label text, p_prefs jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := (select auth.uid());
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not public.valid_push_endpoint(p_endpoint) then raise exception 'service push non reconnu' using errcode = '22023'; end if;
  if (select count(*) from public.push_subscriptions where user_id = v_me and endpoint <> p_endpoint) >= 10 then
    raise exception '10 appareils maximum' using errcode = '54000';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, label, prefs)
  values (v_me, p_endpoint, p_p256dh, p_auth, public.clean_text(p_label, 60), public.sanitize_push_prefs(coalesce(p_prefs, '{}'::jsonb)))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        label = excluded.label, prefs = excluded.prefs;
end $$;

create or replace function public.delete_push_subscription(p_endpoint text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = (select auth.uid());
end $$;

create or replace function public.my_push_devices()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', endpoint, 'label', label, 'prefs', prefs,
                                               'created_at', created_at, 'last_ok_at', last_ok_at) order by created_at), '[]'::jsonb)
    into v from public.push_subscriptions where user_id = (select auth.uid());
  return v;
end $$;

-- -----------------------------------------------------------------------------
--  File d'envoi : déclenchement de l'Edge Function
-- -----------------------------------------------------------------------------

-- Appelle l'Edge Function (si configurée) : une requête par instruction, pas par ligne.
create or replace function public.push_kick()
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text; v_key text; v_secret text;
begin
  select value #>> '{}' into v_url from public.settings where key = 'push_function_url';
  select value #>> '{}' into v_key from public.settings where key = 'push_anon_key';
  select value #>> '{}' into v_secret from public.settings where key = 'push_secret';
  if v_url is null or v_secret is null or to_regproc('net.http_post') is null then return; end if;
  if not exists (select 1 from public.push_outbox where sent_at is null and created_at > now() - interval '1 hour') then return; end if;
  begin
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 20000)'
      using v_url, '{}'::jsonb,
            jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret,
                               'Authorization', 'Bearer ' || coalesce(v_key, ''), 'apikey', coalesce(v_key, ''));
  exception when others then null;   -- ne jamais bloquer l'action d'origine
  end;
end $$;

create or replace function public.push_outbox_kick()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.push_kick();
  return null;
end $$;

drop trigger if exists push_outbox_kick on public.push_outbox;
create trigger push_outbox_kick after insert on public.push_outbox
  for each statement execute function public.push_outbox_kick();

-- Utilisé par l'Edge Function (clé service + secret partagé) : réserve un lot à envoyer.
create or replace function public.push_claim(p_secret text, p_limit int default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if p_secret is null or p_secret is distinct from (select value #>> '{}' from public.settings where key = 'push_secret') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  with picked as (
    update public.push_outbox o set sent_at = now()
     where o.id in (select id from public.push_outbox
                     where sent_at is null and created_at > now() - interval '1 hour'
                     order by id limit least(greatest(coalesce(p_limit, 100), 1), 500)
                     for update skip locked)
    returning o.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'title', m.title, 'body', m.body, 'url', m.url, 'tag', m.tag, 'ttl', m.ttl,
           'urgency', case when m.category in ('pings', 'lfg', 'test') then 'high' else 'normal' end,
           'subs', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
                      from public.push_subscriptions s
                     where s.user_id = m.user_id
                       and (m.category = 'test' or coalesce((s.prefs ->> m.category)::boolean, m.category <> 'social'))))), '[]'::jsonb)
    into v from picked m;
  return v;
end $$;

-- Compte rendu de l'Edge Function : appareils joignables / abonnements expirés à supprimer.
create or replace function public.push_report(p_secret text, p_ok bigint[], p_gone bigint[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_secret is null or p_secret is distinct from (select value #>> '{}' from public.settings where key = 'push_secret') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.push_subscriptions set last_ok_at = now() where id = any(coalesce(p_ok, '{}'));
  delete from public.push_subscriptions where id = any(coalesce(p_gone, '{}'));
end $$;

-- -----------------------------------------------------------------------------
--  Ce qui déclenche une notification
-- -----------------------------------------------------------------------------

-- « Qui est chaud ? » : tout le monde sauf l'auteur.
create or replace function public.push_on_lfg()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_name text := public.display_name_of(new.created_by);
begin
  insert into public.push_outbox (user_id, category, title, body, url, tag, ttl)
  select p.id, 'lfg', '🎮 ' || v_name || ' est chaud pour ' || coalesce(new.game_name, 'une game') || ' !',
         coalesce(new.message, 'Réponds sur le QG : prêt, dans 10 min ou pas ce soir.'), '#/', 'lfg-' || new.id, 3600
    from public.profiles p where not p.disabled and p.id <> new.created_by;
  return null;
end $$;
drop trigger if exists push_on_lfg on public.lfg_calls;
create trigger push_on_lfg after insert on public.lfg_calls for each row execute function public.push_on_lfg();

-- Alertes importantes d'un PC : à son propriétaire.
create or replace function public.push_on_alert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_name text;
begin
  if new.agent_id is null then return null; end if;
  if not (new.severity = 'critical' or new.kind in ('crash', 'offline', 'disk_space')) then return null; end if;
  select owner_id, name into v_owner, v_name from public.agents where id = new.agent_id;
  if v_owner is null then return null; end if;
  insert into public.push_outbox (user_id, category, title, body, url, tag, ttl)
  values (v_owner, 'alerts', '⚠️ ' || v_name || ' — ' || left(new.title, 120), left(new.message, 200), '#/alerts', 'alert-' || new.agent_id || '-' || new.kind, 21600);
  return null;
end $$;
drop trigger if exists push_on_alert on public.alerts;
create trigger push_on_alert after insert on public.alerts for each row execute function public.push_on_alert();

-- Défis, récap hebdo (tout le monde) et badges (la personne concernée).
create or replace function public.push_on_message()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind in ('challenge', 'recap') then
    insert into public.push_outbox (user_id, category, title, body, url, tag, ttl)
    select p.id, 'social', case new.kind when 'challenge' then '🏁 Nouveau défi' else '📊 Récap de la semaine' end,
           left(new.body, 200), case new.kind when 'challenge' then '#/ranking' else '#/chat' end, 'msg-' || new.kind, 86400
      from public.profiles p where not p.disabled and p.id is distinct from new.user_id;
  elsif new.kind = 'badge' and new.user_id is not null then
    insert into public.push_outbox (user_id, category, title, body, url, tag, ttl)
    values (new.user_id, 'social', '🏅 Nouveau badge débloqué !', 'Va voir ton profil.', '#/me', 'badge', 86400);
  end if;
  return null;
end $$;
drop trigger if exists push_on_message on public.messages;
create trigger push_on_message after insert on public.messages for each row execute function public.push_on_message();

-- -----------------------------------------------------------------------------
--  Administration
-- -----------------------------------------------------------------------------

-- Active l'envoi : URL de l'Edge Function + clé publique (anon) ; génère le secret partagé.
create or replace function public.admin_setup_push(p_function_url text, p_anon_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  if p_function_url !~ '^https://[a-z0-9-]+\.supabase\.co/functions/v1/push$' then
    raise exception 'URL de fonction invalide' using errcode = '22023';
  end if;
  if p_anon_key is null or char_length(p_anon_key) > 1024 or p_anon_key ~ '\s' then
    raise exception 'clé invalide' using errcode = '22023';
  end if;
  insert into public.settings values ('push_function_url', to_jsonb(p_function_url))
    on conflict (key) do update set value = excluded.value;
  insert into public.settings values ('push_anon_key', to_jsonb(p_anon_key))
    on conflict (key) do update set value = excluded.value;
  insert into public.settings values ('push_secret', to_jsonb(encode(extensions.gen_random_bytes(32), 'hex')))
    on conflict (key) do nothing;
  perform public.audit('settings.push', jsonb_build_object('url', p_function_url));
end $$;

create or replace function public.admin_push_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.assert_admin();
  return jsonb_build_object(
    'configured', exists (select 1 from public.settings where key = 'push_function_url'),
    'pg_net', to_regproc('net.http_post') is not null,
    'devices', (select count(*) from public.push_subscriptions),
    'users', (select count(distinct user_id) from public.push_subscriptions),
    'pending', (select count(*) from public.push_outbox where sent_at is null and created_at > now() - interval '1 hour'),
    'sent_24h', (select count(*) from public.push_outbox where sent_at > now() - interval '24 hours'));
end $$;

-- Notification de test vers SES appareils (n'importe quel utilisateur, limité).
create or replace function public.test_my_push()
returns int language plpgsql security definer set search_path = '' as $$
declare v_me uuid := (select auth.uid()); v_n int;
begin
  if not public.is_active_user() then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.push_outbox where user_id = v_me and category = 'test' and created_at > now() - interval '15 seconds') then
    raise exception 'patiente quelques secondes' using errcode = '54000';
  end if;
  select count(*) into v_n from public.push_subscriptions where user_id = v_me;
  insert into public.push_outbox (user_id, category, title, body, url, tag, ttl)
  values (v_me, 'test', '✅ Notifications activées', 'PC Monitor peut te prévenir sur cet appareil.', '#/me', 'test', 300);
  return v_n;
end $$;

-- Secours : vide la file chaque minute si un appel direct a échoué.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('pcm-push', '* * * * *', 'select public.push_kick()');
    perform cron.schedule('pcm-push-purge', '23 4 * * *',
      $q$delete from public.push_outbox where created_at < now() - interval '7 days'; delete from public.pings where created_at < now() - interval '30 days'$q$);
  end if;
exception when others then raise notice 'pg_cron indisponible : envoi push uniquement immédiat';
end $$;

-- -----------------------------------------------------------------------------
--  Agent : les pings arrivent dans l'overlay en jeu
-- -----------------------------------------------------------------------------

create or replace function public.agent_sync(p_token text, p_since timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_agent uuid; v_owner uuid; v_policy jsonb; v_cmds jsonb; v_notify jsonb; v_pings jsonb; v_from timestamptz;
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
  v_from := greatest(coalesce(p_since, now() - interval '1 minute'), now() - interval '10 minutes');

  -- Notifications pour le propriétaire du PC : appels « qui est chaud ? » récents.
  select coalesce(jsonb_agg(jsonb_build_object(
           'title', coalesce(p.display_name, split_part(p.email, '@', 1)) || ' est chaud pour une game !',
           'body', coalesce(c.game_name, 'N''importe quel jeu') || coalesce(' — ' || c.message, ''))), '[]'::jsonb)
    into v_notify
  from public.lfg_calls c join public.profiles p on p.id = c.created_by
  where c.created_at > v_from and c.expires_at > now() and c.created_by is distinct from v_owner;

  -- Pings reçus par le propriétaire (2 min maximum : au-delà, ils n'ont plus de sens en jeu).
  select coalesce(jsonb_agg(jsonb_build_object(
           'type', 'ping', 'title', coalesce(p.display_name, split_part(p.email, '@', 1)),
           'body', g.body, 'color', p.color, 'avatar', p.avatar) order by g.id), '[]'::jsonb)
    into v_pings
  from (select * from public.pings
         where to_user = v_owner and created_at > greatest(v_from, now() - interval '2 minutes')
         order by id desc limit 5) g
  join public.profiles p on p.id = g.from_user;

  return jsonb_build_object(
    'policy', public.sanitize_policy(coalesce(v_policy, '{}'::jsonb)),
    'commands', v_cmds, 'notify', v_notify || v_pings, 'server_time', now());
end $$;

-- -----------------------------------------------------------------------------
--  Droits
-- -----------------------------------------------------------------------------

revoke execute on function public.display_name_of(uuid), public.clean_text(text, int), public.send_ping(uuid, text),
  public.set_my_pings(boolean, int), public.my_ping_settings(), public.valid_push_endpoint(text), public.sanitize_push_prefs(jsonb),
  public.save_push_subscription(text, text, text, text, jsonb), public.delete_push_subscription(text), public.my_push_devices(),
  public.push_kick(), public.push_outbox_kick(), public.push_claim(text, int), public.push_report(text, bigint[], bigint[]),
  public.push_on_lfg(), public.push_on_alert(), public.push_on_message(),
  public.admin_setup_push(text, text), public.admin_push_status(), public.test_my_push()
from public, anon, authenticated;

grant execute on function public.send_ping(uuid, text), public.set_my_pings(boolean, int), public.my_ping_settings(),
  public.save_push_subscription(text, text, text, text, jsonb), public.delete_push_subscription(text), public.my_push_devices(),
  public.admin_setup_push(text, text), public.admin_push_status(), public.test_my_push()
to authenticated;

grant execute on function public.push_claim(text, int), public.push_report(text, bigint[], bigint[]) to service_role;
grant execute on function public.agent_sync(text, timestamptz) to anon;
