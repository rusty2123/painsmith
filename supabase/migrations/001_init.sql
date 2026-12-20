-- Workout Builder schema. Paste into Supabase: SQL Editor -> New query -> Run.
-- Safe to re-run: tables and indexes use "if not exists" and each policy is dropped before it is created.
-- Grants live in 002_grants.sql; run that next.

-- Per-user settings ---------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  ftp integer check (ftp is null or ftp between 50 and 700),
  race_distance text,
  race_time_seconds integer,
  intervals_athlete_id text,
  intervals_api_key text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles
  for select using (auth.uid() = id);
drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

-- Create a profile automatically whenever you add a user.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Admins (only you). No write policies, so only the SQL editor or service role can change it.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins enable row level security;
drop policy if exists "see own admin row" on public.admins;
create policy "see own admin row" on public.admins
  for select using (auth.uid() = user_id);

-- Saved workouts --------------------------------------------------------------
create table if not exists public.workouts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  sport text not null check (sport in ('bike', 'run')),
  focus text,
  title text,
  request jsonb,
  workout jsonb not null,
  context jsonb,
  favorite boolean not null default false
);
create index if not exists workouts_user_created on public.workouts (user_id, created_at desc);

alter table public.workouts enable row level security;
drop policy if exists "own workouts select" on public.workouts;
create policy "own workouts select" on public.workouts for select using (auth.uid() = user_id);
drop policy if exists "own workouts insert" on public.workouts;
create policy "own workouts insert" on public.workouts for insert with check (auth.uid() = user_id);
drop policy if exists "own workouts update" on public.workouts;
create policy "own workouts update" on public.workouts for update using (auth.uid() = user_id);
drop policy if exists "own workouts delete" on public.workouts;
create policy "own workouts delete" on public.workouts for delete using (auth.uid() = user_id);

-- AI usage log for the daily cap. No policies: only the edge function (service role) touches it.
create table if not exists public.ai_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.ai_usage enable row level security;
create index if not exists ai_usage_user_created on public.ai_usage (user_id, created_at desc);

-- Backfill profiles for any users created before this script ran.
insert into public.profiles (id, display_name)
select id, split_part(email, '@', 1) from auth.users
on conflict (id) do nothing;
