-- Chapter 7: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

create table documents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  uploaded_by uuid references profiles(id) on delete set null,
  file_name text not null,
  file_path text not null,
  file_size_bytes integer,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'failed')),
  error_message text,
  processing_started_at timestamptz,
  created_at timestamptz not null default now()
);
create index on documents (org_id, created_at desc);

create table analyses (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null unique references documents(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  risk_score integer not null check (risk_score between 1 and 100),
  executive_summary text,
  flagged_clauses jsonb not null,   -- each item carries its own pushback script
  model text,                       -- which model produced it, for traceability
  created_at timestamptz not null default now()
);

create table usage_metrics (
  org_id uuid not null references organizations(id) on delete cascade,
  period_start date not null,       -- first day of the calendar month, UTC
  scans_used integer not null default 0,
  primary key (org_id, period_start)
);

create or replace function plan_scan_limit(tier text)
returns integer language sql immutable as $$
  select case tier
    when 'trial'   then 3
    when 'starter' then 25
    when 'pro'     then 100
    else 0                       -- 'free', 'unknown', anything unexpected
  end
$$;

create or replace function get_user_org_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select org_id from public.profiles where id = auth.uid()
$$;

alter table documents enable row level security;
alter table analyses enable row level security;
alter table usage_metrics enable row level security;

-- Documents: members may read, add and delete within their own organization.
create policy "Members read their documents" on documents
  for select using (org_id = get_user_org_id());

create policy "Members add documents to their org" on documents
  for insert with check (
    org_id = get_user_org_id()
    and uploaded_by = auth.uid()
    and file_path like org_id::text || '/%'
  );

create policy "Members delete their documents" on documents
  for delete using (org_id = get_user_org_id());

-- Analyses and usage: members read only. The server writes.
create policy "Members read their analyses" on analyses
  for select using (org_id = get_user_org_id());

create policy "Members read their usage" on usage_metrics
  for select using (org_id = get_user_org_id());

grant select, insert, delete on documents to authenticated;
grant select on analyses, usage_metrics to authenticated;

insert into storage.buckets (id, name, public)
values ('contracts', 'contracts', false)
on conflict do nothing;

create policy "Members upload to their org folder" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'contracts'
    and (storage.foldername(name))[1] = get_user_org_id()::text
  );

create policy "Members read their org files" on storage.objects
  for select to authenticated using (
    bucket_id = 'contracts'
    and (storage.foldername(name))[1] = get_user_org_id()::text
  );

create or replace function claim_scan(p_org_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_tier   text;
  v_limit  integer;
  v_used   integer;
  v_period date := date_trunc('month', now() at time zone 'utc')::date;
begin
  -- 1. Is there an active subscription? (same statuses as Chapter 5)
  select status, plan_tier into v_status, v_tier
  from public.subscriptions where org_id = p_org_id;

  if not found or v_status not in ('active', 'trialing', 'past_due') then
    return jsonb_build_object(
      'allowed', false,
      'code', 'payment_required',
      'reason', 'Your subscription is not active. Please choose a plan to continue.'
    );
  end if;

  v_limit := public.plan_scan_limit(v_tier);

  -- 2. Make sure this month's counter row exists.
  insert into public.usage_metrics (org_id, period_start, scans_used)
  values (p_org_id, v_period, 0)
  on conflict (org_id, period_start) do nothing;

  -- 3. Check the limit and increment in ONE statement.
  update public.usage_metrics
  set scans_used = scans_used + 1
  where org_id = p_org_id
    and period_start = v_period
    and scans_used < v_limit
  returning scans_used into v_used;

  if v_used is null then
    return jsonb_build_object(
      'allowed', false,
      'code', 'upgrade_required',
      'reason', format('You have used all %s analyses for this month.', v_limit),
      'used', v_limit,
      'limit', v_limit
    );
  end if;

  return jsonb_build_object('allowed', true, 'used', v_used, 'limit', v_limit);
end;
$$;

-- The refund for a failed analysis.
create or replace function release_scan(p_org_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.usage_metrics
  set scans_used = greatest(scans_used - 1, 0)
  where org_id = p_org_id
    and period_start = date_trunc('month', now() at time zone 'utc')::date;
$$;

-- Critical: only the server may call these.
revoke execute on function claim_scan(uuid), release_scan(uuid)
  from public, anon, authenticated;
grant execute on function claim_scan(uuid), release_scan(uuid) to service_role;

create or replace function create_trial_subscription()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.subscriptions (org_id) values (new.id)
  on conflict (org_id) do nothing;
  return new;
end;
$$;

create trigger on_org_created
  after insert on organizations
  for each row execute function create_trial_subscription();
