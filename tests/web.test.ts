import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPost, permits, rateLimiter } from '../back/web/policy.js';
import type { GuildSettings } from '../back/interface.js';

const settings: GuildSettings = {
  guildId: 'A',
  technicalLevel: 1,
  localDictionaryEnabled: true,
  localEntryLimit: 50,
  publicSubmissionEnabled: true,
  publicApprovalEnabled: false,
  blockedAt: null,
  blockedReason: null,
};

test('投稿と審査のスコープを個別に確認する', () => {
  assert.equal(permits(settings, 'add', 'public'), true);
  assert.equal(permits(settings, 'manage', 'public'), false);
  assert.equal(permits({ ...settings, blockedAt: 'today' }, 'add', 'local'), false);
  const reviewOnly = { ...settings, publicApprovalEnabled: true, publicSubmissionEnabled: false };
  assert.equal(permits(reviewOnly, 'manage', 'public'), true);
  assert.equal(permits(reviewOnly, 'manage', 'public', true), false);
});

test('変更要求は同一オリジンと専用ヘッダーの両方を確認する', () => {
  const origin = 'https://jisho.example';
  assert.doesNotThrow(() => checkPost(origin, origin, '1'));
  assert.throws(() => checkPost(undefined, origin, '1'));
  assert.throws(() => checkPost('https://another.example', origin, '1'));
  assert.throws(() => checkPost(origin, origin, undefined));
});

test('レート制限は利用者ごとに適用する', () => {
  const check = rateLimiter(2, 60000);
  check('A');
  check('A');
  assert.throws(() => check('A'));
  assert.doesNotThrow(() => check('B'));
});

test('無効・使用済み・利用者不一致のURLで同じ画面へ戻り、セッションを発行しない', async (t) => {
  process.env.SUPABASE_URL = 'https://jisho-test.invalid';
  process.env.SUPABASE_SECRET_KEY = 'test-only';
  process.env.DISCORD_CLIENT_ID = 'test-client';
  const { IncomingMessage, ServerResponse } = await import('node:http');
  const { Socket } = await import('node:net');
  const { webServer } = await import('../back/web/server.js');
  const server = webServer('https://jisho.example');
  async function get(url: string, cookie = '') {
    const req = new IncomingMessage(new Socket());
    req.url = url;
    req.method = 'GET';
    req.headers.cookie = cookie;
    const res = new ServerResponse(req);
    await server.listeners('request')[0].call(server, req, res);
    return res;
  }
  let active = false;
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.pathname.endsWith('/oauth2/token')) return Response.json({ access_token: 'test-access' });
    if (url.pathname.endsWith('/users/@me')) return Response.json({ id: 'different-user' });
    assert.equal(url.hostname, 'jisho-test.invalid');
    if (init?.method === 'PATCH') writes.push('claim');
    assert.equal(url.searchParams.get('revoked_at'), 'is.null');
    assert.equal(url.searchParams.get('used_at'), 'is.null');
    assert.ok(url.searchParams.get('expires_at')?.startsWith('gt.'));
    if (url.searchParams.has('discord_user_id')) {
      assert.equal(url.searchParams.get('discord_user_id'), 'eq.different-user');
      return Response.json([]);
    }
    return Response.json(
      active ? [{ id: 'ticket', guild_id: 'guild', discord_user_id: 'owner', purpose: 'manage' }] : [],
    );
  });
  const open = '/open/manage/' + 'a'.repeat(43);
  assert.equal((await get('/open/manage/invalid')).getHeader('Location'), '/invalid');
  assert.equal((await get(open)).getHeader('Location'), '/invalid');
  active = true;
  const start = await get(open);
  const state = new URL(String(start.getHeader('Location'))).searchParams.get('state');
  assert.ok(state);
  assert.equal((await get('/callback?code=test&state=' + state)).getHeader('Location'), '/invalid');
  const mismatch = await get('/callback?code=test&state=' + state, '__Host-jisho_state=' + state);
  assert.equal(mismatch.getHeader('Location'), '/invalid');
  assert.equal(mismatch.getHeader('Set-Cookie'), undefined);
  assert.deepEqual(writes, []);
});

test('一覧・重複候補・監査はセッションの対象サーバーで絞り込み、投稿リンクでは管理一覧を開けない', async (t) => {
  process.env.SUPABASE_URL = 'https://jisho-test.invalid';
  process.env.SUPABASE_SECRET_KEY = 'test-only';
  const { list } = await import('../back/web/dictionary.js');
  const ticket = {
    id: 'ticket',
    guild_id: 'guild-A',
    discord_user_id: 'user',
    purpose: 'manage' as const,
    expires_at: '2099-01-01T00:00:00Z',
  };
  const url = new URL('https://jisho.example/api/list?scope=local&guild_id=guild-B');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const query = new URL(input instanceof Request ? input.url : input.toString()).searchParams;
    calls++;
    assert.equal(query.get('guild_id'), 'eq.guild-A');
    assert.equal(query.get('scope'), 'eq.local');
    return Response.json([]);
  });
  for (const kind of ['list', 'suggest', 'audit']) await list(ticket, settings, url, kind);
  await assert.rejects(list({ ...ticket, purpose: 'add' }, settings, url, 'list'));
  await assert.rejects(list(ticket, settings, new URL('https://jisho.example/api/list?scope=public'), 'list'));
  assert.equal(calls, 3);
});
