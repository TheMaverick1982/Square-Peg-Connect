-- Confirmed bookings are emailed to their store + hr@ automatically, from any screen. Safe to run more than once.

-- 1) Who gets the all-stores daily email and every "confirmed" alert (editable in Reports → Event emails).
insert into public.notification_settings (key, recipients)
values ('confirmed_events', array['hr@squarepegpizzeria.com'])
on conflict (key) do nothing;

-- 2) When a catering order, fundraiser, large reservation or kids class becomes Confirmed, call the app to send the email.
--    Reuses the secret from the inbox job you already set up.
do $do$
declare k text;
begin
  select substring(command from 'key=([^''&]+)') into k from cron.job where jobname = 'check-catering-inbox';
  if k is null then raise exception 'Set up the check-catering-inbox schedule first (inbox-schedule.sql).'; end if;
  execute format($f$
    create or replace function public.notify_confirmed() returns trigger
    language plpgsql security definer set search_path = public as $fn$
    begin
      if new.status = 'Confirmed' and (tg_op = 'INSERT' or old.status is distinct from 'Confirmed') then
        -- Added in Connect as Confirmed: the store was already emailed, so only hr@ gets it.
        perform net.http_get(
          url := 'https://connect.squarepegpizzeria.com/api/lead-email?key=%s&mode=confirmed&kind=' || tg_argv[0]
                 || '&id=' || new.id::text || case when tg_op = 'INSERT' then '&store=0' else '' end,
          timeout_milliseconds := 30000);
      end if;
      return null;
    end $fn$;
  $f$, k);
end $do$;

drop trigger if exists notify_confirmed on public.catering_requests;
create trigger notify_confirmed after insert or update of status on public.catering_requests
  for each row execute function public.notify_confirmed('catering');
drop trigger if exists notify_confirmed on public.fundraisers;
create trigger notify_confirmed after insert or update of status on public.fundraisers
  for each row execute function public.notify_confirmed('fundraiser');
drop trigger if exists notify_confirmed on public.large_reservations;
create trigger notify_confirmed after insert or update of status on public.large_reservations
  for each row execute function public.notify_confirmed('large_reservation');
drop trigger if exists notify_confirmed on public.kids_classes;
create trigger notify_confirmed after insert or update of status on public.kids_classes
  for each row execute function public.notify_confirmed('kids_class');

-- 3) Check the schedules: you should see check-catering-inbox, monthly-leads-report and store-morning-reminders.
select jobname, schedule, active from cron.job order by jobname;
