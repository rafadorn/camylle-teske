-- A publication request contains only {ref:main}; no portfolio or account data
-- leaves Postgres. The repository credential is provisioned separately in Vault.
create extension if not exists pg_net;
-- pg_net's temporary queue holds Authorization headers until delivery.
revoke all on net.http_request_queue, net._http_response from public, anon, authenticated;

create table private.portfolio_publication_dispatch (
  singleton boolean primary key default true check (singleton),
  transaction_key text,
  request_id bigint,
  requested_at timestamptz,
  budget_day date,
  requests_today integer not null default 0 check (requests_today >= 0),
  last_error text check (last_error in ('setup_required','rate_limited','dispatch_failed'))
);
insert into private.portfolio_publication_dispatch(singleton) values (true);
alter table private.portfolio_publication_dispatch enable row level security;
revoke all on private.portfolio_publication_dispatch from public, anon, authenticated;

create function private.request_portfolio_publication()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  state private.portfolio_publication_dispatch%rowtype;
  credential text;
  request bigint;
  day date := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  transaction text;
begin
  if not private.is_portfolio_admin() then
    raise insufficient_privilege using message = 'Only portfolio admins can request publication';
  end if;
  transaction := pg_catalog.pg_current_xact_id()::text;
  select * into strict state from private.portfolio_publication_dispatch where singleton for update;
  -- Layout/order updates can touch many rows in one transaction.
  if state.transaction_key = transaction and state.last_error is null and state.request_id is not null then
    return jsonb_build_object('requested',true);
  end if;
  begin
    select decrypted_secret into credential from vault.decrypted_secrets
      where name = 'camy_github_publish_token';
    if credential is null or credential !~ '^github_pat_[A-Za-z0-9_]{20,250}$' then
      update private.portfolio_publication_dispatch set last_error='setup_required' where singleton;
      return jsonb_build_object('requested',false,'reason','setup_required');
    end if;
    if state.budget_day = day and state.requests_today >= 240 then
      update private.portfolio_publication_dispatch set last_error='rate_limited' where singleton;
      return jsonb_build_object('requested',false,'reason','rate_limited');
    end if;
    select net.http_post(
      url := 'https://api.github.com/repos/rafadorn/camylle-teske/actions/workflows/pages.yml/dispatches',
      body := '{"ref":"main"}'::jsonb,
      headers := jsonb_build_object('Authorization','Bearer ' || credential,
        'Accept','application/vnd.github+json','Content-Type','application/json',
        'User-Agent','camy-portfolio-publication','X-GitHub-Api-Version','2022-11-28'),
      timeout_milliseconds := 5000
    ) into request;
    update private.portfolio_publication_dispatch set transaction_key=transaction,
      request_id=request, requested_at=pg_catalog.clock_timestamp(), budget_day=day,
      requests_today=case when state.budget_day = day then state.requests_today+1 else 1 end,
      last_error=null where singleton;
    return jsonb_build_object('requested',true);
  exception when others then
    -- An unavailable dispatcher must never undo a successfully saved project.
    -- Do not expose SQLERRM, HTTP headers, credentials or response bodies.
    update private.portfolio_publication_dispatch set last_error='dispatch_failed' where singleton;
    return jsonb_build_object('requested',false,'reason','dispatch_failed');
  end;
end;
$$;
revoke all on function private.request_portfolio_publication() from public, anon;
grant execute on function private.request_portfolio_publication() to authenticated;

create function private.enqueue_portfolio_publication()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if not private.is_portfolio_admin() then return null; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'published' then return null; end if;
  elsif tg_op = 'DELETE' then
    if old.status <> 'published' then return null; end if;
  else
    if old.status <> 'published' and new.status <> 'published' then return null; end if;
    if row(new.slug,new.title,new.category,new.description,new.position,new.status,
      new.cover_layout,new.cover_path,new.card_layout,new.media) is not distinct from
      row(old.slug,old.title,old.category,old.description,old.position,old.status,
      old.cover_layout,old.cover_path,old.card_layout,old.media) then return null; end if;
  end if;
  perform private.request_portfolio_publication();
  return null;
end;
$$;
revoke all on function private.enqueue_portfolio_publication() from public, anon, authenticated;
create trigger portfolio_request_publication after insert or update or delete on public.projects
  for each row execute function private.enqueue_portfolio_publication();

create function private.portfolio_publication_state()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  state private.portfolio_publication_dispatch%rowtype;
  configured boolean;
  response_code integer;
  response_failed boolean;
  phase text;
begin
  if not private.is_portfolio_admin() then
    raise insufficient_privilege using message = 'Only portfolio admins can inspect publication';
  end if;
  select exists(select 1 from vault.decrypted_secrets where name='camy_github_publish_token'
    and decrypted_secret ~ '^github_pat_[A-Za-z0-9_]{20,250}$') into configured;
  select * into strict state from private.portfolio_publication_dispatch where singleton;
  if state.request_id is not null then
    select status_code, coalesce(timed_out,false) or error_msg is not null
      into response_code,response_failed from net._http_response where id=state.request_id;
  end if;
  phase := case when not configured then 'setup_required'
    when state.last_error='rate_limited' and state.budget_day=(pg_catalog.now() at time zone 'America/Sao_Paulo')::date then 'rate_limited'
    when state.last_error='dispatch_failed' or response_failed or response_code >= 300 then 'failed'
    when state.request_id is null then 'ready'
    when response_code between 200 and 299 then 'requested'
    when state.requested_at < pg_catalog.now() - interval '1 minute' then 'unconfirmed'
    else 'requesting' end;
  return jsonb_build_object('configured',configured,'state',phase,
    'requested_at',state.requested_at,'http_status',response_code);
end;
$$;
revoke all on function private.portfolio_publication_state() from public, anon;
grant execute on function private.portfolio_publication_state() to authenticated;

create function public.request_portfolio_publication()
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.request_portfolio_publication();
$$;
revoke all on function public.request_portfolio_publication() from public, anon;
grant execute on function public.request_portfolio_publication() to authenticated;

create function public.portfolio_publication_state()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.portfolio_publication_state();
$$;
revoke all on function public.portfolio_publication_state() from public, anon;
grant execute on function public.portfolio_publication_state() to authenticated;
