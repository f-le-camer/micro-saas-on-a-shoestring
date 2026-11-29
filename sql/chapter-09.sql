-- Chapter 9: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

-- Tables anyone can read: this list must be empty.
select tablename from pg_tables
where schemaname = 'public' and not rowsecurity;

-- Storage buckets open to the world: only buckets you meant to publish.
select id, public from storage.buckets where public;
