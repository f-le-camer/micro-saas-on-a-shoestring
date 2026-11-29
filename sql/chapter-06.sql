-- Chapter 6: SQL snippets, in book order.
-- These are the snippets printed in the chapter, not a single migration script.
-- Read the chapter first, adapt names to your project, and run them in a test project before production.

alter table profiles
  add column onboarding jsonb not null default '{}'::jsonb;

create or replace function public.set_onboarding(p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_key not in ('segment', 'sample_viewed', 'script_copied', 'checklist_dismissed') then
    raise exception 'unknown onboarding key';
  end if;
  if jsonb_typeof(p_value) not in ('string', 'boolean') or length(p_value::text) > 60 then
    raise exception 'invalid onboarding value';
  end if;

  update public.profiles
     set onboarding = jsonb_set(onboarding, array[p_key], p_value, true)
   where id = auth.uid();
end $$;

revoke execute on function public.set_onboarding(text, jsonb) from public, anon;
grant execute on function public.set_onboarding(text, jsonb) to authenticated;
