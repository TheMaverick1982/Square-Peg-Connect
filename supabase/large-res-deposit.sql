-- Large reservations (Glastonbury & Plainville rooms): deposit for event / invoiced / paid. Safe to run more than once.
alter table public.large_reservations add column if not exists deposit_required boolean not null default false;
alter table public.large_reservations add column if not exists deposit_invoiced boolean not null default false;
alter table public.large_reservations add column if not exists deposit_paid boolean default false;
alter table public.large_reservations add column if not exists deposit_amount numeric;
-- Anyone who already has a deposit: mark "deposit for event" yes (and paid yes when there's an amount). Amounts stay as they are.
update public.large_reservations
   set deposit_required = true,
       deposit_paid = case when coalesce(deposit_amount, 0) > 0 then true else deposit_paid end
 where (coalesce(deposit_paid, false) or coalesce(deposit_amount, 0) > 0)
   and (not deposit_required or (coalesce(deposit_amount, 0) > 0 and not coalesce(deposit_paid, false)));
-- Pizza classes share the same fields (Reclassify carries them over).
alter table public.kids_classes add column if not exists deposit_required boolean not null default false;
alter table public.kids_classes add column if not exists deposit_invoiced boolean not null default false;
notify pgrst, 'reload schema';
select name, event_date, location, deposit_required, deposit_invoiced, deposit_paid, deposit_amount
  from public.large_reservations
 where deleted_at is null and deposit_required
 order by event_date;
