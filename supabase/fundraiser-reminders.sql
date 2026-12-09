-- Tuesday fundraisers: promo reminder tracking + 4-week booking rule for the public form. Safe to run more than once.
alter table public.fundraisers add column if not exists promo_reminders_sent text[] not null default '{}';

-- Public form bookings (not signed in) must be a Tuesday at least 4 weeks out. Team members can still book any date.
create or replace function public.fundraiser_public_rules() returns trigger
language plpgsql as $$
begin
  if current_user = 'anon' then
    if extract(dow from new.event_date) <> 2 then raise exception 'Fundraiser nights are on Tuesdays.'; end if;
    if new.event_date < ((now() at time zone 'America/New_York')::date + 28) then
      raise exception 'Please pick a Tuesday at least 4 weeks from today so you have time to promote your night.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists fundraiser_public_rules on public.fundraisers;
create trigger fundraiser_public_rules before insert on public.fundraisers for each row execute function public.fundraiser_public_rules();
notify pgrst, 'reload schema';
