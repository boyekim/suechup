import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDbStorage } from '../src/storage/indexed-db';

describe('persistent note storage', () => {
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
