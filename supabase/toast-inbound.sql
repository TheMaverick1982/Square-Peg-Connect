-- Forwarded Toast invoices → Connect. Safe to run more than once.
-- 1) Invoice fields on catering orders, large reservations and pizza classes.
do $$
declare t text;
begin
  foreach t in array array['catering_requests', 'large_reservations', 'kids_classes'] loop
    execute format('alter table public.%I add column if not exists invoice_number text', t);
    execute format('alter table public.%I add column if not exists invoice_total numeric', t);
    execute format('alter table public.%I add column if not exists invoice_due date', t);
    execute format('alter table public.%I add column if not exists invoice_url text', t);
    execute format('alter table public.%I add column if not exists invoice_status text', t);
    execute format('alter table public.%I add column if not exists paid_by_invoice boolean not null default false', t);
    execute format('alter table public.%I add column if not exists attachments jsonb', t);
    execute format('alter table public.%I add column if not exists lead_source text', t);
    execute format('alter table public.%I add column if not exists intake_by text', t);
    execute format('alter table public.%I add column if not exists alert_sent_at timestamptz', t);
    execute format('create index if not exists %I on public.%I (invoice_number)', t || '_invoice_number', t);
  end loop;
end $$;

-- 2) A log of every email that arrives at the Connect inbox address (what happened to it).
create table if not exists public.inbound_emails (
  id uuid primary key default gen_random_uuid(),
  resend_id text unique,
  from_address text,
  subject text,
  received_at timestamptz,
  result text,          -- added / updated / ignored / relayed / error
  section text,
  request_id text,
  note text,
  created_at timestamptz not null default now()
);
alter table public.inbound_emails enable row level security;
drop policy if exists "Team members: read" on public.inbound_emails;
create policy "Team members: read" on public.inbound_emails for select to authenticated using (public.is_team_member());
grant select on public.inbound_emails to authenticated;
notify pgrst, 'reload schema';
