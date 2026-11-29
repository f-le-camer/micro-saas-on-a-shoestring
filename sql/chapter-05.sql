-- Chapter 5: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null unique references organizations(id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text unique,
  plan_tier text not null default 'trial',     -- 'trial', 'starter', 'pro', 'free'
  status text not null default 'trialing',     -- Stripe's own status values
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

create index on subscriptions (stripe_customer_id);

alter table subscriptions enable row level security;

-- Members may read their organization's subscription.
create policy "Members read their subscription"
on subscriptions for select
using (org_id = get_user_org_id());

-- No insert, update or delete policies: only the webhook
-- (running with the service role) is allowed to write.

grant select on subscriptions to authenticated;

create table processed_webhook_events (
  event_id text primary key,
  processed_at timestamptz not null default now()
);

-- RLS on, with no policies: only the service role can touch it.
alter table processed_webhook_events enable row level security;
