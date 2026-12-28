import { invoke } from '@tauri-apps/api/core';
import type { NoteDocument, NoteStorage, PaneId } from '../types';

export interface NativeDocument extends NoteDocument { revision: number }

export class SqliteStorage implements NoteStorage {
  private tail: Promise<void> = Promise.resolve();
  private current?: NativeDocument;
  constructor(readonly pane: PaneId) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }
  loadColor(id: PaneId): Promise<string | null> {
    if (id !== this.pane) return Promise.reject(new Error('다른 창의 색상을 불러올 수 없어요.'));
    return this.enqueue(() => invoke<string | null>('window_color'));
  }
  saveColor(id: PaneId, color: string): Promise<void> {
    if (id !== this.pane) return Promise.reject(new Error('다른 창의 색상을 변경할 수 없어요.'));
    return this.enqueue(() => invoke<void>('set_window_color', { color }));
  }
  async flush(): Promise<void> {
    await this.tail;
  }
  load(id: PaneId, initialText: string): Promise<NativeDocument> {
    if (id !== this.pane) return Promise.reject(new Error('다른 창의 문서를 직접 불러올 수 없어요.'));
    return this.enqueue(async () => {
      const record = await invoke<NativeDocument>('load_note', { initialText });
      this.current = record; return record;
    });
  }
  save(documents: ReadonlyArray<{ id: PaneId; text: string }>): Promise<void> {
    const snapshot = documents.map(document => ({ ...document }));
    return this.enqueue(async () => {
      for (const document of snapshot) {
        if (document.id !== this.pane || !this.current) throw new Error('저장할 문서를 찾지 못했어요.');
        this.current = await invoke<NativeDocument>('save_note', { text: document.text, expectedRevision: this.current.revision });
      }
    });
  }
  get revision(): number {
    if (!this.current) throw new Error('문서를 불러오는 중이에요.');
    return this.current.revision;
  }
  accept(document: NativeDocument): void {
    if (document.id !== this.pane) throw new Error('문서와 창이 일치하지 않아요.');
    if (!this.current || document.revision >= this.current.revision) this.current = document;
  }
}

// Keep the save queue alive when React refreshes a component during development.
const adapters: Map<PaneId, SqliteStorage> = import.meta.hot?.data.sqliteAdapters ?? new Map();
if (import.meta.hot) import.meta.hot.data.sqliteAdapters = adapters;
export function desktopStorage(pane: PaneId): SqliteStorage {
  if (!adapters.has(pane)) adapters.set(pane, new SqliteStorage(pane));
  return adapters.get(pane)!;
}
