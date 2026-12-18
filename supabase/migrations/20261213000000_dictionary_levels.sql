create table public.field (
  tag text primary key,
  jp text not null
);
insert into public.field (tag, jp) values
  ('algorithm', 'アルゴリズム'), ('network', 'ネットワーク'),
  ('programming', 'プログラミング'), ('database', 'データベース'),
  ('hardware', 'ハードウェア'), ('security', 'セキュリティ'),
  ('ai', '人工知能'), ('other', 'その他');
alter table public.field enable row level security;
revoke all on table public.field from anon, authenticated;
grant select on table public.field to service_role;

alter table public.guild_settings
  add column technical_level smallint not null default 1 check (technical_level between 0 and 3);

-- The existing detail is the default explanation (level 1).
alter table public.dictionary_entries
  add column field_tag text references public.field(tag),
  add column word_level smallint check (word_level between 0 and 4),
  add column detail_0 text check (char_length(detail_0) between 1 and 800),
  add column detail_2 text check (char_length(detail_2) between 1 and 800),
  add column detail_3 text check (char_length(detail_3) between 1 and 800);
