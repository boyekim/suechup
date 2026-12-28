import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { parseChecklist } from '../src/editor/document';
import { firstRunNote } from '../src/first-run';
import { IndexedDbStorage } from '../src/storage/indexed-db';
import { paneIds } from '../src/types';

describe('persistent note storage', () => {
  it('upgrades v1 without reseeding notes and persists colors separately from text', async () => {
    const name = 'color-upgrade-' + crypto.randomUUID();
    const original = { id: 'notes', text: '기존 내용', updatedAt: '2026-12-01' };
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('documents', { keyPath: 'id' }).put(original);
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
    const first = new IndexedDbStorage(name);
    expect(await first.loadColor('notes')).toBeNull();
    await first.saveColor('notes', '#6AFFF6');
    await first.saveColor('inbox', '#000000');
    await first.save([{ id: 'inbox', text: '기록' }]);
    const reopened = new IndexedDbStorage(name);
    expect(await reopened.load('notes', '안내')).toEqual(original);
    expect((await reopened.load('todo', '안내')).text).toBe('');
    expect(await Promise.all(paneIds.map(id => reopened.loadColor(id)))).toEqual(['#000000', '#6AFFF6', null]);
  });

  it('creates editable guides once and keeps the original date, edits and empty notes', async () => {
    const name = 'first-run-' + crypto.randomUUID();
    const first = new IndexedDbStorage(name);
    const options = { desktop: false, mac: true, date: new Date(2026, 11, 14) };
    const [inbox, notes, todo] = await Promise.all(paneIds.map(id =>
      first.load(id, firstRunNote(id, options))));
    expect(inbox.text).toContain('오른쪽 ↗를 누르면 TODO로 옮겨져요.');
    expect(notes.text).toContain('쑤첩에 오신 걸 환영해요!');
    expect(notes.text).not.toContain('핀을');
    expect(todo.text).toMatch(/^2026\.12\.14\.Mon\n/);
    expect(todo.text.split('\n').map(parseChecklist).filter(task => !!task).map(task => task.checked))
      .toEqual([true, false, false]);
    expect(todo.text).toContain('- 상단 체크리스트 아이콘 누르기\n- 줄 앞에 `[]` 입력하기');
    await first.save([{ id: 'inbox', text: '' }, { id: 'notes', text: '내 메모' }]);

    const reopened = new IndexedDbStorage(name);
    const nextDay = { ...options, date: new Date(2026, 11, 15) };
    const restored = await Promise.all(paneIds.map(id => reopened.load(id, firstRunNote(id, nextDay))));
    expect(restored.map(note => note.text)).toEqual(['', '내 메모', todo.text]);
  });

  it('leaves a missing pane blank when opening an existing database', async () => {
    const name = 'existing-' + crypto.randomUUID();
    await new IndexedDbStorage(name).save([{ id: 'todo', text: '기존 기록' }]);
    const reopened = new IndexedDbStorage(name);
    expect((await reopened.load('inbox', '첫 실행 안내')).text).toBe('');
  });

  it('includes the desktop pin tip and the platform shortcut in NOTES', () => {
    const mac = firstRunNote('notes', { desktop: true, mac: true });
    expect(mac).toContain('- ⌘ + B');
    expect(mac).toContain('- 핀을 누르면 항상 위에 고정돼요.');
    expect(firstRunNote('notes', { desktop: true, mac: false })).toContain('Ctrl + I');
  });

  it('reopens edited content without replacing it with demo text', async () => {
    const name = 'restart-' + crypto.randomUUID();
    const first = new IndexedDbStorage(name);
    await first.load('notes', '처음 메모');
    await first.save([{ id: 'notes', text: '수정한 메모\n두 번째 줄' }]);
    const reopened = new IndexedDbStorage(name);
    expect((await reopened.load('notes', '다른 기본값')).text).toBe('수정한 메모\n두 번째 줄');
  });

  it('commits a move as one batch and preserves the order of queued saves', async () => {
    const storage = new IndexedDbStorage('move-' + crypto.randomUUID());
    const before = storage.save([{ id: 'inbox', text: '- [ ] 옮길 일' }]);
    const move = storage.save([{ id: 'inbox', text: '' }, { id: 'todo', text: '날짜\n- [ ] 옮길 일' }]);
    const after = storage.save([{ id: 'todo', text: '날짜\n- [ ] 옮길 일\n추가 입력' }]);
    await Promise.all([before, move, after]);
    expect((await storage.load('inbox', '기본값')).text).toBe('');
    expect((await storage.load('todo', '')).text).toBe('날짜\n- [ ] 옮길 일\n추가 입력');
  });
});
