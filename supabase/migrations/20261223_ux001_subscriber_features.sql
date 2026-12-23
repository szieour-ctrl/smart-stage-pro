-- UX-001 (Dec 23, 2026): per-account feature switch for the new interface. NOT applied until deployment is approved.
-- A subscriber can read their own rows. Only the service role (or the SQL connector) can change them.
create table if not exists public.subscriber_features (
  user_id    uuid not null references auth.users(id) on delete cascade,
  feature    text not null,
  enabled    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, feature)
);
alter table public.subscriber_features enable row level security;
revoke all on public.subscriber_features from anon, authenticated;
grant select on public.subscriber_features to authenticated;
drop policy if exists subscriber_features_read_own on public.subscriber_features;
create policy subscriber_features_read_own on public.subscriber_features
  for select to authenticated using (user_id = auth.uid());

-- Demo account only.
insert into public.subscriber_features (user_id, feature, enabled)
values ('acc46528-dbf5-40f7-b1ef-781aa4493dd9', 'ux001', true)
on conflict (user_id, feature) do update set enabled = excluded.enabled, updated_at = now();

-- Rollback: update public.subscriber_features set enabled = false where feature = 'ux001';
