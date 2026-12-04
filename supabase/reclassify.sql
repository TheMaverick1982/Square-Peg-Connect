-- Reclassify: move a request between Catering, Large Reservations, Pizza Making Classes and Tuesday Fundraisers.
-- Copies the record into the new section (same customer, dates, notes, files, source) and removes it from the old one.
-- Safe to run more than once.
create or replace function public.reclassify_request(p_from text, p_id text, p_to text) returns text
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
  if not public.is_team_member() then raise exception 'Only team members can move requests.'; end if;
  if src is null or dst is null then raise exception 'Unknown section.'; end if;
  if src = dst then raise exception 'It is already in that section.'; end if;

  execute format('select to_jsonb(t) from public.%I t where id::text = $1', src) into d using p_id;
  if d is null then raise exception 'Request not found.'; end if;
  d := d - 'id';

  -- Field names that differ between sections.
  if dst = 'catering_requests' then
    d := d || jsonb_build_object('company', coalesce(d->>'company', d->>'organization'),
                                 'pickup_time', coalesce(d->>'pickup_time', d->>'time_start'));
  else
    d := d || jsonb_build_object('organization', coalesce(d->>'organization', d->>'company',
                                   case when dst = 'fundraisers' then d->>'name' end),  -- fundraisers need an organization
                                 'time_start', coalesce(d->>'time_start', d->>'pickup_time'));
    d := d - 'event_type';  -- "EZ Cater" is a catering-only type
    if coalesce(d->>'status', '') not in ('Requested', 'Confirmed', 'Completed', 'Cancelled') then
      d := d || '{"status":"Requested"}';
    end if;
  end if;
  d := d || jsonb_build_object('notes', ltrim(coalesce(d->>'notes', '') || E'\n' ||
         format('(Moved from %s on %s)', labels->>p_from, to_char(now() at time zone 'America/New_York', 'Mon DD, YYYY')), E'\n'));

  -- Insert only the columns the new section has.
  select string_agg(quote_ident(column_name), ', ') into cols
    from information_schema.columns
   where table_schema = 'public' and table_name = dst and column_name <> 'id' and d ? column_name;
  execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) returning id::text', dst, cols, cols, dst)
    into new_id using d;

  -- Take it out of the old section (soft delete where the section supports it).
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = src and column_name = 'deleted_at') then
    execute format('update public.%I set deleted_at = now() where id::text = $1', src) using p_id;
  else
    execute format('delete from public.%I where id::text = $1', src) using p_id;
  end if;

  -- Explee follow-ups that pointed at the old record.
  if to_regclass('public.outreach_leads') is not null then
    update public.outreach_leads set booked_ref = dst || ':' || new_id where booked_ref = src || ':' || p_id;
  end if;
  return new_id;
end $$;

revoke all on function public.reclassify_request(text, text, text) from public, anon;
grant execute on function public.reclassify_request(text, text, text) to authenticated;
notify pgrst, 'reload schema';
