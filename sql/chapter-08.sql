-- Chapter 8: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

begin;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "USER-UUID-HERE", "role": "authenticated"}', true);

select * from documents;   -- exactly the rows that user's browser would receive
rollback;

create table system_events (
  id uuid primary key default gen_random_uuid(),
  source text not null,            -- 'stripe', 'analyze-contract'
  external_id text not null,       -- the Stripe event ID, or the document ID
  org_id uuid references organizations(id) on delete set null,
  status text not null default 'received'
    check (status in ('received', 'processed', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  unique (source, external_id)
);

-- RLS on, no policies: only your server functions can read or write it.
alter table system_events enable row level security;

select source, external_id, status, error, created_at
from system_events
where status <> 'processed'
  and created_at < now() - interval '15 minutes'
order by created_at;

update documents
   set status = 'failed',
       error_message = 'The analysis did not finish. Please try again.'
 where status = 'processing'
   and processing_started_at < now() - interval '10 minutes';
