-- Chapter 10: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

create table cached_responses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  request_key text not null,       -- e.g. a hash of document text + prompt version
  payload jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (org_id, request_key)
);

alter table cached_responses enable row level security;
-- No policies: only your server functions (secret key) read and write it.

create index on cached_responses (expires_at);
