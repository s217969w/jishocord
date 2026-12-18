import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Editor } from '../front/web/editor.jsx';

test('投稿・AIの文字列は編集画面でテキストとして表示する', () => {
  const row = {
    word: '<b>用語</b>',
    summary: '<b>概要</b>',
    detail: '<b>本文</b>',
    status: 'pending',
    ai_review: { passed: true, reason: '<b>確認結果</b>' },
    alias_candidates: ['<b>略称</b>'],
  };
  const html = renderToStaticMarkup(<Editor row={row} session={{ purpose: 'manage' }} scope="local" />);
  for (const value of ['用語', '概要', '本文', '確認結果', '略称']) {
    assert.ok(html.includes('&lt;b&gt;' + value + '&lt;/b&gt;'));
    assert.equal(html.includes('<b>' + value + '</b>'), false);
  }
});
