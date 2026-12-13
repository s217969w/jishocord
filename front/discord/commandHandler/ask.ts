import { CacheType, ChatInputCommandInteraction } from 'discord.js';
import { askAI } from '../../../back/AI.js';
import { addWord, getTips } from '../../../back/DB.js';
import { fields, type FieldTag, AiResult, AppResult, DictionaryEntry, DictionaryScope } from '../../../back/interface.js';
import { fieldSchema, neutralizeDiscordMentions } from '../../../back/validation.js';

export type GenerateResult =
  | { type: 'found'; entry: DictionaryEntry; technicalLevel: number }
  | { type: 'already_exists'; entry: DictionaryEntry; technicalLevel: number }
  | { type: 'not_explainable' }
  | { type: 'temporary_error'; message: string };

export async function generateData(
  word: string,
  guildId: string | null,
  discordUserId?: string,
  { registrationScope, fieldTag = null }: { registrationScope?: DictionaryScope; fieldTag?: FieldTag | null } = {},
): Promise<GenerateResult> {
  const found = await getTips(word, guildId);
  if (!found.ok) return { type: 'temporary_error', message: found.message };
  const { entry, technicalLevel } = found.value;
  if (entry) return { type: registrationScope ? 'already_exists' : 'found', entry, technicalLevel };

  const generated = await askAI(word, fieldTag);
  if (generated.type === 'not_explainable') return { type: 'not_explainable' };
  if (generated.type !== 'generated') return aiFailureToUi(generated);
  const saved = await addWord(generated.entry, { guildId, discordUserId }, registrationScope ?? 'public');
  if (!saved.ok) return saveFailureToUi(saved);
  return { type: 'found', entry: saved.value, technicalLevel };
}

function aiFailureToUi(result: Exclude<AiResult, { type: 'generated' } | { type: 'not_explainable' }>): GenerateResult {
  if (result.type === 'rate_limited') {
    return { type: 'temporary_error', message: 'ただいま説明の生成が混み合っています。少し待ってから試してね。' };
  }
  if (result.type === 'timeout') {
    return { type: 'temporary_error', message: '説明の生成が時間内に終わりませんでした。もう一度試してね。' };
  }
  if (result.type === 'unavailable') {
    return {
      type: 'temporary_error',
      message: 'いまAIが混み合っているみたい。少し待ってから、もう一度試してね。',
    };
  }
  return { type: 'temporary_error', message: '説明を生成できませんでした。時間をおいて試してね。' };
}

function saveFailureToUi(result: Extract<AppResult<DictionaryEntry>, { ok: false }>): GenerateResult {
  if (result.error === 'duplicate') {
    return { type: 'temporary_error', message: '同じ単語が先に登録されました。もう一度検索してね。' };
  }
  return { type: 'temporary_error', message: '説明は作れましたが、保存できませんでした。時間をおいて試してね。' };
}

export function makeReply(data: DictionaryEntry, level: number): string {
  let description = `${data.word}【${data.pronounce}】\n\n`;
  if (data.fullWord !== null) {
    description += data.fullWord;
    if (data.Japanese !== null) description += `, ${data.Japanese}`;
    description += '\n\n';
  }
  if (data.fieldTag) description += `小分野: ${fields[data.fieldTag]}\n`;
  //if (data.wordLevel !== null) description += `単語レベル: ${data.wordLevel}\n`;
  const detail = data.details[level];
  description += `${data.summary}\n${detail ?? data.details[1]}`;
  if (detail == null) description += '\n※指定レベルの説明は未登録のため、標準の説明を表示しています。';
  if (data.status !== 'approved') {
    if (data.canonicalWordCandidate) {
      description += `\n正規語候補: ${data.canonicalWordCandidate}`;
    }
    if (data.aliasCandidates.length) {
      description += `\n表記ゆれ候補: ${data.aliasCandidates.join(', ')}`;
    }
    description += '\n※これはAIで作った未承認の説明だよ。権限のある人が内容を確認してね。';
  }
  return neutralizeDiscordMentions(description);
}

export async function onAsked(interaction: ChatInputCommandInteraction<CacheType>): Promise<void> {
  await interaction.deferReply({ flags: 'Ephemeral' });
  const word = interaction.options.getString('word', true);
  const fieldTag = fieldSchema.nullable().parse(interaction.options.getString('field'));
  const result = await generateData(word, interaction.guildId, interaction.user.id, { fieldTag });
  if (result.type === 'not_explainable') {
    await interaction.editReply('ごめんなさい、その言葉は説明できなかったよ。');
    return;
  }
  if (result.type === 'temporary_error') {
    await interaction.editReply(result.message);
    return;
  }
  await interaction.editReply({ content: makeReply(result.entry, interaction.options.getInteger('level') ?? result.technicalLevel), allowedMentions: { parse: [] } });
}
