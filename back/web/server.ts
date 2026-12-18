import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ensureGuildSettings, supabase } from '../DB.js';
import type { WebSession } from '../interface.js';
import { digest, secret, webOrigin } from './access.js';
import { oauthUser, checkMember, deliverNotifications } from './discord.js';
import { list, change, localUsage } from './dictionary.js';
import { WebError, invalidLink, permits, checkPost, rateLimiter } from './policy.js';

const html =
  '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>じしょこーど管理</title><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script defer src="/app.js"></script></body></html>';
const selection = 'id,guild_id,discord_user_id,purpose,expires_at';
const validTicket = () =>
  supabase
    .from('web_access_tokens')
    .select(selection)
    .is('revoked_at', null)
    .gt('expires_at', new Date().toISOString());
const loginLimit = rateLimiter(30, 60_000);
const requestLimit = rateLimiter(180, 60_000);

async function jsonBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new WebError(415, 'JSON形式が必要です。');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 48_000) throw new WebError(413, '入力が大きすぎます。');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
  } catch {
    throw new WebError(400, '入力を読み込めません。');
  }
}

function json(res: ServerResponse, code: number, data: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
}

export function webServer(origin = webOrigin()) {
  const pending = new Map<string, { id: string; expires: number }>();
  const secure = origin.startsWith('https:');
  const prefix = secure ? '__Host-jisho_' : 'jisho_';
  const cookie = (name: string, value: string, ttl: number) =>
    prefix + name + '=' + value + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=' + ttl + (secure ? '; Secure' : '');
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const redirect = (path: string) => res.writeHead(303, { Location: path }).end();
    const cookies = Object.fromEntries((req.headers.cookie ?? '').split(';').map((v) => v.trim().split('=')));
    try {
      const url = new URL(req.url ?? '/', origin);
      const path = url.pathname;
      if (req.method === 'GET' && (path === '/app.css' || path === '/app.js')) {
        const file = await readFile('dist/web' + path);
        res
          .writeHead(200, {
            'Content-Type': path.endsWith('.css')
              ? 'text/css; charset=utf-8'
              : 'application/javascript; charset=utf-8',
          })
          .end(file);
        return;
      }
      if (req.method === 'GET' && ['/', '/invalid'].includes(path)) {
        res.writeHead(path === '/invalid' ? 401 : 200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
        return;
      }
      const ip = req.socket.remoteAddress ?? 'unknown';
      if (req.method === 'GET' && (path.startsWith('/open/') || path === '/callback')) {
        loginLimit(ip);
        if (path.startsWith('/open/')) {
          const match = /^\/open\/(add|manage)\/([\w-]{43})$/.exec(path);
          if (!match) throw invalidLink();
          const result = await validTicket()
            .eq('token_hash', digest(match[2]))
            .eq('purpose', match[1])
            .is('used_at', null)
            .is('session_hash', null)
            .maybeSingle();
          if (result.error) throw result.error;
          if (!result.data) throw invalidLink();
          for (const [key, item] of pending) if (item.expires <= Date.now()) pending.delete(key);
          const state = secret();
          pending.set(state, { id: result.data.id, expires: Date.now() + 300_000 });
          res.setHeader('Set-Cookie', cookie('state', state, 300));
          const params = new URLSearchParams({
            client_id: process.env.DISCORD_CLIENT_ID!,
            scope: 'identify',
            redirect_uri: origin + '/callback',
            response_type: 'code',
            state,
          });
          redirect('https://discord.com/oauth2/authorize?' + params);
          return;
        }
        const state = url.searchParams.get('state');
        const code = url.searchParams.get('code');
        const login = state && pending.get(state);
        if (!code || !login || state !== cookies[prefix + 'state'] || login.expires <= Date.now())
          throw invalidLink();
        pending.delete(state);
        const user = await oauthUser(code, origin + '/callback');
        const result = await validTicket()
          .eq('id', login.id)
          .eq('discord_user_id', user)
          .is('used_at', null)
          .is('session_hash', null)
          .maybeSingle();
        if (result.error) throw result.error;
        if (!result.data) throw invalidLink();
        await checkMember(result.data.guild_id, user, result.data.purpose === 'manage');
        const session = secret();
        const claimed = await supabase
          .from('web_access_tokens')
          .update({
            session_hash: digest(session),
            used_at: result.data.purpose === 'manage' ? new Date().toISOString() : null,
          })
          .eq('id', login.id)
          .is('session_hash', null)
          .is('revoked_at', null)
          .is('used_at', null)
          .gt('expires_at', new Date().toISOString())
          .select('id')
          .maybeSingle();
        if (claimed.error) throw claimed.error;
        if (!claimed.data) throw invalidLink();
        res.setHeader('Set-Cookie', [cookie('state', '', 0), cookie('session', session, 900)]);
        redirect('/');
        return;
      }
      if (!path.startsWith('/api/')) throw new WebError(404, 'ページが見つかりません。');
      if (req.method === 'POST') checkPost(req.headers.origin, origin, req.headers['x-jisho-request']);
      requestLimit(ip);
      const session = cookies[prefix + 'session'];
      if (!session || !/^[\w-]{43}$/.test(session)) throw invalidLink();
      const hash = digest(session);
      const result = await validTicket()
        .eq('session_hash', hash)
        .or('purpose.eq.manage,used_at.is.null')
        .maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) throw invalidLink();
      const ticket = result.data as WebSession;
      if (req.method === 'POST' && path === '/api/logout') {
        const revoked = await supabase
          .from('web_access_tokens')
          .update({ revoked_at: new Date().toISOString() })
          .eq('id', ticket.id);
        if (revoked.error) throw revoked.error;
        res.setHeader('Set-Cookie', cookie('session', '', 0));
        json(res, 200, {});
        return;
      }
      const [name, settings] = await Promise.all([
        checkMember(ticket.guild_id, ticket.discord_user_id, ticket.purpose === 'manage'),
        ensureGuildSettings(ticket.guild_id),
      ]);
      if (!settings.ok) throw new WebError(503, settings.message);
      if (settings.value.blockedAt) throw invalidLink();
      if (req.method === 'GET' && path === '/api/session') {
        const scopes = (['local', 'public'] as const).filter((scope) =>
          permits(settings.value, ticket.purpose, scope),
        );
        json(res, 200, {
          name,
          purpose: ticket.purpose,
          scopes,
          createScopes: scopes.filter((scope) => permits(settings.value, ticket.purpose, scope, true)),
          usage: scopes.includes('local') ? await localUsage(ticket.guild_id) : 0,
          limit: settings.value.localEntryLimit,
        });
      } else if (req.method === 'GET' && ['/api/list', '/api/audit', '/api/suggest'].includes(path)) {
        json(res, 200, await list(ticket, settings.value, url, path.slice(5)));
      } else if (req.method === 'POST' && path === '/api/change') {
        const attempt = await supabase.rpc('web_allow_attempt', { p_ticket: ticket.id });
        if (attempt.error) throw attempt.error;
        if (!attempt.data) throw new WebError(429, '操作が集中しています。少し待ってからお試しください。');
        json(res, 200, await change(ticket, settings.value, hash, await jsonBody(req)));
      } else throw new WebError(404, 'ページが見つかりません。');
    } catch (error) {
      if (!(error instanceof WebError))
        console.error('Web request failed', error instanceof Error ? error.name : 'database');
      const status = error instanceof WebError ? error.status : 503;
      if (status === 401 && !req.url?.startsWith('/api/')) redirect('/invalid');
      else
        json(res, status, {
          message:
            error instanceof WebError ? error.message : '処理できませんでした。時間をおいて再試行してください。',
        });
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const key of ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_TOKEN']) {
    if (!process.env[key]) throw new Error(key + ' が必要です。');
  }
  webServer().listen(Number(process.env.WEB_PORT ?? 3000), process.env.WEB_HOST ?? '127.0.0.1');
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await deliverNotifications();
    } catch {
      console.error('管理者通知キューを取得できません。');
    } finally {
      running = false;
    }
  }, 60_000);
}
