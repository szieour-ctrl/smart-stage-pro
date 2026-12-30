-- Release switches: one row per new engine. 'demo' = demo account only, 'live' = every subscriber.
-- Read and written only by the server and the Supabase dashboard (row level security on, no policies).
create table if not exists public.release_switches (
  feature    text primary key,
  state      text not null default 'demo' check (state in ('demo', 'live')),
  updated_at timestamptz not null default now()
);
alter table public.release_switches enable row level security;
insert into public.release_switches (feature, state) values ('ai_motion_3s', 'demo') on conflict (feature) do nothing;
