export const scopes = { local: 'ローカル辞書', public: 'パブリック辞書' };
export const statuses = {
  pending: '承認待ち',
  approved: '承認済み',
  rejected: '却下',
  deleted: '削除済み',
  draft: '下書き',
};
export const actions = {
  web_create: '追加',
  web_edit: '編集',
  web_approve: '承認',
  web_reject: '却下',
  web_delete: '削除',
  web_restore: '復元',
  insert: '登録',
  update: '更新',
  delete: '削除',
};
export async function api(path, body, signal) {
  const response = await fetch(
    '/api/' + path,
    body === undefined
      ? { signal }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Jisho-Request': '1' },
          body: JSON.stringify(body),
          signal,
        },
  );
  if (response.status === 401) {
    location.replace('/invalid');
    throw new Error('このリンクは利用できません');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  return result;
}
export const dateText = (value) =>
  new Intl.DateTimeFormat('ja-JP', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
