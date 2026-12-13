import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatInputCommandInteraction } from 'discord.js';

test('/ask selects the requested, guild, or legacy explanation on a dictionary hit', async (t) => {
  process.env.SUPABASE_URL = 'https://dictionary.invalid';
  process.env.SUPABASE_SECRET_KEY = 'test-key';
  let beginnerDetail: string | null = '初学者向け本文';
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    assert.equal(url.hostname, 'dictionary.invalid');
    if (url.pathname.endsWith('/guild_settings')) {
      return Response.json({ technical_level: 3, local_dictionary_enabled: false });
    }
    assert.ok(url.pathname.endsWith('/dictionary_entries'));
    return Response.json([{
      word: 'BFS', pronounce: 'びーえふえす', full_word: null, japanese: null, summary: '概要',
      field_tag: 'algorithm', word_level: 2, detail_0: beginnerDetail, detail: '従来の本文',
      detail_2: null, detail_3: '経験者向け本文', status: 'approved',
    }]);
  });
  const { onAsked } = await import('../front/discord/commandHandler/ask.js');
  async function ask(level: number | null, guildId: string | null) {
    let reply = '';
    await onAsked({
      guildId, user: { id: 'user' },
      options: { getString: (name: string) => name === 'word' ? 'BFS' : null, getInteger: () => level },
      deferReply: async () => {},
      editReply: async (message: { content: string }) => { reply = message.content; },
    } as unknown as ChatInputCommandInteraction);
    return reply;
  }
  assert.match(await ask(null, 'guild'), /経験者向け本文/);
  assert.match(await ask(0, 'guild'), /小分野: アルゴリズム[\s\S]*単語レベル: 2[\s\S]*初学者向け本文/);
  assert.match(await ask(null, null), /従来の本文/);
  beginnerDetail = null;
  assert.match(await ask(0, 'guild'), /従来の本文[\s\S]*未登録/);
});
