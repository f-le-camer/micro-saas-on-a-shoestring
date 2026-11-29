-- Chapter 11: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

alter table subscriptions add column retention_offer_used boolean not null default false;

create table activity_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations(id) on delete cascade,
  user_id uuid references profiles(id) on delete set null,
  kind text not null
    check (kind in ('analysis_completed', 'report_viewed', 'pushback_copied')),
  created_at timestamptz not null default now()
);
create index on activity_events (org_id, created_at desc);
create index on activity_events (org_id, kind);

alter table activity_events enable row level security;

create policy "Members read their events" on activity_events
  for select using (org_id = get_user_org_id());

-- Members may log only interface events, and only as themselves.
-- The server logs analysis_completed.
create policy "Members log interface events" on activity_events
  for insert with check (
    org_id = get_user_org_id()
    and user_id = auth.uid()
    and kind in ('report_viewed', 'pushback_copied')
  );

grant select, insert on activity_events to authenticated;

create view org_health with (security_invoker = true) as
select
  o.id as org_id,
  o.name,
  o.created_at as signed_up_at,
  s.status,
  s.plan_tier,
  max(e.created_at) as last_activity_at,
  count(*) filter (where e.kind = 'analysis_completed'
                   and e.created_at > now() - interval '30 days') as analyses_30d,
  count(*) filter (where e.kind = 'pushback_copied'
                   and e.created_at > now() - interval '30 days') as scripts_copied_30d,
  coalesce(bool_or(e.kind = 'analysis_completed'), false) as ever_activated
from organizations o
left join subscriptions s on s.org_id = o.id
left join activity_events e on e.org_id = o.id
group by o.id, o.name, o.created_at, s.status, s.plan_tier;

-- Only you, in the SQL editor or the server, should read it.
revoke all on org_health from anon, authenticated;

select name, plan_tier, last_activity_at, analyses_30d
from org_health
where status = 'active' and analyses_30d = 0
order by last_activity_at nulls first;

alter table subscriptions add column past_due_since timestamptz;

create or replace function track_past_due()
returns trigger language plpgsql as $$
begin
  if new.status = 'past_due' and old.status is distinct from 'past_due' then
    new.past_due_since := now();
  elsif new.status <> 'past_due' then
    new.past_due_since := null;     -- recovered, or moved to another status
  end if;
  return new;
end;
$$;

create trigger subscriptions_track_past_due
  before update on subscriptions
  for each row execute function track_past_due();

create table email_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  kind text not null,
  ref text not null default '',     -- distinguishes one episode from the next
  sent_at timestamptz not null default now(),
  unique (org_id, kind, ref)
);
alter table email_log enable row level security;   -- no policies: server only

create or replace function lifecycle_candidates()
returns table (org_id uuid, email text, first_name text, kind text, ref text)
language sql stable security definer set search_path = '' as $$
  with admins as (
    select distinct on (p.org_id)
           p.org_id, p.email,
           split_part(coalesce(p.full_name, ''), ' ', 1) as first_name
    from public.profiles p
    where p.role = 'admin'
    order by p.org_id, p.created_at
  )
  -- 1. Signed up 2 to 14 days ago and never completed an analysis.
  select o.id, a.email, a.first_name, 'activation_nudge', ''
  from public.organizations o
  join admins a on a.org_id = o.id
  where o.created_at between now() - interval '14 days' and now() - interval '48 hours'
    and not exists (select 1 from public.activity_events e
                    where e.org_id = o.id and e.kind = 'analysis_completed')

  union all

  -- 2. Failed payments: the most advanced email that applies today.
  select s.org_id, a.email, a.first_name,
         case when s.past_due_since <= now() - interval '12 days' then 'dunning_3'
              when s.past_due_since <= now() - interval '5 days'  then 'dunning_2'
              else 'dunning_1' end,
         s.past_due_since::date::text
  from public.subscriptions s
  join admins a on a.org_id = s.org_id
  where s.status = 'past_due' and s.past_due_since is not null

  union all

  -- 3. Paying, but no activity for 21 days (at most one email a month).
  select s.org_id, a.email, a.first_name, 'quiet_21d', to_char(now(), 'YYYY-MM')
  from public.subscriptions s
  join public.organizations o on o.id = s.org_id
  join admins a on a.org_id = s.org_id
  where s.status = 'active'
    and o.created_at < now() - interval '21 days'
    and not exists (select 1 from public.activity_events e
                    where e.org_id = s.org_id
                      and e.created_at > now() - interval '21 days')
$$;

revoke execute on function lifecycle_candidates() from public, anon, authenticated;
grant execute on function lifecycle_candidates() to service_role;

select cron.schedule('lifecycle-emails-daily', '0 16 * * *', $$
  select net.http_post(
    url := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/lifecycle-emails',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body := '{}'::jsonb
  );
$$);

create table subscription_changes (
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations(id) on delete cascade,
  from_status text,
  to_status text not null,
  plan_tier text,
  created_at timestamptz not null default now()
);
alter table subscription_changes enable row level security;   -- no policies: server only

create or replace function log_subscription_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.subscription_changes (org_id, from_status, to_status, plan_tier)
    values (new.org_id,
            case when tg_op = 'UPDATE' then old.status end,
            new.status,
            new.plan_tier);
  end if;
  return new;
end;
$$;

create trigger subscriptions_log_change
  after insert or update on subscriptions
  for each row execute function log_subscription_change();

with bounds as (
  select date_trunc('month', now()) - interval '1 month' as start_m,
         date_trunc('month', now())                      as end_m
),
start_customers as (
  select count(*) as n from (
    select distinct on (c.org_id) c.org_id, c.to_status
    from public.subscription_changes c, bounds b
    where c.created_at < b.start_m
    order by c.org_id, c.created_at desc
  ) last_status
  where to_status in ('active', 'past_due')
),
lost as (
  select
    count(*) filter (where c.from_status in ('past_due', 'unpaid'))     as involuntary,
    count(*) filter (where c.from_status is distinct from 'past_due'
                       and c.from_status is distinct from 'unpaid')      as voluntary
  from public.subscription_changes c, bounds b
  where c.to_status = 'canceled'
    and c.created_at >= b.start_m and c.created_at < b.end_m
)
select s.n as customers_at_start,
       l.involuntary,
       l.voluntary,
       round(100.0 * (l.involuntary + l.voluntary) / nullif(s.n, 0), 1) as churn_pct
from start_customers s, lost l;
