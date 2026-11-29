-- Chapter 3: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  email text,
  full_name text,
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now()
);

-- Every row-level rule below filters on org_id, so index it.
create index on profiles (org_id);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare new_org uuid;
begin
  insert into public.organizations (name)
  values (coalesce(new.raw_user_meta_data->>'company', split_part(new.email, '@', 1)))
  returning id into new_org;

  insert into public.profiles (id, org_id, role, email, full_name)
  values (new.id, new_org, 'admin', new.email, new.raw_user_meta_data->>'full_name');
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.get_user_org_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select org_id from public.profiles where id = auth.uid()
$$;

create or replace function public.get_user_role()
returns text language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid()
$$;

alter table organizations enable row level security;
alter table profiles enable row level security;

-- Everyone sees their own organization and their own teammates.
create policy "Members read their organization" on organizations
  for select using (id = public.get_user_org_id());

create policy "Members read their teammates" on profiles
  for select using (org_id = public.get_user_org_id());

-- Only admins may change organization details, and only their own.
create policy "Admins update their organization" on organizations
  for update
  using (id = public.get_user_org_id() and public.get_user_role() = 'admin')
  with check (id = public.get_user_org_id());

grant usage on schema public to authenticated, service_role;

-- Your server code (secret key) gets full access.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Signed-in users get only what the policies above describe.
grant select on organizations, profiles to authenticated;
grant update (name) on organizations to authenticated;
grant execute on function public.get_user_org_id(), public.get_user_role() to authenticated;

select tablename
from pg_tables
where schemaname = 'public' and not rowsecurity;
