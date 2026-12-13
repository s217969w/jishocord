import React, { useEffect, useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { fields } from '../../back/interface.ts';
import { api, scopes, statuses, actions, dateText } from './client.js';
import { Editor } from './editor.jsx';
import './style.css';

function Message({ title, children }) {
  return (
    <main className="message panel">
      <div className="book" aria-hidden="true">
        辞
      </div>
      <h1>{title}</h1>
      {children}
    </main>
  );
}
function Manager({ session, refresh, finish }) {
  const [scope, setScope] = useState(session.scopes[0]);
  const [audit, setAudit] = useState(false),
    [q, setQ] = useState(''),
    [status, setStatus] = useState(''),
    [order, setOrder] = useState('desc');
  const [action, setAction] = useState(''),
    [since, setSince] = useState(''),
    [page, setPage] = useState(0);
  const [result, setResult] = useState(null),
    [fault, setFault] = useState(''),
    [notice, setNotice] = useState(''),
    [revision, reload] = useState(0);
  const [editor, setEditor] = useState(session.purpose === 'add' ? 'new' : null);
  const dirty = useRef(false);
  const manage = session.purpose === 'manage';
  function mayLeave() {
    return !dirty.current || window.confirm('未保存の変更を破棄しますか？');
  }
  function close() {
    if (mayLeave()) {
      dirty.current = false;
      setEditor(null);
    }
  }
  function navigate(s, history = false) {
    if (!mayLeave()) return;
    dirty.current = false;
    setScope(s);
    setAudit(history);
    setEditor(null);
    setPage(0);
    setQ('');
    setStatus('');
    setNotice('');
  }
  useEffect(() => {
    const leave = (e) => {
      if (dirty.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', leave);
    return () => window.removeEventListener('beforeunload', leave);
  }, []);
  useEffect(() => {
    if (!manage || !scope) return;
    const controller = new AbortController();
    setResult(null);
    setFault('');
    const timer = setTimeout(
      () =>
        api(
          (audit ? 'audit?' : 'list?') + new URLSearchParams({ scope, q, status, order, page, action, since }),
          undefined,
          controller.signal,
        )
          .then(setResult)
          .catch((e) => {
            if (!controller.signal.aborted) setFault(e.message);
          }),
      150,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [scope, audit, q, status, order, page, action, since, revision, manage]);
  function open(row) {
    if (mayLeave()) {
      dirty.current = false;
      setEditor(row);
    }
  }
  async function openAudit(id) {
    try {
      const data = await api('list?' + new URLSearchParams({ scope, id }));
      if (data.rows[0]) open(data.rows[0]);
      else setFault('対象の用語が見つかりません。');
    } catch (e) {
      setFault(e.message);
    }
  }
  function saved(message) {
    dirty.current = false;
    if (!manage) {
      finish(message);
      return;
    }
    setEditor(null);
    setNotice(message);
    reload((r) => r + 1);
    refresh().catch((e) => setFault(e.message));
  }
  async function logout() {
    if (!mayLeave()) return;
    try {
      await api('logout', {});
      dirty.current = false;
      finish('辞書の操作を終了しました。');
    } catch (e) {
      setFault(e.message);
    }
  }
  return (
    <>
      <header>
        <div className="brand">
          <span className="book" aria-hidden="true">
            辞
          </span>
          じしょこーど管理
        </div>
        <div className="identity">
          <span className="server-avatar" aria-hidden="true">
            {Array.from(session.name)[0]}
          </span>
          <strong>{session.name}</strong>
          <span>{manage ? 'サーバー管理権限' : '投稿者'}</span>
          <button onClick={logout}>終了</button>
        </div>
      </header>
      {manage && (
        <nav aria-label="辞書">
          {session.scopes.map((s) => (
            <button key={s} aria-pressed={!audit && scope === s} onClick={() => navigate(s)}>
              {scopes[s]}
            </button>
          ))}
          {!!scope && (
            <button aria-pressed={audit} onClick={() => navigate(scope, true)}>
              監査履歴
            </button>
          )}
        </nav>
      )}
      <main className={'workspace ' + (editor && manage ? 'split ' : '') + (!manage ? 'add' : '')}>
        {notice && (
          <div className="notice" role="status">
            {notice}
          </div>
        )}
        {fault && (
          <p className="error" role="alert">
            {fault} <button onClick={() => reload((r) => r + 1)}>再試行</button>
          </p>
        )}
        {!scope && <p className="panel">このサーバーで利用できる辞書がありません。</p>}
        {manage && scope && (
          <section className="listing panel">
            <div className="heading">
              <div>
                <div className="context">{scopes[scope]}</div>
                <h1>{audit ? '監査履歴' : '用語一覧'}</h1>
              </div>
              {!audit && session.createScopes.includes(scope) && (
                <button
                  className="primary"
                  disabled={scope === 'local' && session.usage >= session.limit}
                  onClick={() => open('new')}
                >
                  ＋ 用語を追加
                </button>
              )}
            </div>
            {scope === 'local' && !audit && (
              <p className="capacity">
                登録中{' '}
                <b>
                  {session.usage} / {session.limit}
                </b>{' '}
                件
              </p>
            )}
            <div className="filters">
              {audit ? (
                <>
                  <select aria-label="辞書の範囲" value={scope} onChange={(e) => navigate(e.target.value, true)}>
                    {session.scopes.map((s) => (
                      <option key={s} value={s}>
                        {scopes[s]}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="操作種別"
                    value={action}
                    onChange={(e) => {
                      setAction(e.target.value);
                      setPage(0);
                    }}
                  >
                    <option value="">すべての操作</option>
                    {Object.entries(actions).map(([key, n]) => (
                      <option key={key} value={key}>
                        {n}
                      </option>
                    ))}
                  </select>
                  <label>
                    開始日
                    <input
                      type="date"
                      value={since}
                      onChange={(e) => {
                        setSince(e.target.value);
                        setPage(0);
                      }}
                    />
                  </label>
                </>
              ) : (
                <>
                  <input
                    type="search"
                    aria-label="用語を検索"
                    placeholder="用語を検索"
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value);
                      setPage(0);
                    }}
                  />
                  <select
                    aria-label="状態"
                    value={status}
                    onChange={(e) => {
                      setStatus(e.target.value);
                      setPage(0);
                    }}
                  >
                    <option value="">すべての状態</option>
                    {Object.entries(statuses).map(([k, n]) => (
                      <option value={k} key={k}>
                        {n}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="並び順"
                    value={order}
                    onChange={(e) => {
                      setOrder(e.target.value);
                      setPage(0);
                    }}
                  >
                    <option value="desc">更新が新しい順</option>
                    <option value="asc">更新が古い順</option>
                  </select>
                </>
              )}
            </div>
            {!result && !fault && <p role="status">読み込み中…</p>}
            {result &&
              (!result.rows.length ? (
                <p>
                  {q || status || action || since ? '条件に一致する項目はありません。' : '項目はまだありません。'}
                </p>
              ) : (
                <>
                  <table>
                    <thead>
                      <tr>
                        {(audit
                          ? ['日時', '操作', '用語', '実行者', '結果']
                          : ['用語・読み方', '小分野', '単語レベル', '状態', '投稿者', '更新日時']
                        ).map((n) => (
                          <th key={n}>{n}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((r) =>
                        audit ? (
                          <tr key={r.id}>
                            <td>{dateText(r.created_at)}</td>
                            <td>{actions[r.action] ?? r.action}</td>
                            <td>
                              <button className="link" onClick={() => openAudit(r.entry_id)}>
                                {r.details?.word ?? '用語を開く'}
                              </button>
                            </td>
                            <td>{r.actor_discord_user_id ?? '―'}</td>
                            <td>成功</td>
                          </tr>
                        ) : (
                          <tr key={r.id} className={editor?.id === r.id ? 'selected' : ''} onClick={() => open(r)}>
                            <td>
                              <button
                                className="link"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  open(r);
                                }}
                              >
                                {r.word}
                              </button>
                              <small>{r.pronounce}</small>
                            </td>
                            <td>{fields[r.field_tag] ?? '未登録'}</td>
                            <td>
                              <span className="mobilelabel">単語レベル </span>
                              {r.word_level ?? '未登録'}
                            </td>
                            <td>
                              <span className={'badge ' + r.status}>
                                {r.scope === 'public' && r.status === 'pending' && r.ai_review?.passed
                                  ? '運営確認待ち'
                                  : statuses[r.status]}
                              </span>
                            </td>
                            <td>{r.created_by_discord_user_id ?? '―'}</td>
                            <td>{dateText(r.updated_at)}</td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                  <div className="pager">
                    <span>{result.total}件</span>
                    <button disabled={!page} onClick={() => setPage(page - 1)}>
                      前へ
                    </button>
                    {page + 1} / {Math.max(1, Math.ceil(result.total / 20))}
                    <button disabled={(page + 1) * 20 >= result.total} onClick={() => setPage(page + 1)}>
                      次へ
                    </button>
                  </div>
                </>
              ))}
          </section>
        )}
        {scope && editor && (
          <Editor
            key={editor.id ?? 'new'}
            row={editor === 'new' ? null : editor}
            scope={scope}
            session={session}
            markDirty={(value) => {
              dirty.current = value;
            }}
            setScope={setScope}
            onClose={close}
            onSaved={saved}
          />
        )}
      </main>
    </>
  );
}

function App() {
  const [session, setSession] = useState(null),
    [error, setError] = useState(''),
    [done, setDone] = useState('');
  const invalid = location.pathname === '/invalid';
  const load = () => api('session').then(setSession);
  useEffect(() => {
    if (!invalid) load().catch((e) => setError(e.message));
  }, []);
  if (invalid)
    return (
      <Message title="このリンクは利用できません">
        <p>Discordで /add または /manage をもう一度実行してください。</p>
        <button
          onClick={() => {
            window.close();
            location.assign('https://discord.com/app');
          }}
        >
          画面を閉じる
        </button>
      </Message>
    );
  if (done)
    return (
      <Message title="操作が完了しました">
        <p>{done}</p>
        <a href="https://discord.com/app">Discordに戻る</a>
      </Message>
    );
  if (!session)
    return (
      <Message title="じしょこーど管理">
        <p>{error || 'サーバーを確認中…'}</p>
        {error && <button onClick={() => location.reload()}>再試行</button>}
      </Message>
    );
  return <Manager session={session} refresh={load} finish={setDone} />;
}
createRoot(document.getElementById('root')).render(<App />);
