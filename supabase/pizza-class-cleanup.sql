-- Pizza Making Classes cleanup. Safe to run more than once.
--  1) Pizza classes get every field large reservations have (deposit, files, paid by invoice, etc.).
--  2) Reclassify keeps working the same, using a shared mover.
--  3) Every large reservation that was marked "Pizza Class" moves to Pizza Making Classes. If the same person is
--     already there, their info is merged into that pizza class (deposit, notes, files, phone, ...) instead of duplicating.
--  4) Shows what it did.

-- 1) Missing columns
do $$
declare c record;
begin
  for c in
    select a.attname, format_type(a.atttypid, a.atttypmod) as typ
      from pg_attribute a
     where a.attrelid = 'public.large_reservations'::regclass and a.attnum > 0 and not a.attisdropped
       and not exists (select 1 from pg_attribute b where b.attrelid = 'public.kids_classes'::regclass and b.attname = a.attname and not b.attisdropped)
  loop
    execute format('alter table public.kids_classes add column if not exists %I %s', c.attname, c.typ);
  end loop;
end $$;
alter table public.kids_classes add column if not exists deposit_amount numeric;
alter table public.kids_classes add column if not exists deposit_paid boolean default false;

-- 2) Shared mover (no login check; only the database itself and reclassify_request call it)
create or replace function public._move_request(p_from text, p_id text, p_to text) returns text
language plpgsql security definer set search_path = public as $$
declare
  tables jsonb := '{"catering":"catering_requests","large_reservation":"large_reservations","kids_class":"kids_classes","fundraiser":"fundraisers"}';
  labels jsonb := '{"catering":"Catering","large_reservation":"Large Reservations","kids_class":"Pizza Making Classes","fundraiser":"Tuesday Fundraisers"}';
  src text := tables->>p_from;
  dst text := tables->>p_to;
  d jsonb;
  cols text;
  new_id text;
begin
  if src is null or dst is null then raise exception 'Unknown section.'; end if;
  if src = dst then raise exception 'It is already in that section.'; end if;
  execute format('select to_jsonb(t) from public.%I t where id::text = $1', src) into d using p_id;
  if d is null then raise exception 'Request not found.'; end if;
  d := d - 'id';
  if dst = 'catering_requests' then
    d := d || jsonb_build_object('company', coalesce(d->>'company', d->>'organization'),
                                 'pickup_time', coalesce(d->>'pickup_time', d->>'time_start'));
  else
    d := d || jsonb_build_object('organization', coalesce(d->>'organization', d->>'company',
                                   case when dst = 'fundraisers' then d->>'name' end),
                                 'time_start', coalesce(d->>'time_start', d->>'pickup_time'));
    d := d - 'event_type';
    if coalesce(d->>'status', '') not in ('Requested', 'Confirmed', 'Completed', 'Cancelled') then
      d := d || '{"status":"Requested"}';
    end if;
  end if;
  d := d || jsonb_build_object('notes', ltrim(coalesce(d->>'notes', '') || E'\n' ||
         format('(Moved from %s on %s)', labels->>p_from, to_char(now() at time zone 'America/New_York', 'Mon DD, YYYY')), E'\n'));
  select string_agg(quote_ident(column_name), ', ') into cols
    from information_schema.columns
   where table_schema = 'public' and table_name = dst and column_name <> 'id' and d ? column_name;
  execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) returning id::text', dst, cols, cols, dst)
    into new_id using d;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = src and column_name = 'deleted_at') then
    execute format('update public.%I set deleted_at = now() where id::text = $1', src) using p_id;
  else
    execute format('delete from public.%I where id::text = $1', src) using p_id;
  end if;
  if to_regclass('public.outreach_leads') is not null then
    update public.outreach_leads set booked_ref = dst || ':' || new_id where booked_ref = src || ':' || p_id;
  end if;
  return new_id;
end $$;
revoke all on function public._move_request(text, text, text) from public, anon, authenticated;

create or replace function public.reclassify_request(p_from text, p_id text, p_to text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_team_member() then raise exception 'Only team members can move requests.'; end if;
  return public._move_request(p_from, p_id, p_to);
end $$;
revoke all on function public.reclassify_request(text, text, text) from public, anon;
grant execute on function public.reclassify_request(text, text, text) to authenticated;

-- 3) Move / merge the "Pizza Class" large reservations
create temp table if not exists pizza_cleanup_log (name text, event_date date, action text, pizza_class_id text);
truncate pizza_cleanup_log;

do $$
declare
  lr record; k_id text; sets text; had_trigger boolean;
begin
  -- No "confirmed" emails to hr@ for records that are only being tidied up.
  had_trigger := exists (select 1 from pg_trigger where tgname = 'notify_confirmed' and tgrelid = 'public.kids_classes'::regclass);
  if had_trigger then execute 'alter table public.kids_classes disable trigger notify_confirmed'; end if;

  -- How to merge each shared column: keep what the pizza class has, fill gaps from the large reservation.
  select string_agg(format('%1$I = %2$s', a.attname,
           case
             when a.atttypid = 'boolean'::regtype then format('coalesce(k.%1$I, false) or coalesce(l.%1$I, false)', a.attname)
             when a.atttypid in ('text'::regtype, 'varchar'::regtype) then format('coalesce(nullif(k.%1$I, ''''), l.%1$I)', a.attname)
             when a.atttypid in ('int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype, 'float4'::regtype, 'float8'::regtype) then format('coalesce(nullif(k.%1$I, 0), l.%1$I)', a.attname)
             when a.atttypid = 'jsonb'::regtype then format('case when jsonb_typeof(k.%1$I) = ''array'' and jsonb_typeof(l.%1$I) = ''array'' then k.%1$I || l.%1$I else coalesce(k.%1$I, l.%1$I) end', a.attname)
             else format('coalesce(k.%1$I, l.%1$I)', a.attname)
           end), ', ')
    into sets
    from pg_attribute a
   where a.attrelid = 'public.large_reservations'::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('id', 'created_at', 'deleted_at', 'event_type', 'notes', 'status', 'alert_sent_at', 'guest_emailed_at')
     and exists (select 1 from pg_attribute b where b.attrelid = 'public.kids_classes'::regclass and b.attname = a.attname and not b.attisdropped);

  for lr in
    select * from public.large_reservations
     where event_type ilike '%pizza%class%' and event_type not ilike '%merged%'
       -- active ones, plus copies deleted by hand since Dec 4 (so their deposit/notes aren't lost)
       and (deleted_at is null or deleted_at >= '2026-12-04')
     order by created_at
  loop
    k_id := null;
    select k.id::text into k_id from public.kids_classes k
     where k.deleted_at is null
       and ((nullif(trim(lr.email), '') is not null and lower(trim(k.email)) = lower(trim(lr.email)))
         or lower(trim(k.name)) = lower(trim(lr.name)))
     order by (k.event_date = lr.event_date) desc nulls last, k.created_at
     limit 1;

    if k_id is null and lr.deleted_at is not null then
      continue;  -- deleted copy with no pizza class to merge into: leave it alone
    elsif k_id is null then
      -- Not in Pizza Making Classes yet: move it there.
      k_id := public._move_request('large_reservation', lr.id::text, 'kids_class');
      insert into pizza_cleanup_log values (lr.name, lr.event_date, 'Moved to Pizza Making Classes', k_id);
    else
      -- Already there: fill in anything the pizza class is missing, keep the earliest "came in" date, add the notes.
      execute format($q$update public.kids_classes k set %s,
          created_at = least(k.created_at, l.created_at),
          status = case when coalesce(k.status, 'Requested') = 'Requested' and l.status in ('Confirmed', 'Completed') then l.status else k.status end,
          notes = ltrim(coalesce(k.notes, '') ||
                  case when coalesce(l.notes, '') <> '' and position(l.notes in coalesce(k.notes, '')) = 0 then E'\n' || l.notes else '' end ||
                  E'\n(Merged with its Large Reservation copy on ' || to_char(now() at time zone 'America/New_York', 'Mon DD, YYYY') || ')', E'\n')
        from public.large_reservations l
       where k.id::text = $1 and l.id::text = $2$q$, sets) using k_id, lr.id::text;
      update public.large_reservations set deleted_at = coalesce(deleted_at, now()) where id = lr.id;
      if to_regclass('public.outreach_leads') is not null then
        update public.outreach_leads set booked_ref = 'kids_classes:' || k_id where booked_ref = 'large_reservations:' || lr.id::text;
      end if;
      insert into pizza_cleanup_log values (lr.name, lr.event_date, 'Merged into existing pizza class (large reservation copy removed)', k_id);
    end if;
  end loop;

  -- Mark what was handled so running this again changes nothing.
  update public.large_reservations set event_type = 'Pizza Class (merged)'
   where event_type ilike '%pizza%class%' and event_type not ilike '%merged%' and deleted_at is not null;
  -- "Pizza Class" is no longer a type of event.
  update public.kids_classes set event_type = null where event_type ilike '%pizza%class%';
  update public.catering_requests set event_type = null where event_type ilike '%pizza%class%';

  if had_trigger then execute 'alter table public.kids_classes enable trigger notify_confirmed'; end if;
exception when others then
  if had_trigger then execute 'alter table public.kids_classes enable trigger notify_confirmed'; end if;
  raise;
end $$;

notify pgrst, 'reload schema';

-- 4) What changed (empty = nothing left to clean up)
select l.action, l.name, l.event_date, k.status, k.deposit_paid, k.deposit_amount
  from pizza_cleanup_log l
  left join public.kids_classes k on k.id::text = l.pizza_class_id
 order by l.event_date;
