-- PDFs são opcionais. Imagens continuam limitadas a 8 MiB depois da preparação.
create or replace function public.valid_portfolio_documents(project_id uuid, documents jsonb)
returns boolean language plpgsql immutable security invoker set search_path = '' as $$
declare item jsonb; paths text[] := array[]::text[];
begin
  if jsonb_typeof(documents) is distinct from 'array' then return false; end if;
  if jsonb_array_length(documents) > 5 then return false; end if;
  for item in select value from jsonb_array_elements(documents) loop
    if jsonb_typeof(item) <> 'object'
      or jsonb_typeof(item->'path') is distinct from 'string'
      or coalesce(item->>'path', '') !~ ('^' || project_id::text || '/[a-zA-Z0-9_.-]+\.pdf$')
      or length(item->>'path') > 512 or position('..' in (item->>'path')) > 0
      or (item->>'path') = any(paths)
      or jsonb_typeof(item->'name') is distinct from 'string'
      or length(trim(item->>'name')) not between 1 and 200
      or jsonb_typeof(item->'size') is distinct from 'number'
      or coalesce(item->>'size', '') !~ '^[0-9]{1,8}$'
      or (item - array['path','name','size']) <> '{}'::jsonb then return false; end if;
    if (item->>'size')::bigint not between 8 and 41943040 then return false; end if;
    paths := array_append(paths, item->>'path');
  end loop;
  return true;
end;
$$;
revoke all on function public.valid_portfolio_documents(uuid,jsonb) from public;
grant execute on function public.valid_portfolio_documents(uuid,jsonb) to anon, authenticated, service_role;

alter table public.projects add column if not exists documents jsonb not null default '[]'::jsonb;
alter table public.projects drop constraint if exists projects_documents_valid;
alter table public.projects add constraint projects_documents_valid check (public.valid_portfolio_documents(id, documents));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('portfolio-documents', 'portfolio-documents', false, 41943040, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Read published portfolio PDFs" on storage.objects;
create policy "Read published portfolio PDFs" on storage.objects
  for select to anon, authenticated using (
    bucket_id = 'portfolio-documents' and (
      private.is_portfolio_admin() or exists (
        select 1 from public.projects p where p.status = 'published'
        and p.id::text = split_part(name, '/', 1)
        and p.documents @> jsonb_build_array(jsonb_build_object('path', name))
      )
    )
  );
drop policy if exists "Admins upload portfolio PDFs" on storage.objects;
create policy "Admins upload portfolio PDFs" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'portfolio-documents' and private.is_portfolio_admin()
    and name ~ '^[0-9a-f-]{36}/[a-zA-Z0-9_.-]+\.pdf$' and position('..' in name) = 0
  );
drop policy if exists "Admins update portfolio PDFs" on storage.objects;
create policy "Admins update portfolio PDFs" on storage.objects
  for update to authenticated using (bucket_id = 'portfolio-documents' and private.is_portfolio_admin())
  with check (bucket_id = 'portfolio-documents' and private.is_portfolio_admin() and name ~ '^[0-9a-f-]{36}/[a-zA-Z0-9_.-]+\.pdf$' and position('..' in name) = 0);
drop policy if exists "Admins delete portfolio PDFs" on storage.objects;
create policy "Admins delete portfolio PDFs" on storage.objects
  for delete to authenticated using (bucket_id = 'portfolio-documents' and private.is_portfolio_admin());
