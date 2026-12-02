-- =============================================================================
--  PC Monitor — 0010 : journal en direct de l'agent
--  À exécuter après 0009_ai_estimate.sql (SQL Editor de Supabase → Run). Rejouable.
--
--  L'agent (v2.7+) envoie ses messages (démarrage, commandes, mise à jour, erreurs) toutes
--  les ~2 s. Seuls le propriétaire du PC et l'admin les voient. Conservés 7 jours.
-- =============================================================================

create table if not exists public.agent_logs (
  id       bigint generated always as identity primary key,
  agent_id uuid not null references public.agents(id) on delete cascade,
  ts       timestamptz not null default now(),
  at       timestamptz not null default now(),
  level    text not null default 'info' check (level in ('info', 'warn', 'error')),
  msg      text not null check (char_length(msg) between 1 and 400)
);
create index if not exists agent_logs_agent_idx on public.agent_logs (agent_id, id desc);

alter table public.agent_logs enable row level security;
revoke all on public.agent_logs from anon, authenticated, public;
grant select on public.agent_logs to authenticated;
grant all on public.agent_logs to service_role;
drop policy if exists agent_logs_select on public.agent_logs;
create policy agent_logs_select on public.agent_logs for select to authenticated
  using (public.can_control_agent(agent_id));

create or replace function public.agent_log(p_token text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_agent uuid; v_n int;
begin
  v_agent := public.agent_from_token(p_token);
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) > 50 or pg_column_size(p_lines) > 65536 then
    raise exception 'payload rejected' using errcode = '22023';
  end if;
  if (select count(*) from public.agent_logs where agent_id = v_agent and ts > now() - interval '1 minute') >= 300 then
    raise exception 'rate limited' using errcode = '54000';
  end if;
  insert into public.agent_logs (agent_id, at, level, msg)
  select v_agent,
         case when (l ->> 'at') ~ '^\d{4}-\d{2}-\d{2}T' and (l ->> 'at')::timestamptz between now() - interval '1 day' and now() + interval '5 minutes'
              then (l ->> 'at')::timestamptz else now() end,
         case when l ->> 'level' in ('info', 'warn', 'error') then l ->> 'level' else 'info' end,
         public.clean_text(l ->> 'msg', 400)
    from jsonb_array_elements(p_lines) l
   where jsonb_typeof(l) = 'object' and public.clean_text(l ->> 'msg', 400) is not null;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'n', v_n);
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('pcm-logs-purge', '41 4 * * *', $q$delete from public.agent_logs where ts < now() - interval '7 days'$q$);
  end if;
exception when others then null;
end $$;

revoke execute on function public.agent_log(text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_log(text, jsonb) to anon;
