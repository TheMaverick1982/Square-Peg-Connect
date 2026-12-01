-- LTO Menu: customers who design the monthly limited-time menu item. Safe to run more than once.
create table if not exists public.lto_entries (
  id uuid primary key default gen_random_uuid(),
  month date not null,                         -- first day of the LTO month
  name text not null,
  email text,
  phone text,
  location text,                               -- favorite store (loc-N)
  item_name text,                              -- what they designed
  item_description text,
  picked boolean not null default false,       -- chosen for the menu
  valid_until date,                            -- last day they can come in (defaults to end of month)
  emailed_at timestamptz,                      -- invite email sent
  redeemed_at timestamptz,
  redeemed_location text,
  notes text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists lto_entries_month on public.lto_entries (month);

alter table public.lto_entries enable row level security;
drop policy if exists "Team members: full access" on public.lto_entries;
create policy "Team members: full access" on public.lto_entries
  for all to authenticated using (public.is_team_member()) with check (public.is_team_member());
grant select, insert, update, delete on public.lto_entries to authenticated;
notify pgrst, 'reload schema';
