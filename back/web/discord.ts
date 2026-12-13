import { z } from 'zod';
import { supabase } from '../DB.js';
import { invalidLink } from './policy.js';

async function discord(path: string, options: RequestInit = {}) {
  const response = await fetch('https://discord.com/api/v10' + path, {
    ...options,
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: 'Bot ' + process.env.DISCORD_TOKEN,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
  if ([403, 404].includes(response.status)) throw invalidLink();
  if (!response.ok) throw new Error('Discord API ' + response.status);
  return response.json() as Promise<unknown>;
}

const guildSchema = z.object({
  name: z.string(),
  owner_id: z.string(),
  roles: z.array(z.object({ id: z.string(), permissions: z.string() })),
});
export async function checkMember(guildId: string, userId: string, manage: boolean) {
  const [guildData, memberData] = await Promise.all([
    discord('/guilds/' + guildId),
    discord('/guilds/' + guildId + '/members/' + userId),
  ]);
  const guild = guildSchema.parse(guildData);
  const member = z.object({ roles: z.array(z.string()) }).parse(memberData);
  const permissions = guild.roles
    .filter((role) => role.id === guildId || member.roles.includes(role.id))
    .reduce((value, role) => value | BigInt(role.permissions), 0n);
  if (manage && guild.owner_id !== userId && !(permissions & (8n | 32n))) throw invalidLink();
  return guild.name;
}

export async function oauthUser(code: string, redirect: string) {
  const response = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirect,
      client_id: process.env.DISCORD_CLIENT_ID!,
      client_secret: process.env.DISCORD_CLIENT_SECRET!,
    }),
  });
  if (!response.ok) throw invalidLink();
  const { access_token } = z.object({ access_token: z.string() }).parse(await response.json());
  return z.object({ id: z.string() }).parse(
    await discord('/users/@me', {
      headers: { Authorization: 'Bearer ' + access_token },
    }),
  ).id;
}

export async function deliverNotifications() {
  const { data, error } = await supabase
    .from('submission_events')
    .select('id,guild_id')
    .eq('event_type', 'notify_admin')
    .eq('result', 'queued')
    .lte('notify_after', new Date().toISOString())
    .order('notify_after')
    .limit(20);
  if (error) throw error;
  for (const item of data) {
    try {
      const guild = guildSchema.parse(await discord('/guilds/' + item.guild_id));
      const channel = z.object({ id: z.string() }).parse(
        await discord('/users/@me/channels', {
          method: 'POST',
          body: JSON.stringify({ recipient_id: guild.owner_id }),
        }),
      );
      await discord('/channels/' + channel.id + '/messages', {
        method: 'POST',
        body: JSON.stringify({
          content:
            guild.name + ' のローカル辞書に承認待ちの投稿があります。サーバー内で /manage を開いてください。',
          allowed_mentions: { parse: [] },
          nonce: String(item.id),
          enforce_nonce: true,
        }),
      });
      const sent = await supabase.from('submission_events').update({ result: 'sent' }).eq('id', item.id);
      if (sent.error) throw sent.error;
    } catch (error) {
      console.error('辞書の管理者通知を再試行します', item.id, error instanceof Error ? error.name : 'DB');
      // Move a failed delivery behind other queued notifications.
      const retry = await supabase
        .from('submission_events')
        .update({ notify_after: new Date(Date.now() + 300_000).toISOString() })
        .eq('id', item.id);
      if (retry.error) throw retry.error;
    }
  }
}
