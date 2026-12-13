-- Run against a disposable database with all migrations applied.
begin;
do $$
declare
  created uuid;
  updated timestamptz;
  input jsonb := '{"word":"BFS","normalized_word":"bfs","pronounce":"びーえふえす","summary":"概要","detail":"詳細",
    "detail_0":"初学者向け","detail_2":"学生向け","detail_3":"経験者向け","field_tag":"algorithm","word_level":2,
    "canonical_word_candidate":"BFS","alias_candidates":["幅優先探索"]}';
begin
  insert into public.guild_settings(guild_id,public_approval_enabled,public_submission_enabled)
    values ('test-A',true,true),('test-B',false,false);
  insert into public.web_access_tokens(token_hash,session_hash,guild_id,discord_user_id,purpose,expires_at)
    values ('add-test','add-session','test-A','poster','add',now()+interval '10 minutes'),
      ('manage-test','manage-session','test-A','owner','manage',now()+interval '10 minutes'),
      ('other-test','other-session','test-B','other','manage',now()+interval '10 minutes');
  for i in 1..12 loop
    if not public.web_allow_attempt((select id from public.web_access_tokens where session_hash='manage-session'))
      then raise exception 'rate limit applied too soon'; end if;
  end loop;
  if public.web_allow_attempt((select id from public.web_access_tokens where session_hash='manage-session'))
    then raise exception 'rate limit missing'; end if;
  created := public.web_change('add-session','create','local',null,null,input,null,null);
  if not exists(select from public.dictionary_entries where id=created and status='pending' and guild_id='test-A')
    or not exists(select from public.submission_events where entry_id=created and event_type='notify_admin') then
    raise exception 'submission or notification missing';
  end if;
  begin
    perform public.web_change('add-session','create','local',null,null,input,null,null);
    raise exception 'reused add link';
  exception when raise_exception then if sqlerrm <> 'invalid_session' then raise; end if; end;
  select updated_at into updated from public.dictionary_entries where id=created;
  begin
    perform public.web_change('other-session','approve','local',created,updated,null,null,null);
    raise exception 'cross guild mutation';
  exception when raise_exception then if sqlerrm <> 'stale_entry' then raise; end if; end;
  perform public.web_change('manage-session','approve','local',created,updated,null,null,null);
  if not exists(select from public.word_aliases where entry_id=created) then raise exception 'alias missing'; end if;
  select updated_at into updated from public.dictionary_entries where id=created;
  perform public.web_change('manage-session','delete','local',created,updated,null,null,null);
  if exists(select from public.word_aliases where entry_id=created) then raise exception 'deleted alias visible'; end if;
  select updated_at into updated from public.dictionary_entries where id=created;
  perform public.web_change('manage-session','restore','local',created,updated,null,null,null);
  if not exists(select from public.word_aliases where entry_id=created)
    or not exists(select from public.audit_logs where action='web_restore' and actor_discord_user_id='owner')
    then raise exception 'restore or audit failed'; end if;
  select updated_at into updated from public.dictionary_entries where id=created;
  perform public.web_change('manage-session','edit','local',created,updated,input||'{"summary":"変更済み"}',null,null);
  if not exists(select from public.dictionary_entries where id=created and status='pending'
    and web_revision->>'summary'='概要') then raise exception 'revision missing'; end if;
  select updated_at into updated from public.dictionary_entries where id=created;
  perform public.web_change('manage-session','reject','local',created,updated,null,null,'修正してください');
  begin
    perform public.web_change('other-session','create','public',null,null,input,null,null);
    raise exception 'public scope should be disabled';
  exception when raise_exception then if sqlerrm <> 'scope_denied' then raise; end if; end;
  created := public.web_change('manage-session','create','public',null,null,input,'{"passed":true,"reason":"確認済み"}',null);
  if not exists(select from public.dictionary_entries where id=created and guild_id is null and status='pending'
    and ai_review->>'reason'='確認済み') then raise exception 'AI review bypassed human approval'; end if;
  select updated_at into updated from public.dictionary_entries where id=created;
  perform public.web_change('manage-session','edit','public',created,updated,input,'{"passed":false,"reason":"要修正"}',null);
  if not exists(select from public.dictionary_entries where id=created and status='rejected') then raise exception 'failed review state'; end if;
end;
$$;
rollback;
