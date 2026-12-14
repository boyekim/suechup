import { describe, expect, it } from 'vitest';
import { Text } from '@codemirror/state';
import { appendLine, checklistEnter, lineDeletion, makeTaskLine, parseChecklist, textDifference, todayText } from '../src/editor/document';

describe('the note document', () => {
  it('keeps ordinary dates and text as plain text', () => {
    expect(parseChecklist('2026.12.14.Mon')).toBeNull();
    expect(parseChecklist('일반 문장 [ ]')).toBeNull();
    expect(todayText(new Date('2026-12-13T16:00:00Z'), 'Asia/Seoul')).toBe('2026.12.14.Mon');
  });

  it('splits a checked line at the cursor and starts an unchecked item', () => {
    const line = '- [x] 앞내용뒤내용';
    const edit = checklistEnter(line, 20, 29, 29)!;
    expect(edit).toEqual({ from: 29, to: 29, insert: '\n- [ ] ', anchor: 36 });
    const split = line.slice(0, edit.from - 20) + edit.insert + line.slice(edit.to - 20);
    expect(split).toBe('- [x] 앞내용\n- [ ] 뒤내용');
  });

  it('exits an empty checklist without adding endless empty checkboxes', () => {
    expect(checklistEnter('- [ ] ', 10, 16, 16)).toEqual({ from: 10, to: 16, insert: '', anchor: 10 });
  });

  it('copies task content into an independent unchecked item at the bottom', () => {
    const original = '- [x] 원본 기록';
    const result = appendLine('2026.12.14.Mon\n- [ ] 기존 항목', makeTaskLine(original));
    expect(result).toBe('2026.12.14.Mon\n- [ ] 기존 항목\n- [ ] 원본 기록');
    expect(original).toBe('- [x] 원본 기록');
  });

  it('removes exactly the selected occurrence including the right line break', () => {
    const text = '- [ ] 같은 일\n- [ ] 중간\n- [ ] 같은 일';
    const document = Text.of(text.split('\n'));
    const line = document.lineAt(text.lastIndexOf('- [ ]'));
    const change = lineDeletion(line.from, line.to, document.length);
    expect(text.slice(0, change.from) + text.slice(change.to)).toBe('- [ ] 같은 일\n- [ ] 중간');
  });

  it('can remove an empty first line without removing the next line', () => {
    const document = Text.of(['', '- [ ] 남길 일']);
    const line = document.line(1);
    const change = lineDeletion(line.from, line.to, document.length);
    expect(document.replace(change.from, change.to, Text.empty).toString()).toBe('- [ ] 남길 일');
  });

  it('maps external appends to a small change and preserves whole emoji boundaries', () => {
    expect(textDifference('기존 기록','기존 기록\n- [ ] 새 항목')).toEqual({from:5,to:5,insert:'\n- [ ] 새 항목'});
    expect(textDifference('a😀b','a😁b')).toEqual({from:1,to:3,insert:'😁'});
    expect(textDifference('같은 내용','같은 내용')).toBeNull();
  });
});
