import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dictionaryInputSchema,
  neutralizeDiscordMentions,
  normalizeWord,
  sanitizeAliasCandidates,
} from '../back/validation.js';

const valid = {
  word: 'BFS',
  pronounce: 'びーえふえす',
  fullWord: 'Breadth First Search',
  Japanese: '幅優先探索',
  summary: '探索アルゴリズムのひとつだよ。',
  details: ['初学者向け', '入門向け', '基礎', '発展'],
  fieldTag: 'algorithm',
  wordLevel: 2,
  canonicalWord: 'BFS',
  aliases: ['bfs', 'ビーエフエス'],
};

test('入力上限と不可視文字を検証する', () => {
  assert.equal(dictionaryInputSchema.safeParse(valid).success, true);
  assert.equal(dictionaryInputSchema.safeParse({ ...valid, word: 'x'.repeat(81) }).success, false);
  assert.equal(dictionaryInputSchema.safeParse({ ...valid, word: 'BF\u200bS' }).success, false);
});

test('表記ゆれ候補を正規化して重複・正規語と同一の候補を除く', () => {
  assert.deepEqual(
    sanitizeAliasCandidates('BFS', 'ｂｆｓ', ['BFS', ' ビーエフエス ', 'ビーエフエス', '幅優先探索']),
    ['ビーエフエス', '幅優先探索'],
  );
  assert.equal(
    dictionaryInputSchema.safeParse({ ...valid, aliases: ['a', 'b', 'c', 'd', 'e'] }).success,
    false,
  );
});

test('検索語をNFKC・小文字・空白統一で正規化する', () => {
  assert.equal(normalizeWord('  ＢＦＳ  Test  '), 'bfs test');
  assert.equal(normalizeWord('C++'), 'c++');
});

test('Discordメンションを無効化する', () => {
  assert.equal(neutralizeDiscordMentions('@everyone'), '@\u200beveryone');
});

test('分類と4段階の説明を検証する', () => {
  for (const wordLevel of [0, 4]) {
    assert.equal(dictionaryInputSchema.safeParse({ ...valid, wordLevel }).success, true);
  }
  for (const changes of [
    { wordLevel: -1 }, { wordLevel: 5 }, { wordLevel: 1.5 }, { fieldTag: 'unknown' },
    { details: valid.details.slice(1) }, { details: [...valid.details, '余分'] },
    { details: ['', ...valid.details.slice(1)] },
    { details: [...valid.details.slice(1), '長'.repeat(801)] },
  ]) {
    assert.equal(dictionaryInputSchema.safeParse({ ...valid, ...changes }).success, false);
  }
});
