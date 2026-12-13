import { createHash, randomBytes } from 'node:crypto';
import { ensureGuildSettings, supabase } from '../DB.js';
import type { WebPurpose } from '../interface.js';

export const secret = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function webOrigin() {
  const url = new URL(process.env.WEB_ORIGIN ?? '');
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  ) {
    throw new Error('WEB_ORIGIN にはHTTPSのURLを指定してください。');
  }
  return url.origin;
}

export async function issueWebLink(guildId: string, userId: string, purpose: WebPurpose) {
  const origin = webOrigin();
  const settings = await ensureGuildSettings(guildId);
  if (!settings.ok || settings.value.blockedAt) throw new Error('利用できないサーバーです。');
  const token = secret();
  const { error } = await supabase.from('web_access_tokens').insert({
    purpose,
    discord_user_id: userId,
    guild_id: guildId,
    token_hash: digest(token),
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
  });
  if (error) throw error;
  return origin + '/open/' + purpose + '/' + token;
}
