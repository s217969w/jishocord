alter table public.submission_events add column notify_after timestamptz not null default now();
create index submission_events_notify_idx on public.submission_events(notify_after)
  where event_type='notify_admin' and result='queued';

alter table public.web_access_tokens add column session_hash text unique;
alter table public.dictionary_entries
  drop constraint dictionary_entries_status_check,
  add check (status in ('draft','pending','approved','rejected','deleted')),
  add column previous_status text,
  add column web_revision jsonb,
  add column ai_review jsonb;

-- Keep reviewed aliases available for restoration without reserving their names.
create function public.archive_dictionary_entry() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'deleted' and old.status <> 'deleted' then
    new.previous_status := old.status;
    if old.status = 'approved' then
      select coalesce(jsonb_agg(alias order by alias), '[]') into new.alias_candidates
        from public.word_aliases where entry_id = old.id;
    end if;
    delete from public.word_aliases where entry_id = old.id;
  end if;
  if new.status = 'approved' and new.scope = 'public' and new.web_revision is not null
    and (new.ai_review->>'passed') is distinct from 'true' then
    raise exception 'ai_review_required';
  end if;
  return new;
end;
$$;
create trigger archive_dictionary_entry before update of status on public.dictionary_entries
for each row execute function public.archive_dictionary_entry();

-- Web mutations write the named action and authenticated actor once.
drop trigger dictionary_entries_audit on public.dictionary_entries;
create trigger dictionary_entries_audit after insert or update or delete on public.dictionary_entries
for each row when (current_setting('jisho.web_action',true) is distinct from 'on')
execute function public.audit_dictionary_change();

-- One transaction binds submission, audit, notification and consumption of the add link.
create function public.web_change(
  p_session text, p_action text, p_scope text, p_id uuid, p_version timestamptz,
  p_input jsonb, p_review jsonb, p_reason text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  ticket public.web_access_tokens;
  settings public.guild_settings;
  entry public.dictionary_entries;
  changes public.dictionary_entries;
  target_guild text;
  next_status text;
  snapshot jsonb;
  names text[];
  prior_audit_setting text := current_setting('jisho.web_action',true);
begin
  select * into ticket from public.web_access_tokens
    where session_hash = p_session and revoked_at is null and expires_at > clock_timestamp()
      and (purpose = 'manage' or used_at is null) for update;
  if not found or (ticket.purpose = 'add' and p_action <> 'create') then
    raise exception 'invalid_session';
  end if;
  select * into strict settings from public.guild_settings where guild_id = ticket.guild_id for share;
  if settings.blocked_at is not null or p_scope not in ('local','public')
    or (p_scope = 'local' and not settings.local_dictionary_enabled)
    or (p_scope = 'public' and ticket.purpose = 'manage' and not settings.public_approval_enabled)
    or (p_scope = 'public' and p_action = 'create' and not settings.public_submission_enabled)
    then raise exception 'scope_denied'; end if;
  target_guild := case when p_scope = 'local' then ticket.guild_id end;
  perform pg_advisory_xact_lock(hashtextextended(coalesce(target_guild, 'public'), 0));

  perform set_config('jisho.web_action','on',true);

  if p_action <> 'create' then
    select * into entry from public.dictionary_entries where id = p_id
      and scope = p_scope and guild_id is not distinct from target_guild for update;
    if not found or entry.updated_at is distinct from p_version then raise exception 'stale_entry'; end if;
    if (p_action = 'restore') <> (entry.status = 'deleted') then raise exception 'invalid_transition'; end if;
  end if;

  if p_action in ('create','edit') then
    changes := jsonb_populate_record(null::public.dictionary_entries, p_input);
    select array_agg(lower(regexp_replace(normalize(trim(value), NFKC), '\s+', ' ', 'g')))
      into names from jsonb_array_elements_text(changes.alias_candidates ||
        jsonb_build_array(changes.word, changes.canonical_word_candidate));
    if exists (select 1 from public.dictionary_entries e where e.scope = p_scope
      and e.guild_id is not distinct from target_guild and e.id is distinct from entry.id
      and e.status in ('approved','pending') and e.normalized_word = any(names))
      or exists (select 1 from public.word_aliases a where a.scope = p_scope
        and a.guild_id is not distinct from target_guild and a.entry_id is distinct from entry.id
        and a.normalized_alias = any(names))
      then raise exception 'duplicate_word'; end if;
    if p_scope = 'public' and (jsonb_typeof(p_review->'passed') is distinct from 'boolean'
      or nullif(p_review->>'reason','') is null) then raise exception 'ai_review_required'; end if;
    next_status := case when p_scope = 'public' and not (p_review->>'passed')::boolean
      then 'rejected' else 'pending' end;
    if p_action = 'create' then
      insert into public.dictionary_entries (scope,guild_id,word,normalized_word,pronounce,full_word,japanese,
        field_tag,word_level,summary,detail_0,detail,detail_2,detail_3,canonical_word_candidate,alias_candidates,
        source,status,created_by_discord_user_id,web_revision,ai_review)
      values (p_scope,target_guild,changes.word,changes.normalized_word,changes.pronounce,changes.full_word,changes.japanese,
        changes.field_tag,changes.word_level,changes.summary,changes.detail_0,changes.detail,changes.detail_2,changes.detail_3,
        changes.canonical_word_candidate,changes.alias_candidates,'human',next_status,ticket.discord_user_id,'{}',p_review)
      returning * into entry;
    else
      snapshot := to_jsonb(entry) - array['web_revision','ai_review'];
      delete from public.word_aliases where entry_id = entry.id;
      update public.dictionary_entries set word=changes.word,normalized_word=changes.normalized_word,
        pronounce=changes.pronounce,full_word=changes.full_word,japanese=changes.japanese,field_tag=changes.field_tag,
        word_level=changes.word_level,summary=changes.summary,detail_0=changes.detail_0,detail=changes.detail,
        detail_2=changes.detail_2,detail_3=changes.detail_3,canonical_word_candidate=changes.canonical_word_candidate,
        alias_candidates=changes.alias_candidates,status=next_status,source='human',web_revision=snapshot,
        ai_review=p_review,reviewed_at=null,review_comment=null,reviewed_by_discord_user_id=null
        where id=entry.id returning * into entry;
    end if;
    insert into public.submission_events(event_type,entry_id,guild_id,discord_user_id,result,metadata)
      values ('web_' || p_action,entry.id,ticket.guild_id,ticket.discord_user_id,next_status,
        coalesce(p_review,'{}'));
    if p_scope='local' then
      insert into public.submission_events(event_type,entry_id,guild_id,result)
        values ('notify_admin',entry.id,ticket.guild_id,'queued');
    end if;
  elsif p_action='approve' then
    perform public.approve_dictionary_entry(entry.id,ticket.discord_user_id);
  elsif p_action='reject' and entry.status='pending' and length(trim(p_reason)) between 1 and 1000 then
    update public.dictionary_entries set status='rejected',review_type='human',review_comment=p_reason,
      reviewed_at=now(), reviewed_by_discord_user_id=ticket.discord_user_id where id=entry.id;
  elsif p_action='delete' then
    update public.dictionary_entries set status='deleted' where id=entry.id;
  elsif p_action='restore' then
    if exists (select 1 from public.dictionary_entries e where e.id <> entry.id and e.scope=p_scope
      and e.guild_id is not distinct from target_guild and e.status in ('pending','approved')
      and e.normalized_word=entry.normalized_word) then raise exception 'duplicate_word'; end if;
    update public.dictionary_entries set status=case when previous_status='approved' then 'pending' else previous_status end,
      previous_status=null where id=entry.id;
    if entry.previous_status='approved' then perform public.approve_dictionary_entry(entry.id,ticket.discord_user_id); end if;
  else raise exception 'invalid_transition';
  end if;
  insert into public.audit_logs(action,entry_id,guild_id,actor_discord_user_id,scope,details)
    values ('web_' || p_action,entry.id,target_guild,ticket.discord_user_id,p_scope,
      jsonb_build_object('word',entry.word,'result','success'));
  if ticket.purpose='add' then update public.web_access_tokens set used_at=now() where id=ticket.id; end if;
  perform set_config('jisho.web_action',coalesce(prior_audit_setting,''),true);
  return entry.id;
end;
$$;
revoke all on function public.web_change(text,text,text,uuid,timestamptz,jsonb,jsonb,text) from public, anon, authenticated;
grant execute on function public.web_change(text,text,text,uuid,timestamptz,jsonb,jsonb,text) to service_role;


-- Count attempts before starting paid AI review. This limit is shared across web processes.
create index submission_events_web_attempt_idx on public.submission_events(discord_user_id,created_at)
  where event_type = 'web_attempt';
create function public.web_allow_attempt(p_ticket uuid) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  ticket public.web_access_tokens;
begin
  select * into ticket from public.web_access_tokens where id=p_ticket and session_hash is not null
    and revoked_at is null and expires_at>clock_timestamp() and (purpose='manage' or used_at is null);
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(ticket.discord_user_id,1));
  if (select count(*) from public.submission_events where event_type='web_attempt'
    and discord_user_id=ticket.discord_user_id and created_at>now()-interval '1 minute') >= 12 then
    if not exists(select 1 from public.submission_events where event_type='rate_limited'
      and discord_user_id=ticket.discord_user_id and created_at>now()-interval '1 minute') then
      insert into public.submission_events(event_type,guild_id,discord_user_id,result)
        values ('rate_limited',ticket.guild_id,ticket.discord_user_id,'denied');
    end if;
    return false;
  end if;
  insert into public.submission_events(event_type,guild_id,discord_user_id,result)
    values ('web_attempt',ticket.guild_id,ticket.discord_user_id,'allowed');
  return true;
end;
$$;
revoke all on function public.web_allow_attempt(uuid) from public, anon, authenticated;
grant execute on function public.web_allow_attempt(uuid) to service_role;
