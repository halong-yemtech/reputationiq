-- =============================================================================
-- Public holidays for every Australian state and territory, by rule.
--
-- Until now only national days and Western Australia's own were known, and only
-- to December 2027, so email could go to a Victorian business on Melbourne Cup
-- day or a Queenslander on Labour Day. Campaigns and programmes skip a holiday
-- in the recipient's state (private.is_public_holiday, next_send_window_for), so
-- the days must be complete.
--
-- The days are generated from their rules (Easter, "second Monday in June", ...)
-- with the weekend substitutes, for 2026 to 2030, and a yearly job keeps three
-- years ahead. Rules, where they differ from a single date:
--   * Regional days are skipped across the whole state: Royal Queensland Show
--     (Brisbane), Royal Hobart Regatta (south) and Recreation Day (north)
--     in Tasmania, Melbourne Cup (metropolitan Melbourne). Skipping a day too
--     many costs a morning of email; emailing on a holiday is what we avoid.
--   * Proclaimed days follow their usual rule, with the other likely date also
--     skipped: WA King's Birthday (last Monday of September, and the Monday
--     before it), Victoria's AFL Grand Final Friday (the Friday before the last
--     Saturday of September, and the Friday before the first Saturday of October).
--   * Anzac Day on a weekend: the Monday after is skipped everywhere (some states
--     move it, some do not).
--   * Part days (Christmas Eve and New Year's Eve evenings in SA and NT) and bank
--     or public-service-only days (NSW Bank Holiday, Tasmanian Easter Tuesday) are
--     not holidays for business.
-- Staff can still add or remove an organisation's own days under Administration,
-- Email. Rows here have organisation_id null and a name ending "(rule)" only for
-- the over-skipped alternatives.
-- =============================================================================

-- Easter Sunday (anonymous Gregorian algorithm).
create function private.easter_sunday(p_year int)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  a int := p_year % 19;
  b int := p_year / 100;
  c int := p_year % 100;
  d int := b / 4;
  e int := b % 4;
  f int := (b + 8) / 25;
  g int := (b - f + 1) / 3;
  h int := (19 * a + b - d - g + 15) % 30;
  i int := c / 4;
  k int := c % 4;
  l int := (32 + 2 * e + 2 * i - h - k) % 7;
  m int := (a + 11 * h + 22 * l) / 451;
  v_month int := (h + l - 7 * m + 114) / 31;
  v_day int := ((h + l - 7 * m + 114) % 31) + 1;
begin
  return make_date(p_year, v_month, v_day);
end;
$$;

-- The n-th given weekday (ISO: 1 = Monday) of a month.
create function private.nth_weekday(p_year int, p_month int, p_isodow int, p_n int)
returns date
language sql
immutable
set search_path = ''
as $$
  select make_date(p_year, p_month, 1)
         + ((p_isodow - extract(isodow from make_date(p_year, p_month, 1))::int + 7) % 7)
         + 7 * (p_n - 1);
$$;

-- The last given weekday of a month.
create function private.last_weekday(p_year int, p_month int, p_isodow int)
returns date
language sql
immutable
set search_path = ''
as $$
  select (make_date(p_year, p_month, 1) + interval '1 month - 1 day')::date
         - ((extract(isodow from (make_date(p_year, p_month, 1) + interval '1 month - 1 day')::date)::int - p_isodow + 7) % 7);
$$;

-- Every public holiday of a year that falls on a weekday, by state (null = national).
create function private.public_holidays_for_year(p_year int)
returns table (holiday_date date, state text, name text)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_easter date := private.easter_sunday(p_year);
  v_d date;
  v_dow int;
  v_christmas_dow int := extract(isodow from make_date(p_year, 12, 25))::int;
  v_first_friday date;
  v_last_saturday date;
  v_first_saturday_oct date;
  s text;
begin
  -- National days, with the Monday (or Tuesday) substitutes when they fall on a weekend.
  v_d := make_date(p_year, 1, 1);
  v_dow := extract(isodow from v_d)::int;
  holiday_date := case v_dow when 6 then v_d + 2 when 7 then v_d + 1 else v_d end;
  state := null;
  name := case when v_dow >= 6 then 'New Year''s Day (observed)' else 'New Year''s Day' end;
  return next;

  v_d := make_date(p_year, 1, 26);
  v_dow := extract(isodow from v_d)::int;
  holiday_date := case v_dow when 6 then v_d + 2 when 7 then v_d + 1 else v_d end;
  name := case when v_dow >= 6 then 'Australia Day (observed)' else 'Australia Day' end;
  return next;

  holiday_date := v_easter - 2; name := 'Good Friday'; return next;
  holiday_date := v_easter + 1; name := 'Easter Monday'; return next;

  v_d := make_date(p_year, 4, 25);
  v_dow := extract(isodow from v_d)::int;
  holiday_date := case v_dow when 6 then v_d + 2 when 7 then v_d + 1 else v_d end;
  name := case when v_dow >= 6 then 'Anzac Day (observed in some states)' else 'Anzac Day' end;
  return next;

  -- Christmas and Boxing Day (Proclamation Day in SA), with their substitutes.
  if v_christmas_dow = 6 then          -- Sat 25, Sun 26: Mon 27 and Tue 28
    holiday_date := make_date(p_year, 12, 27); name := 'Christmas Day (observed)'; return next;
    holiday_date := make_date(p_year, 12, 28); name := 'Boxing Day (observed)'; return next;
  elsif v_christmas_dow = 7 then       -- Sun 25, Mon 26: Mon 26 and Tue 27
    holiday_date := make_date(p_year, 12, 26); name := 'Boxing Day'; return next;
    holiday_date := make_date(p_year, 12, 27); name := 'Christmas Day (observed)'; return next;
  elsif v_christmas_dow = 5 then       -- Fri 25, Sat 26: Fri 25 and Mon 28
    holiday_date := make_date(p_year, 12, 25); name := 'Christmas Day'; return next;
    holiday_date := make_date(p_year, 12, 28); name := 'Boxing Day (observed)'; return next;
  else
    holiday_date := make_date(p_year, 12, 25); name := 'Christmas Day'; return next;
    holiday_date := make_date(p_year, 12, 26); name := 'Boxing Day'; return next;
  end if;

  -- King's Birthday: second Monday in June, except WA and QLD.
  foreach s in array array['NSW', 'VIC', 'SA', 'TAS', 'ACT', 'NT'] loop
    state := s; holiday_date := private.nth_weekday(p_year, 6, 1, 2); name := 'King''s Birthday'; return next;
  end loop;

  -- Labour Day (Eight Hours Day in TAS, May Day in NT).
  state := 'WA';  holiday_date := private.nth_weekday(p_year, 3, 1, 1);  name := 'Labour Day'; return next;
  state := 'VIC'; holiday_date := private.nth_weekday(p_year, 3, 1, 2);  name := 'Labour Day'; return next;
  state := 'TAS'; holiday_date := private.nth_weekday(p_year, 3, 1, 2);  name := 'Eight Hours Day'; return next;
  state := 'QLD'; holiday_date := private.nth_weekday(p_year, 5, 1, 1);  name := 'Labour Day'; return next;
  state := 'NT';  holiday_date := private.nth_weekday(p_year, 5, 1, 1);  name := 'May Day'; return next;
  foreach s in array array['NSW', 'ACT', 'SA'] loop
    state := s; holiday_date := private.nth_weekday(p_year, 10, 1, 1); name := 'Labour Day'; return next;
  end loop;

  -- Western Australia.
  state := 'WA'; holiday_date := private.nth_weekday(p_year, 6, 1, 1); name := 'Western Australia Day'; return next;
  holiday_date := private.last_weekday(p_year, 9, 1); name := 'King''s Birthday'; return next;
  holiday_date := private.last_weekday(p_year, 9, 1) - 7; name := 'King''s Birthday (proclaimed yearly; rule)'; return next;

  -- Victoria.
  state := 'VIC';
  holiday_date := private.nth_weekday(p_year, 11, 2, 1); name := 'Melbourne Cup'; return next;
  v_last_saturday := private.last_weekday(p_year, 9, 6);
  holiday_date := v_last_saturday - 1; name := 'Friday before the AFL Grand Final'; return next;
  v_first_saturday_oct := private.nth_weekday(p_year, 10, 6, 1);
  holiday_date := v_first_saturday_oct - 1; name := 'Friday before the AFL Grand Final (proclaimed yearly; rule)'; return next;

  -- Queensland: King's Birthday on the first Monday in October; the Royal Queensland Show
  -- (Brisbane) on the Wednesday of the show, which starts on the first Friday in August
  -- unless that is before the 5th, then on the second.
  state := 'QLD';
  holiday_date := private.nth_weekday(p_year, 10, 1, 1); name := 'King''s Birthday'; return next;
  v_first_friday := private.nth_weekday(p_year, 8, 5, 1);
  if extract(day from v_first_friday) < 5 then
    v_first_friday := v_first_friday + 7;
  end if;
  holiday_date := v_first_friday + 5; name := 'Royal Queensland Show (Brisbane)'; return next;

  -- South Australia.
  state := 'SA'; holiday_date := private.nth_weekday(p_year, 3, 1, 2); name := 'Adelaide Cup'; return next;

  -- Australian Capital Territory.
  state := 'ACT';
  holiday_date := private.nth_weekday(p_year, 3, 1, 2); name := 'Canberra Day'; return next;
  v_d := make_date(p_year, 5, 27);
  holiday_date := v_d + ((1 - extract(isodow from v_d)::int + 7) % 7); name := 'Reconciliation Day'; return next;

  -- Tasmania (regional days skipped state-wide).
  state := 'TAS';
  holiday_date := private.nth_weekday(p_year, 2, 1, 2); name := 'Royal Hobart Regatta (south)'; return next;
  holiday_date := private.nth_weekday(p_year, 11, 1, 1); name := 'Recreation Day (north)'; return next;

  -- Northern Territory.
  state := 'NT'; holiday_date := private.nth_weekday(p_year, 8, 1, 1); name := 'Picnic Day'; return next;
end;
$$;

-- Adds a year's days (existing rows, such as the ones seeded in 20261216000700 or an
-- organisation's own, are kept). Returns the number added.
create function private.seed_public_holidays(p_year int)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_added int;
begin
  if p_year not between 2000 and 2100 then
    raise exception 'Year out of range: %', p_year using errcode = '22023';
  end if;
  insert into public.public_holidays (holiday_date, state, name)
  select h.holiday_date, h.state, h.name
  from private.public_holidays_for_year(p_year) h
  where extract(isodow from h.holiday_date) < 6
  on conflict do nothing;
  get diagnostics v_added = row_count;
  return v_added;
end;
$$;

-- Keeps the days three years ahead; runs early each January (and is harmless any day).
create function private.public_holidays_yearly()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_year int := extract(year from now() at time zone 'Australia/Sydney')::int;
  y int;
begin
  for y in v_year .. v_year + 3 loop
    perform private.seed_public_holidays(y);
  end loop;
end;
$$;

revoke execute on function
  private.easter_sunday(int),
  private.nth_weekday(int, int, int, int),
  private.last_weekday(int, int, int),
  private.public_holidays_for_year(int),
  private.seed_public_holidays(int),
  private.public_holidays_yearly()
from public, anon, authenticated;

do $$
declare
  y int;
begin
  for y in 2026 .. 2030 loop
    perform private.seed_public_holidays(y);
  end loop;
end
$$;

select cron.schedule('riq-public-holidays-yearly', '17 3 2 1 *', 'select private.public_holidays_yearly()');
