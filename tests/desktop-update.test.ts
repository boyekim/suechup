import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopSession } from '../src/desktop/session';
import type { NoteEditor } from '../src/editor/create-editor';
import type { SqliteStorage } from '../src/storage/sqlite';

const { events, invoke } = vi.hoisted(() => ({
  events: new Map<string, (event: { payload: number }) => void>(),
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onMoved: async () => () => {}, onResized: async () => () => {} }),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, listener: (event: { payload: number }) => void) => {
    events.set(name, listener);
    return () => events.delete(name);
  },
}));

async function openSession() {
  const editor = {
    view: { composing: false },
    setReadOnly: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
  };
  const onError = vi.fn();
  const storage = { flush: vi.fn().mockResolvedValue(undefined) };
  const session = new DesktopSession('notes', editor as unknown as NoteEditor, storage as unknown as SqliteStorage, vi.fn(), onError);
  await session.start();
  invoke.mockClear();
  return { editor, storage, onError, session };
}

const prepare = (payload: number) => events.get('suechup:prepare-exit')!({ payload });
const cancel = (payload: number) => events.get('suechup:cancel-exit')!({ payload });

describe('saving notes before an update or uninstall', () => {
  afterEach(() => { events.clear(); vi.useRealTimers(); });

  it('waits for the save and keeps the editor locked until cancellation or restart', async () => {
    vi.useFakeTimers();
    const { session, editor, storage } = await openSession();
    let finish!: () => void;
    editor.flush.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    prepare(5);
    expect(editor.setReadOnly).toHaveBeenCalledWith(true);
    expect(invoke).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(storage.flush).toHaveBeenCalledOnce();
    expect(invoke.mock.calls).toEqual([['remember_window'], ['acknowledge_exit', { id: 5, saved: true }]]);
    cancel(4);
    expect(editor.setReadOnly).toHaveBeenCalledTimes(1);
    cancel(5);
    expect(editor.setReadOnly).toHaveBeenLastCalledWith(false);
    session.dispose();
  });

  it('does not let an exit interrupt Korean text composition', async () => {
    const { session, editor } = await openSession();
    editor.view.composing = true;
    prepare(2);
    expect(editor.flush).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('acknowledge_exit', { id: 2, saved: false });
    session.dispose();
  });

  it('rejects a failed save and lets the user continue editing after cancellation', async () => {
    const { session, editor, onError } = await openSession();
    editor.flush.mockRejectedValueOnce(new Error('disk full'));
    prepare(3);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('acknowledge_exit', { id: 3, saved: false }));
    expect(onError).toHaveBeenCalledWith('메모와 창 설정을 저장하지 못해 작업을 멈췄어요.');
    cancel(3);
    expect(editor.setReadOnly).toHaveBeenLastCalledWith(false);
    session.dispose();
  });
});
