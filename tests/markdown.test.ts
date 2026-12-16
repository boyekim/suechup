import { EditorSelection, EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { continueNoteList, inCode, inlineStyleTransaction, markdownSupport } from '../src/editor/markdown';

function state(doc: string, from = 0, to = from) {
  return EditorState.create({ doc, selection: EditorSelection.range(from, to), extensions: [markdownSupport] });
}

describe('list editing', () => {
  it.each([
    ['-', '- '],
    ['메모\n-', '메모\n- '],
    ['메모\n- ', '메모\n'],
    ['-첫째', '- 첫째\n- '],
    ['- 첫째', '- 첫째\n- '],
    ['·', '- '],
    ['·첫째', '- 첫째\n- '],
    ['· 첫째', '- 첫째\n- '],
    ['· 첫째\n· 둘째', '· 첫째\n- 둘째\n- '],
    ['· 첫째\n· ', '· 첫째\n'],
    ['· 상위\n  · 하위', '· 상위\n  - 하위\n  - '],
    ['· 상위\n  · ', '· 상위\n- '],
    ['• 첫째', '- 첫째\n- '],
    ['- 첫째\n- ', '- 첫째\n'],
    ['- 상위\n  - 하위', '- 상위\n  - 하위\n  - '],
    ['- 상위\n  - 하위\n  - ', '- 상위\n  - 하위\n- '],
    ['- 상위\n  - [x] 완료', '- 상위\n  - [x] 완료\n  - [ ] '],
    ['* 메모', '* 메모\n* '],
    ['+ 메모', '+ 메모\n+ '],
    ['1. 순서', '1. 순서\n2. '],
    ['> 인용', '> 인용\n> '],
  ])('continues or exits %j and places the caret after the marker', (doc, expected) => {
    let current = state(doc, doc.length);
    expect(continueNoteList({ state: current, dispatch: tr => { current = tr.state; } })).toBe(true);
    expect(current.doc.toString()).toBe(expected);
    expect(current.selection.main.head).toBe(expected.length);
  });

  it.each(['일반 메모', '기획 · 개발', '-3도', '---', '    - 코드', '```\n· 코드', '```\n-코드', '```\n- [ ] 그대로', '```\n- 항목\n```'])(
    'leaves %j to the normal newline command', doc => {
      expect(continueNoteList({ state: state(doc, doc.length), dispatch: () => { throw new Error('unexpected edit'); } })).toBe(false);
    },
  );
});

describe('Markdown editing', () => {
  it('adds bold to a selection, keeps that selection, and removes it with the same command', () => {
    let document = state('앞쪽 굵은 글씨 뒤쪽', 3, 8);
    document = document.update(inlineStyleTransaction(document, 'bold')!).state;
    expect(document.doc.toString()).toBe('앞쪽 **굵은 글씨** 뒤쪽');
    expect(document.sliceDoc(document.selection.main.from, document.selection.main.to)).toBe('굵은 글씨');
    document = document.update(inlineStyleTransaction(document, 'bold')!).state;
    expect(document.doc.toString()).toBe('앞쪽 굵은 글씨 뒤쪽');
  });

  it('starts bold at an empty cursor position so the next typed character is bold', () => {
    let document = state('메모 ', 3);
    document = document.update(inlineStyleTransaction(document, 'bold')!).state;
    expect(document.doc.toString()).toBe('메모 ****');
    document = document.update({ changes: { from: document.selection.main.head, insert: '새 글씨' } }).state;
    expect(document.doc.toString()).toBe('메모 **새 글씨**');
    expect(syntaxTree(document).toString()).toContain('StrongEmphasis');
  });

  it('can cancel bold at an empty cursor without leaving punctuation behind', () => {
    let document = state('메모 ', 3);
    document = document.update(inlineStyleTransaction(document, 'bold')!).state;
    document = document.update(inlineStyleTransaction(document, 'bold')!).state;
    expect(document.doc.toString()).toBe('메모 ');
    expect(document.selection.main.head).toBe(3);
  });

  it('toggles underscore bold inside a checked task without changing the checkbox', () => {
    let document = state('- [x] __중요한 일__', 9);
    document = document.update(inlineStyleTransaction(document, 'bold')!).state;
    expect(document.doc.toString()).toBe('- [x] 중요한 일');
  });

  it('keeps nested italic when bold is removed', () => {
    let document = state('**굵고 *기울게***', 7);
    document = document.update(inlineStyleTransaction(document, 'bold')!).state;
    expect(document.doc.toString()).toBe('굵고 *기울게*');
  });

  it('parses headings, bold, italic, strike, code and links while preserving the original source', () => {
    const text = '# 제목\n\n**굵게** *기울게* ~~취소~~ `코드` [링크](https://example.com)';
    const document = state(text);
    for (const kind of ['ATXHeading1', 'StrongEmphasis', 'Emphasis', 'Strikethrough', 'InlineCode', 'Link']) expect(syntaxTree(document).toString()).toContain(kind);
    expect(document.doc.toString()).toBe(text);
  });

  it('treats Markdown and checkbox-looking text in code blocks as literal text', () => {
    const text = '```text\n[ ] 체크 안 함\n**그대로**\n```\n\n[ ] 진짜 할 일';
    const document = state(text);
    expect(inCode(document, text.indexOf('[ ]'))).toBe(true);
    expect(inCode(document, text.lastIndexOf('[ ]'))).toBe(false);
    expect(syntaxTree(document).toString()).not.toContain('StrongEmphasis');
  });
});
