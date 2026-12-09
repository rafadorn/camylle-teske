-- Replace the unprovisioned database HTTP prototype. GitHub credentials live
-- only in Edge Function secrets; this table holds bounded request metadata.
do $$ begin
  if to_regclass('private.portfolio_publication_dispatch') is not null then
    if exists(select 1 from net.http_request_queue) then
      raise exception 'Pending transport requests must be reviewed before replacement';
    end if;
    drop trigger if exists portfolio_request_publication on public.projects;
    drop function if exists public.request_portfolio_publication();
    drop function if exists public.portfolio_publication_state();
    drop function if exists private.enqueue_portfolio_publication();
    drop function if exists private.request_portfolio_publication();
    drop function if exists private.portfolio_publication_state();
    drop table private.portfolio_publication_dispatch;
    -- pg_net was created by the preceding migration and has no pending work.
    drop extension pg_net;
  end if;
end $$;

create table private.portfolio_publication_requests (
  singleton boolean primary key default true check(singleton),
  source_version text,
  request_id uuid,
  requested_at timestamptz,
  phase text not null default 'ready' check(phase in ('ready','requesting','requested','failed')),
  budget_day date,
  requests_today integer not null default 0 check(requests_today >= 0)
);
insert into private.portfolio_publication_requests(singleton) values(true);
alter table private.portfolio_publication_requests enable row level security;
revoke all on private.portfolio_publication_requests from public,anon,authenticated;

create function private.portfolio_publication_control(p_action text,p_version text,p_request_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  state private.portfolio_publication_requests%rowtype;
  day date := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  request uuid;
  phase text;
begin
  if not private.is_portfolio_admin() then
    raise insufficient_privilege using message = 'Only portfolio admins can control publication';
  end if;
  if p_action not in ('status','claim','complete','fail') or p_action is null then
    raise invalid_parameter_value using message = 'Invalid publication action';
  end if;
  select * into strict state from private.portfolio_publication_requests where singleton for update;
  if p_action='status' then
    phase := case when state.phase='requesting' and state.requested_at < pg_catalog.now()-interval '30 seconds' then 'unconfirmed'
      when state.phase='requested' and state.requested_at < pg_catalog.now()-interval '5 minutes' then 'unconfirmed'
      when state.budget_day=day and state.requests_today >= 240 then 'rate_limited'
      else state.phase end;
    return jsonb_build_object('state',phase,'source_version',state.source_version,'requested_at',state.requested_at);
  end if;
  if p_version is null or p_version !~ '^[a-f0-9]{64}$' then
    raise invalid_parameter_value using message = 'Invalid publication version';
  end if;
  if p_action='claim' then
    if state.source_version=p_version and (
      (state.phase='requesting' and state.requested_at > pg_catalog.now()-interval '30 seconds') or
      (state.phase='requested' and state.requested_at > pg_catalog.now()-interval '5 minutes')) then
      return jsonb_build_object('claimed',false,'state',state.phase);
    end if;
    if state.budget_day=day and state.requests_today >= 240 then
      return jsonb_build_object('claimed',false,'state','rate_limited');
    end if;
    request := pg_catalog.gen_random_uuid();
    update private.portfolio_publication_requests set source_version=p_version,
      request_id=request,requested_at=pg_catalog.clock_timestamp(),phase='requesting',
      budget_day=day,requests_today=case when state.budget_day=day then state.requests_today+1 else 1 end where singleton;
    return jsonb_build_object('claimed',true,'request_id',request,'state','requesting');
  end if;
  if p_request_id is not null and state.request_id=p_request_id and state.source_version=p_version then
    update private.portfolio_publication_requests set phase=case when p_action='complete' then 'requested' else 'failed' end where singleton;
    return jsonb_build_object('updated',true);
  end if;
  return jsonb_build_object('updated',false);
end;
$$;
revoke all on function private.portfolio_publication_control(text,text,uuid) from public,anon;
grant execute on function private.portfolio_publication_control(text,text,uuid) to authenticated;

create function public.portfolio_publication_control(p_action text,p_version text default null,p_request_id uuid default null)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.portfolio_publication_control(p_action,p_version,p_request_id);
$$;
revoke all on function public.portfolio_publication_control(text,text,uuid) from public,anon;
grant execute on function public.portfolio_publication_control(text,text,uuid) to authenticated;
