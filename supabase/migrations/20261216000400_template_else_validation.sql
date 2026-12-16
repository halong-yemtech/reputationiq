-- =============================================================================
-- Template validation: {{else}} (2026-12-15).
--
-- private.validate_template_content checked every {{...}} tag against the
-- variable list, including the bare {{else}} of a conditional, so any template
-- with {{#if x}}...{{else}}...{{/if}} was refused with "Unknown variable
-- {{else}}". That included the editor's starter text. The application parser
-- (src/lib/email/template.ts) always accepted it. The check now skips a bare
-- {{else}}; {{#if else}} and every other unknown name are still refused.
-- Same signature and behaviour otherwise.
-- =============================================================================

create or replace function private.validate_template_content(p_content jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_keys text[];
  v_subject text;
  v_text text;
  v_html text;
  v_var jsonb;
  v_name text;
  v_match text[];
  v_declared text[] := '{}';
  v_claim jsonb;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    raise exception 'Template content is required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_content) k;
  if not (v_keys <@ array['subject', 'text_body', 'html_body', 'variables', 'locked_claims']) then
    raise exception 'Template content has unknown fields.' using errcode = '22023';
  end if;
  v_subject := private.cfg_text(p_content, 'subject', 'Subject', 300, true);
  v_text := p_content ->> 'text_body';
  if v_text is null or char_length(btrim(v_text)) = 0 or char_length(v_text) > 50000 then
    raise exception 'The plain-text body is required (at most 50,000 characters).' using errcode = '22023';
  end if;
  v_html := nullif(p_content ->> 'html_body', '');
  if v_html is not null and char_length(v_html) > 200000 then
    raise exception 'The HTML body must be at most 200,000 characters.' using errcode = '22023';
  end if;
  if v_html is not null and v_html ~* '<\s*(script|iframe|object|embed|form)\b|\son[a-z]+\s*=|javascript:' then
    raise exception 'The HTML body may not contain scripts, frames, forms or event handlers.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_content -> 'variables', '[]'::jsonb)) <> 'array' then
    raise exception 'Variables must be a list.' using errcode = '22023';
  end if;
  for v_var in select e from jsonb_array_elements(coalesce(p_content -> 'variables', '[]'::jsonb)) e loop
    v_name := v_var ->> 'name';
    if jsonb_typeof(v_var) <> 'object' or v_name is null or not (v_name = any (private.email_template_variables()))
       or jsonb_typeof(v_var -> 'required') is distinct from 'boolean'
       or (select count(*) from jsonb_object_keys(v_var)) <> 2 then
      raise exception 'Unknown or malformed variable declaration "%".', coalesce(v_name, '?') using errcode = '22023';
    end if;
    v_declared := v_declared || v_name;
  end loop;
  -- Every {{name}} or {{#if name}} must be a known variable. A bare {{else}}
  -- is the conditional's keyword, not a variable; {{#if else}} is still refused.
  for v_match in
    select regexp_matches(v_subject || ' ' || v_text || ' ' || coalesce(v_html, ''),
                          '\{\{\s*(#if\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\}\}', 'g')
  loop
    continue when v_match[1] is null and v_match[2] = 'else';
    if not (v_match[2] = any (private.email_template_variables())) then
      raise exception 'Unknown variable {{%}}.', v_match[2] using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(coalesce(p_content -> 'locked_claims', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_content -> 'locked_claims', '[]'::jsonb)) > 20 then
    raise exception 'Locked claims must be a list of at most 20 statements.' using errcode = '22023';
  end if;
  for v_claim in select e from jsonb_array_elements(coalesce(p_content -> 'locked_claims', '[]'::jsonb)) e loop
    if jsonb_typeof(v_claim) <> 'string' or char_length(v_claim #>> '{}') not between 3 and 500 then
      raise exception 'Each locked claim is a statement of 3 to 500 characters.' using errcode = '22023';
    end if;
  end loop;
  return jsonb_build_object('subject', v_subject, 'text_body', v_text, 'html_body', v_html,
                            'variables', coalesce(p_content -> 'variables', '[]'::jsonb),
                            'locked_claims', coalesce(p_content -> 'locked_claims', '[]'::jsonb));
end;
$$;
