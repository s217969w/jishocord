import React, { useState, useEffect, useRef } from 'react';
import { audienceLevels, fields } from '../../back/interface.ts';
import { webInputSchema, webEditSchema, normalizeWord } from '../../back/validation.ts';
import { api, scopes, statuses } from './client.js';

const wordLevels = ['一般', '入門', '基礎技術', '発展技術', '専門技術'];
const labels = {
  word: '用語名',
  pronounce: '読み方',
  fullWord: '正式名称',
  Japanese: '正式名称の日本語表記',
  fieldTag: '小分野',
  wordLevel: '単語レベル',
  summary: '要約',
  canonicalWord: '正規語候補',
  aliases: '表記ゆれ',
};

function draft(row) {
  return {
    word: row?.word ?? '',
    pronounce: row?.pronounce ?? '',
    fullWord: row?.full_word ?? '',
    Japanese: row?.japanese ?? '',
    summary: row?.summary ?? '',
    fieldTag: row?.field_tag ?? '',
    wordLevel: row?.word_level ?? '',
    details: [row?.detail_0, row?.detail, row?.detail_2, row?.detail_3].map((v) => v ?? ''),
    canonicalWord: row?.canonical_word_candidate ?? row?.word ?? '',
    aliases: row?.word_aliases?.length ? row.word_aliases.map((a) => a.alias) : (row?.alias_candidates ?? []),
  };
}

export function Confirm({ title, children, label, danger, onCancel, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={onCancel}>
      <h2>{title}</h2>
      <div>{children}</div>
      <footer>
        <button autoFocus onClick={onCancel}>
          キャンセル
        </button>
        <button className={danger ? 'danger solid' : 'primary'} onClick={onConfirm}>
          {label}
        </button>
      </footer>
    </dialog>
  );
}

function Diff({ row }) {
  const before = row.web_revision;
  if (!before?.word) return null;
  const old = draft(before),
    current = draft(row);
  const changes = [...Object.keys(labels), 'details'].flatMap((key) => {
    if (key === 'details')
      return old.details.flatMap((v, i) =>
        v === current.details[i] ? [] : [[`Lv.${i} の説明`, v, current.details[i]]],
      );
    const format = (value) =>
      key === 'fieldTag' ? fields[value] : Array.isArray(value) ? value.join('、') : value;
    return JSON.stringify(old[key]) === JSON.stringify(current[key])
      ? []
      : [[labels[key], format(old[key]), format(current[key])]];
  });
  return (
    <details>
      <summary>変更前後の比較（{changes.length}項目）</summary>
      {changes.map(([name, a, b]) => (
        <section key={name}>
          <b>{name}</b>
          <p>変更前　{a || '未登録'}</p>
          <p>変更後　{b || '未登録'}</p>
        </section>
      ))}
    </details>
  );
}

export function Editor({ row, scope, setScope, session, onClose, onSaved, markDirty }) {
  const [v, set] = useState(() => draft(row));
  const [level, setLevel] = useState(1);
  const [alias, setAlias] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [issues, setIssues] = useState({});
  const [suggest, setSuggest] = useState([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [dirty, setDirty] = useState(false);
  const readOnly = row?.status === 'deleted';
  function update(key, value) {
    set((prev) => ({
      ...prev,
      [key]: value,
      ...(key === 'word' && prev.canonicalWord === prev.word ? { canonicalWord: value } : {}),
    }));
    setDirty(true);
    markDirty(true);
    setIssues((prev) => ({ ...prev, [key]: null }));
    setError('');
  }
  useEffect(() => {
    setSuggest([]);
    if (!v.word.trim() || v.word === row?.word) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        api('suggest?' + new URLSearchParams({ scope, q: v.word }), undefined, controller.signal)
          .then((r) => setSuggest(r.rows.map((item) => item.word)))
          .catch((e) => {
            if (!controller.signal.aborted) setError(e.message);
          }),
      300,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [v.word, scope, row?.word]);
  function putAlias() {
    const value = alias.trim();
    if (!value) return;
    if (
      v.aliases.length >= 4 ||
      value.length > 80 ||
      [v.canonicalWord, ...v.aliases].some((a) => normalizeWord(a) === normalizeWord(value))
    ) {
      setError('表記ゆれは正規語と異なる表記を、各80文字・最大4件で入力してください。');
      return;
    }
    update('aliases', [...v.aliases, value]);
    setAlias('');
  }
  function valueForSave() {
    const data = {
      ...v,
      fullWord: v.fullWord || null,
      Japanese: v.Japanese || null,
      wordLevel: v.wordLevel === '' ? null : Number(v.wordLevel),
      fieldTag: v.fieldTag || null,
      details: v.details.map((text) => text || null),
    };
    const checked = (row ? webEditSchema : webInputSchema).safeParse(data);
    const errors = {};
    for (const issue of checked.error?.issues ?? []) {
      const [key, index] = issue.path;
      errors[key] =
        key === 'details'
          ? `Lv.${index} の説明を1〜800文字で入力してください。`
          : '必須項目と文字数、使用できる文字を確認してください。';
      if (key === 'details') setLevel(index);
    }
    if (!/^[ぁ-ゖゝゞー\s]+$/u.test(v.pronounce)) errors.pronounce = '読み方はひらがなで入力してください。';
    if (alias.trim()) errors.aliases = '入力した表記を追加するか、入力欄を空にしてください。';
    setIssues(errors);
    if (Object.keys(errors).length) {
      setError('入力内容を確認してください。');
      return null;
    }
    return data;
  }
  async function run(action) {
    if (busy) return;
    const input = ['create', 'edit'].includes(action) ? valueForSave() : undefined;
    if (['create', 'edit'].includes(action) && !input) return;
    setConfirm('');
    setError('');
    setBusy(true);
    try {
      const result = await api('change', {
        action,
        scope,
        input,
        id: row?.id,
        version: row?.updated_at,
        reason: reason || undefined,
      });
      markDirty(false);
      onSaved(result.message);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function ask(action) {
    if (action === 'reject' && !reason.trim()) {
      setError('却下理由を入力してください。');
      return;
    }
    if (action === 'edit' && !valueForSave()) return;
    setConfirm(action);
  }
  function textField(key, max, required = false, area = false) {
    const Tag = area ? 'textarea' : 'input';
    const kanaError = key === 'pronounce' && v.pronounce && !/^[ぁ-ゖゝゞー\s]+$/u.test(v.pronounce);
    return (
      <label>
        <span>
          {labels[key]} <small>{required ? '必須' : '任意'}</small>
          <em>
            {v[key].length} / {max}
          </em>
        </span>
        <Tag maxLength={max} required={required} value={v[key]} onChange={(e) => update(key, e.target.value)} />
        {(issues[key] || kanaError) && <i>{issues[key] || 'ひらがなで入力してください。'}</i>}
      </label>
    );
  }
  const verbs = { edit: '変更を保存', approve: '承認', reject: '却下', delete: '削除', restore: '復元' };
  return (
    <aside className="editor panel">
      <div className="heading">
        <h2>{row ? (readOnly ? '削除済みの用語' : '用語を編集') : '用語を追加'}</h2>
        {session.purpose === 'manage' && (
          <button aria-label="編集を閉じる" disabled={busy} onClick={onClose}>
            ×
          </button>
        )}
      </div>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          row ? ask('edit') : run('create');
        }}
      >
        <fieldset disabled={busy || readOnly}>
          {!row && (
            <fieldset className="scope">
              <legend>辞書の範囲</legend>
              {session.createScopes.map((s) => (
                <label key={s}>
                  <input type="radio" checked={s === scope} onChange={() => setScope(s)} />
                  {scopes[s]}
                </label>
              ))}
            </fieldset>
          )}
          <div className="pair">
            {textField('word', 80, true)}
            {textField('pronounce', 120, true)}
          </div>
          {suggest.length > 0 && <p className="notice">似た用語　{suggest.join('、')}</p>}
          <div className="pair">
            <label>
              <span>
                小分野 <small>{row ? '' : '必須'}</small>
              </span>
              <select value={v.fieldTag} onChange={(e) => update('fieldTag', e.target.value)}>
                <option value="">{row ? '未登録' : '選択してください'}</option>
                {Object.entries(fields).map(([k, n]) => (
                  <option key={k} value={k}>
                    {n}
                  </option>
                ))}
              </select>
              {issues.fieldTag && <i>{issues.fieldTag}</i>}
            </label>
            <label>
              <span>
                単語レベル <small>{row ? '' : '必須'}</small>
              </span>
              <select value={v.wordLevel} onChange={(e) => update('wordLevel', e.target.value)}>
                <option value="">{row ? '未登録' : '選択してください'}</option>
                {wordLevels.map((n, i) => (
                  <option key={n} value={i}>
                    {i}　{n}
                  </option>
                ))}
              </select>
              {issues.wordLevel && <i>{issues.wordLevel}</i>}
            </label>
          </div>
          {textField('summary', 200, true, true)}
          <div className="pair">
            {textField('fullWord', 200)}
            {textField('Japanese', 200)}
          </div>
          {textField('canonicalWord', 80, true)}
          <label>
            <span>
              表記ゆれ <small>任意</small>
              <em>{v.aliases.length} / 4件</em>
            </span>
            <input
              maxLength={80}
              value={alias}
              placeholder="略称などを入力"
              onChange={(e) => {
                setAlias(e.target.value);
                markDirty(true);
                setDirty(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  putAlias();
                }
              }}
            />
          </label>
          <div className="chips">
            {v.aliases.map((a) => (
              <button
                key={a}
                type="button"
                onClick={() =>
                  update(
                    'aliases',
                    v.aliases.filter((item) => item !== a),
                  )
                }
              >
                {a} ×
              </button>
            ))}
            <button type="button" disabled={!alias.trim()} onClick={putAlias}>
              ＋ 表記を追加
            </button>
          </div>
          {issues.aliases && <i>{issues.aliases}</i>}
        </fieldset>
        <section className="levelbox">
          <b>
            レベル別の説明 <small>各800文字</small>
          </b>
          <div className="levels">
            {audienceLevels.map((n, i) => (
              <button type="button" key={n} title={n} aria-pressed={i === level} onClick={() => setLevel(i)}>
                <strong>Lv.{i}</strong>
                <small>{v.details[i] ? '入力済み' : '未登録'}</small>
              </button>
            ))}
          </div>
          <label>
            <span>
              {audienceLevels[level]}向け<em>{v.details[level].length} / 800</em>
            </span>
            <textarea
              disabled={busy || readOnly}
              maxLength={800}
              value={v.details[level]}
              onChange={(e) =>
                update(
                  'details',
                  v.details.map((d, i) => (i === level ? e.target.value : d)),
                )
              }
            />
          </label>
          {issues.details && <i>{issues.details}</i>}
        </section>
        {row && <Diff row={row} />}
        {row?.ai_review && (
          <p className="notice">
            AI確認　{row.ai_review.passed ? '通過' : '要修正'}
            <br />
            {row.ai_review.reason}
          </p>
        )}
        {row?.review_comment && <p>却下理由　{row.review_comment}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!readOnly && (
          <footer>
            {session.purpose === 'manage' && (
              <button type="button" onClick={onClose} disabled={busy}>
                キャンセル
              </button>
            )}
            <button
              className="primary"
              disabled={busy || (!row && scope === 'local' && session.usage >= session.limit)}
            >
              {busy ? '保存中…' : row ? '変更を保存' : '審査に送信'}
            </button>
          </footer>
        )}
      </form>
      {row && (
        <section className="operations">
          <h3>{statuses[row.status]}</h3>
          {row.status === 'pending' && (
            <>
              <label>
                却下理由（却下時は必須）
                <textarea maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <div className="chips">
                <button disabled={busy || dirty} onClick={() => ask('reject')}>
                  却下
                </button>
                <button disabled={busy || dirty} className="primary" onClick={() => ask('approve')}>
                  承認
                </button>
              </div>
            </>
          )}
          <button
            className={readOnly ? '' : 'danger'}
            disabled={busy || dirty}
            onClick={() => ask(readOnly ? 'restore' : 'delete')}
          >
            {readOnly ? 'この用語を復元' : 'この用語を削除'}
          </button>
        </section>
      )}
      {confirm && (
        <Confirm
          title={`「${row.word}」の${verbs[confirm]}`}
          label={verbs[confirm]}
          danger={['delete', 'reject'].includes(confirm)}
          onCancel={() => setConfirm('')}
          onConfirm={() => run(confirm)}
        >
          <p>
            {scopes[scope]} ／ {row.word}
          </p>
          {confirm === 'delete' && <p>検索結果から非表示になります。削除済み一覧から復元できます。</p>}
          {confirm === 'reject' && <p>{reason}</p>}
          {confirm === 'edit' && <p>変更内容を審査に送ります。</p>}
        </Confirm>
      )}
    </aside>
  );
}
