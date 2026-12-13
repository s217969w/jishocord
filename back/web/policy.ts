import type { GuildSettings, DictionaryScope, WebPurpose } from '../interface.js';

export class WebError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export const invalidLink = () => new WebError(401, 'このリンクは利用できません');

export function permits(settings: GuildSettings, purpose: WebPurpose, scope: DictionaryScope, create = false) {
  if (settings.blockedAt) return false;
  if (scope === 'local') return settings.localDictionaryEnabled;
  if (purpose === 'add') return settings.publicSubmissionEnabled;
  return settings.publicApprovalEnabled && (!create || settings.publicSubmissionEnabled);
}

export function checkPost(origin: string | undefined, expected: string, header: string | string[] | undefined) {
  if (origin !== expected || header !== '1') throw new WebError(403, 'ページを開き直してください。');
}

export function rateLimiter(max: number, duration: number) {
  const buckets = new Map<string, { count: number; until: number }>();
  const cleanup = setInterval(() => {
    for (const [key, item] of buckets) if (item.until <= Date.now()) buckets.delete(key);
  }, duration);
  cleanup.unref();
  return (key: string) => {
    const now = Date.now();
    let item = buckets.get(key);
    if (!item || item.until <= now) {
      item = { count: 0, until: now + duration };
      buckets.set(key, item);
    }
    if (++item.count > max) throw new WebError(429, '操作が集中しています。少し待ってからお試しください。');
  };
}
