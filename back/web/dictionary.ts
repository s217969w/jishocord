import { z } from 'zod';
import { supabase } from '../DB.js';
import { reviewSubmission } from '../AI.js';
import type { WebSession, GuildSettings } from '../interface.js';
import { webInputSchema, webEditSchema, normalizeWord, sanitizeAliasCandidates } from '../validation.js';
import { permits, invalidLink, WebError } from './policy.js';

const scopeSchema = z.enum(['local', 'public']);
const actionSchema = z
  .object({
    action: z.enum(['create', 'edit', 'delete', 'restore', 'approve', 'reject']),
    scope: scopeSchema,
    id: z.uuid().optional(),
    version: z.iso.datetime({ offset: true }).optional(),
    input: z.unknown().optional(),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();
export async function change(session: WebSession, settings: GuildSettings, hash: string, body: unknown) {
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) throw new WebError(400, '操作内容を確認してください。');
  const { action, scope, input, id, version, reason } = parsed.data;
  if (session.purpose === 'add' && action !== 'create') throw invalidLink();
  if (!permits(settings, session.purpose, scope, action === 'create'))
    throw new WebError(403, 'この辞書を操作できません。');
  if (action !== 'create' && (!id || !version)) throw new WebError(400, '対象の用語を確認してください。');
  if (action === 'reject' && !reason) throw new WebError(400, '却下理由が必要です。');
  let values, review;
  if (action === 'create' || action === 'edit') {
    const entry = (action === 'create' ? webInputSchema : webEditSchema).safeParse(input);
    if (!entry.success) throw new WebError(400, '読み方・必須項目・文字数を確認してください。');
    const v = entry.data;
    values = {
      word: v.word,
      normalized_word: normalizeWord(v.word),
      pronounce: v.pronounce,
      full_word: v.fullWord,
      japanese: v.Japanese,
      summary: v.summary,
      field_tag: v.fieldTag,
      word_level: v.wordLevel,
      detail_0: v.details[0],
      detail: v.details[1],
      detail_2: v.details[2],
      detail_3: v.details[3],
      canonical_word_candidate: v.canonicalWord,
      alias_candidates: sanitizeAliasCandidates(v.canonicalWord, v.word, v.aliases),
    };
    if (scope === 'public') review = await reviewSubmission(v);
  }
  const { data, error } = await supabase.rpc('web_change', {
    p_session: hash,
    p_action: action,
    p_scope: scope,
    p_id: id ?? null,
    p_version: version ?? null,
    p_input: values ?? null,
    p_reason: reason ?? null,
    p_review: review ?? null,
  });
  if (error) {
    if (error.message.includes('invalid_session')) throw invalidLink();
    if (error.message.includes('scope_denied')) throw new WebError(403, 'この辞書を操作できません。');
    if (/duplicate|conflict|limit|transition|stale|pending_entry|ai_review_required/i.test(error.message)) {
      throw new WebError(409, '保存できませんでした。一覧を更新し、重複・登録上限・審査状態を確認してください。');
    }
    throw error;
  }
  return {
    id: data,
    message:
      review && !review.passed
        ? 'AI確認で要修正になりました。' + review.reason
        : action === 'create' || action === 'edit'
          ? scope === 'local'
            ? 'サーバー管理者の承認待ちです。'
            : 'AI確認を通過し、運営の最終承認待ちです。'
          : '操作を保存しました。',
  };
}

export async function list(session: WebSession, settings: GuildSettings, url: URL, kind: string) {
  const scope = scopeSchema.safeParse(url.searchParams.get('scope'));
  if (!scope.success || !permits(settings, session.purpose, scope.data)) throw invalidLink();
  const local = scope.data === 'local';
  if (kind !== 'suggest' && session.purpose !== 'manage') throw invalidLink();
  const page = Math.max(0, Math.min(100000, Math.trunc(Number(url.searchParams.get('page'))) || 0));
  const search = (url.searchParams.get('q') ?? '').slice(0, 80).replace(/[\\%_]/gu, '\\$&');
  if (kind === 'audit') {
    let query = supabase
      .from('audit_logs')
      .select('id,created_at,action,actor_discord_user_id,details,entry_id', { count: 'exact' })
      .eq('scope', scope.data);
    query = local ? query.eq('guild_id', session.guild_id) : query.is('guild_id', null);
    const action = url.searchParams.get('action');
    if (action) query = query.eq('action', action);
    const since = url.searchParams.get('since');
    if (since && /^\d{4}-\d{2}-\d{2}$/.test(since)) query = query.gte('created_at', since);
    const result = await query.order('id', { ascending: false }).range(page * 20, page * 20 + 19);
    if (result.error) throw result.error;
    return { rows: result.data, total: result.count };
  }
  let query = supabase
    .from('dictionary_entries')
    .select(kind === 'suggest' ? 'word' : '*,word_aliases(alias)', { count: 'exact' })
    .eq('scope', scope.data);
  query = local ? query.eq('guild_id', session.guild_id) : query.is('guild_id', null);
  if (kind === 'suggest') query = query.eq('status', 'approved');
  const status = url.searchParams.get('status');
  if (kind !== 'suggest' && status) query = query.eq('status', status);
  if (search) query = query.ilike('normalized_word', '%' + normalizeWord(search) + '%');
  if (url.searchParams.has('id')) query = query.eq('id', url.searchParams.get('id'));
  const result = await query
    .order('updated_at', { ascending: url.searchParams.get('order') === 'asc' })
    .order('id')
    .range(page * 20, page * 20 + (kind === 'suggest' ? 4 : 19));
  if (result.error) throw result.error;
  return { rows: result.data, total: result.count };
}

export async function localUsage(guild: string) {
  const result = await supabase
    .from('dictionary_entries')
    .select('id', { count: 'exact', head: true })
    .eq('scope', 'local')
    .eq('guild_id', guild)
    .in('status', ['pending', 'approved']);
  if (result.error) throw result.error;
  return result.count;
}
