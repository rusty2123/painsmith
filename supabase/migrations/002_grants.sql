-- Table privileges for the API roles. Run after 001_init.sql. Safe to re-run: grants are idempotent.
-- Row level security (set up in 001_init.sql) still decides which rows each user can reach.

grant usage on schema public to authenticated, service_role;
grant select, update on public.profiles to authenticated;
grant select on public.admins to authenticated;
grant select, insert, update, delete on public.workouts to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
