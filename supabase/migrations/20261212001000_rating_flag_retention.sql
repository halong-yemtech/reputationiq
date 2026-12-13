-- =============================================================================
-- Low-rated flags follow the licence's retention period
--
-- Until now a low-rated flag (place_rating_flags) was deleted after at most
-- 30 days, like a Places Aggregate count (private.aggregate_retention_days).
-- The owner's legal review of 2026-12-12 (DATA_IMPORTS.md section 8) allows
-- keeping the flags indefinitely, so a flag is now kept for the full
-- retention period of the find_rated_places capability's licence, which is
-- at most 3,650 days like every licence. Market counts and sweep boxes keep
-- the 30-day limit.
--
-- Only place_sweep_record changes, in one line. Its signature, grants and
-- everything else are unchanged. Flags already stored keep their
-- retain_until; the next sweep that lists a place again extends it.
-- =============================================================================

-- Records one step's answer. Returns the next call for the same cell
-- (another page, or the list after a count), or that the cell is closed.
create or replace function public.place_sweep_record(
  p_run_id uuid, p_seq int, p_job_id uuid, p_lease_token uuid, p_request_id bigint, p_latency_ms int,
  p_result jsonb, p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.place_sweep_runs%rowtype;
  v_cell public.place_sweep_cells%rowtype;
  v_req public.provider_requests%rowtype;
  v_cap public.provider_capabilities%rowtype;
  v_ids text[] := '{}';
  v_max int;
  v_new int;
  v_flagged int;
  v_count bigint;
  v_has_more boolean;
begin
  select * into v_run from public.place_sweep_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found or v_run.status not in ('queued', 'running') or p_seq <> v_run.seq then
    return jsonb_build_object('action', 'done', 'duplicate', true, 'run_status', coalesce(v_run.status, 'missing'));
  end if;
  select * into v_cell from public.place_sweep_cells c
  where c.run_id = p_run_id and c.provider_request_id = p_request_id and c.status = 'running' and c.job_id = p_job_id
  for update;
  if not found then
    return jsonb_build_object('action', 'done', 'duplicate', true, 'run_status', v_run.status);
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.job_id = p_job_id and r.organisation_id = v_job.organisation_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;

  if v_cell.step in ('page', 'list') then
    if jsonb_typeof(p_result -> 'place_ids') is distinct from 'array' then
      raise exception 'The answer must list place IDs.' using errcode = '22023';
    end if;
    select coalesce(array_agg(distinct x), '{}') into v_ids
    from jsonb_array_elements_text(p_result -> 'place_ids') x
    where x ~ '^[A-Za-z0-9_-]+$' and char_length(x) <= 300;
    if v_cell.step = 'page' then
      v_max := 20;
    else
      v_max := 100;
    end if;
    if cardinality(v_ids) > v_max then
      raise exception 'Too many place IDs in one answer (at most %).', v_max using errcode = '22023';
    end if;
    perform private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, cardinality(v_ids), 'complete', null, p_is_synthetic);
  else
    if jsonb_typeof(p_result -> 'count') is distinct from 'number' then
      raise exception 'The answer must be a count.' using errcode = '22023';
    end if;
    v_count := (p_result ->> 'count')::numeric::bigint;
    if v_count < 0 then
      raise exception 'A count cannot be negative.' using errcode = '22023';
    end if;
    perform private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, 1, 'complete', null, p_is_synthetic);
  end if;

  if v_cell.step = 'page' then
    v_new := private.remember_places(v_run, v_cell.industry_key, v_ids);
    update public.place_sweep_runs set places_found = places_found + v_new where id = p_run_id returning * into v_run;
    update public.place_sweep_cells set pages = pages + 1, result_count = result_count + cardinality(v_ids), updated_at = now()
    where id = v_cell.id
    returning * into v_cell;
    v_has_more := coalesce((p_result ->> 'has_more')::boolean, false);
    if v_has_more and v_cell.pages < 3 then
      return private.place_sweep_call(v_run, v_cell, 'page', v_cell.pages + 1, p_job_id, p_lease_token);
    end if;
    -- Google returns at most 60 results for one search: a full answer means there may be more.
    return private.place_sweep_close_cell(p_run_id, v_cell.id, v_cell.result_count >= 60);
  end if;

  if v_cell.step = 'count' then
    update public.place_sweep_cells set result_count = least(v_count, 2147483647)::int, updated_at = now()
    where id = v_cell.id
    returning * into v_cell;
    if v_count = 0 then
      return private.place_sweep_close_cell(p_run_id, v_cell.id, false);
    end if;
    -- Google returns place IDs only when 100 or fewer places match.
    if v_count > 100 then
      return private.place_sweep_close_cell(p_run_id, v_cell.id, true);
    end if;
    return private.place_sweep_call(v_run, v_cell, 'list', 1, p_job_id, p_lease_token);
  end if;

  -- List: the flags are stored only while the licence allows (re-checked now),
  -- for the licence's full retention period.
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_req.provider_config_id and pc.capability = 'find_rated_places';
  if not found or not v_cap.may_store or v_cap.retention_days is null or not ('analysis' = any (v_cap.permitted_uses)) then
    perform private.finish_place_sweep_run(p_run_id, 'failed',
      'The provider''s licence no longer permits storing results; nothing more was stored.');
    return jsonb_build_object('action', 'done', 'run_status', 'failed');
  end if;
  v_new := private.remember_places(v_run, v_cell.industry_key, v_ids);
  insert into public.place_rating_flags (
    organisation_id, provider_key, place_id, industry_key, min_rating, max_rating, run_id, observed_at, retain_until, is_synthetic
  )
  select v_run.organisation_id, v_run.provider_key, x, v_cell.industry_key, v_run.min_rating, v_run.max_rating, v_run.id,
         now(), now() + make_interval(days => v_cap.retention_days),
         v_run.is_synthetic or coalesce(p_is_synthetic, false)
  from unnest(v_ids) x
  on conflict (organisation_id, provider_key, place_id) do update set
    industry_key = excluded.industry_key, min_rating = excluded.min_rating, max_rating = excluded.max_rating,
    run_id = excluded.run_id, observed_at = excluded.observed_at, retain_until = excluded.retain_until,
    is_synthetic = excluded.is_synthetic;
  get diagnostics v_flagged = row_count;
  update public.place_sweep_runs set places_found = places_found + v_new, places_flagged = places_flagged + v_flagged
  where id = p_run_id;
  return private.place_sweep_close_cell(p_run_id, v_cell.id, false);
end;
$$;
