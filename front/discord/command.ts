import {
  CacheType,
  Interaction,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
} from 'discord.js';
import { approve, deleteWord, editWord, setTechnicalLevel } from '../../back/DB.js';
import { audienceLevels, fields, DictionaryScope, EditDetails, Envs } from '../../back/interface.js';
import { makeReply, onAsked, generateData } from './commandHandler/ask.js';
import { unapprovedListUp } from './commandHandler/unapproved.js';

import { issueWebLink } from '../../back/web/access.js';

const scopeOption = (option: import('discord.js').SlashCommandStringOption) =>
  option
    .setName('scope')
    .setDescription('辞書の範囲')
    .setRequired(true)
    .addChoices({ name: 'ローカル', value: 'local' }, { name: 'パブリック', value: 'public' });

const fieldChoices = Object.entries(fields).map(([value, name]) => ({ name, value }));
const levelChoices = audienceLevels.map((name, value) => ({ name: `${value} ${name}`, value }));

const commands = [
  new SlashCommandBuilder().setName('add').setDescription('辞書への用語登録フォームを開きます'),
  new SlashCommandBuilder().setName('manage').setDescription('辞書の管理画面を開きます')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('ping').setDescription('Replies with Pong!'),
  new SlashCommandBuilder()
    .setName('ask')
    .setDescription('技術用語の説明を表示します')
    .addStringOption((option) => option.setName('word').setDescription('調べたい単語').setRequired(true))
    .addStringOption((option) => option.setName('field').setDescription('新規生成時の小分野（省略時はAIが選択）').addChoices(...fieldChoices))
    .addIntegerOption((option) => option.setName('level').setDescription('説明の技術レベル（省略時はサーバー設定）').addChoices(...levelChoices)),
  new SlashCommandBuilder()
    .setName('server-level').setDescription('サーバーの説明レベルを設定します')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addIntegerOption((option) => option.setName('level').setDescription('説明の技術レベル').setRequired(true).addChoices(...levelChoices)),
  new SlashCommandBuilder().setName('unapproved').setDescription('未承認の単語リストを表示します'),
  new SlashCommandBuilder()
    .setName('register')
    .setDescription('AIで辞書への登録候補を作成します')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) => option.setName('word').setDescription('登録する単語').setRequired(true))
    .addStringOption(scopeOption),
  new SlashCommandBuilder()
    .setName('approve')
    .setDescription('指定した用語説明を承認します')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) => option.setName('word').setDescription('承認する単語').setRequired(true))
    .addStringOption(scopeOption),
  new SlashCommandBuilder()
    .setName('edit')
    .setDescription('技術用語の説明を編集します')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) => option.setName('word').setDescription('編集する単語').setRequired(true))
    .addStringOption(scopeOption)
    .addStringOption((option) => option.setName('pronounce').setDescription('読み方'))
    .addStringOption((option) => option.setName('fullword').setDescription('正式名称'))
    .addStringOption((option) => option.setName('japanese').setDescription('正式名称の日本語表記'))
    .addStringOption((option) => option.setName('summary').setDescription('概要文'))
    .addStringOption((option) => option.setName('detail').setDescription('指定レベルの説明文（標準は1）'))
    .addIntegerOption((option) => option.setName('detail-level').setDescription('編集する説明のレベル').addChoices(...levelChoices))
    .addIntegerOption((option) => option.setName('word-level').setDescription('単語のレベル').setMinValue(0).setMaxValue(4))
    .addStringOption((option) => option.setName('field').setDescription('小分野')
      .addChoices(...fieldChoices))
    .addStringOption((option) => option.setName('canonicalword').setDescription('承認時に使う正規語候補'))
    .addStringOption((option) => option.setName('aliases').setDescription('表記ゆれ候補（カンマ区切り、最大4件）')),
  new SlashCommandBuilder()
    .setName('delete')
    .setDescription('技術用語の説明を削除します')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) => option.setName('word').setDescription('削除する単語').setRequired(true))
    .addStringOption(scopeOption),
].map((command) => command.toJSON());

export async function registerCommands(rest: REST, envs: Envs): Promise<void> {
  if (!envs.clientId) throw new Error('DISCORD_CLIENT_ID が未登録です');

  await rest.put(Routes.applicationCommands(envs.clientId),{ body: [] },);

  if (envs.commandRegistration === 'guild') {
    if (!envs.guildId) throw new Error('guild登録には DISCORD_GUILD_ID が必要です');
    await rest.put(Routes.applicationGuildCommands(envs.clientId, envs.guildId), { body: commands });
  } else {
    await rest.put(Routes.applicationCommands(envs.clientId), { body: commands });
  }
  console.log(`スラッシュコマンドを${envs.commandRegistration}登録しました`);
}

function scopeOf(interaction: Extract<Interaction<CacheType>, { commandName: string }>): DictionaryScope {
  if (!interaction.isChatInputCommand()) return 'public';
  return interaction.options.getString('scope', true) as DictionaryScope;
}

export async function interactionHandler(interaction: Interaction<CacheType>): Promise<void> {
  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === 'ping') {
      await interaction.reply({ content: 'pong!', flags: 'Ephemeral' });
      return;
    }
    if (interaction.commandName === 'ask') return await onAsked(interaction);
    if (interaction.commandName === 'unapproved') return await unapprovedListUp(interaction);

    if (interaction.commandName === 'add' || interaction.commandName === 'manage') {
      if (!interaction.guildId || (interaction.commandName === 'manage' &&
          !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild))) {
        await interaction.reply({ content: '対象サーバーまたは管理権限を確認できません。', flags: 'Ephemeral' });
        return;
      }
      await interaction.deferReply({ flags: 'Ephemeral' });
      const url = await issueWebLink(interaction.guildId, interaction.user.id, interaction.commandName);
      await interaction.editReply(`[辞書のフォームを開く](${url})（15分間有効・本人のみ）`);
      return;
    }

    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'この操作には「サーバー管理」権限が必要です。', flags: 'Ephemeral' });
      return;
    }
    if (interaction.commandName === 'server-level') {
      if (!interaction.guildId) {
        await interaction.reply({ content: 'サーバー内で使用してください。', flags: 'Ephemeral' });
        return;
      }
      const level = interaction.options.getInteger('level', true);
      const result = await setTechnicalLevel(interaction.guildId, level);
      await interaction.reply({ content: result.ok ? `サーバーの説明レベルを${level}に設定しました。` : result.message, flags: 'Ephemeral' });
      return;
    }
    const word = interaction.options.getString('word', true);
    const scope = scopeOf(interaction);
    const context = { guildId: interaction.guildId, discordUserId: interaction.user.id };
    if (interaction.commandName === 'register') {
      await interaction.deferReply({ flags: 'Ephemeral' });
      const result = await generateData(word, interaction.guildId, interaction.user.id, { registrationScope: scope });
      const content = result.type === 'found'
        ? `${makeReply(result.entry, result.technicalLevel)}\n\n登録候補を作成しました。内容を確認して \`/approve\` してください。`
        : result.type === 'already_exists'
          ? `${makeReply(result.entry, result.technicalLevel)}\n\nこの表記は既存の承認済み項目に登録されています。`
        : result.type === 'not_explainable'
          ? 'その言葉の登録候補は作成できませんでした。'
          : result.message;
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === 'approve') {
      const result = await approve(word, context, scope);
      await interaction.reply({ content: result.ok ? `${word}の説明を承認しました。` : result.message, flags: 'Ephemeral' });
      return;
    }
    if (interaction.commandName === 'edit') {
      const details: EditDetails = {
        word,
        pronounce: interaction.options.getString('pronounce'),
        fullWord: interaction.options.getString('fullword'),
        Japanese: interaction.options.getString('japanese'),
        summary: interaction.options.getString('summary'),
        detailLevel: interaction.options.getInteger('detail-level'),
        fieldTag: interaction.options.getString('field'),
        wordLevel: interaction.options.getInteger('word-level'),
        detail: interaction.options.getString('detail'),
        canonicalWord: interaction.options.getString('canonicalword'),
        aliases: interaction.options.getString('aliases')?.split(',').map((alias) => alias.trim()).filter(Boolean) ?? null,
      };
      const result = await editWord(details, context, scope);
      await interaction.reply({ content: result.ok ? `${word}の説明を編集しました。` : result.message, flags: 'Ephemeral' });
      return;
    }
    if (interaction.commandName === 'delete') {
      const result = await deleteWord(word, context, scope);
      await interaction.reply({ content: result.ok ? `${word}の説明を削除しました。` : result.message, flags: 'Ephemeral' });
    }
  } catch (error) {
    console.error('スラッシュコマンド処理中に問題が発生しました:', error);
    const message = { content: 'エラーが発生しました。時間をおいて試してください。', flags: 'Ephemeral' as const };
    if (interaction.replied || interaction.deferred) await interaction.followUp(message);
    else await interaction.reply(message);
  }
}
