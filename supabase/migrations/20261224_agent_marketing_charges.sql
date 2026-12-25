-- Agent Marketing Reel charges (Dec 24, 2026). Additive. One row per project and item, so nothing is charged twice.
-- Server-only: row level security is on with no policy, and browser roles have no grants.
create table if not exists public.agent_marketing_charges (
  project_id uuid not null references public.agent_marketing_projects(id) on delete cascade,
  item text not null check (item in ('reel','second_format','narration','narration_ssp','avatar')),
  user_id uuid not null references public.users(id),
  job_id text,                       -- the render that must succeed; null for the second format (charged when formats are confirmed)
  images integer not null check (images > 0),
  state text not null default 'charged' check (state in ('charged','returned','delivered')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, item)
);
create index if not exists agent_marketing_charges_job_idx on public.agent_marketing_charges (job_id);
alter table public.agent_marketing_charges enable row level security;
revoke all on public.agent_marketing_charges from anon, authenticated;
