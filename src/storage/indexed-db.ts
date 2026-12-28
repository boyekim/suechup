import type { NoteDocument, NoteStorage, PaneId } from '../types';

const STORE = 'documents';
const COLORS = 'colors';

export class IndexedDbStorage implements NoteStorage {
  private database?: Promise<IDBDatabase>;
  private firstRun = false;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly name = 'suechup-editor-v1') {}

  private open(): Promise<IDBDatabase> {
    return this.database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, 2);
      this.firstRun = false;
      request.onupgradeneeded = event => {
        this.firstRun = event.oldVersion === 0;
        if (this.firstRun) request.result.createObjectStore(STORE, { keyPath: 'id' });
        request.result.createObjectStore(COLORS);
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => { database.close(); this.database = undefined; };
        resolve(database);
      };
      request.onerror = () => { this.database = undefined; reject(request.error); };
      request.onblocked = () => reject(new Error('다른 Suechup 창을 닫은 뒤 다시 시도해주세요.'));
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }

  loadColor(id: PaneId): Promise<string | null> {
    return this.enqueue(async () => {
      const database = await this.open();
      return new Promise<string | null>((resolve, reject) => {
        const request = database.transaction(COLORS).objectStore(COLORS).get(id);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
      });
    });
  }

  saveColor(id: PaneId, color: string): Promise<void> {
    return this.enqueue(async () => {
      const database = await this.open();
      return new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(COLORS, 'readwrite');
        transaction.objectStore(COLORS).put(color, id);
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
    });
  }

  load(id: PaneId, initialText: string): Promise<NoteDocument> {
    return this.enqueue(async () => {
      const database = await this.open();
      return new Promise<NoteDocument>((resolve, reject) => {
        const transaction = database.transaction(STORE, 'readwrite');
        const store = transaction.objectStore(STORE);
        const request = store.get(id);
        let document: NoteDocument;
        request.onsuccess = () => {
          document = request.result ?? { id, text: this.firstRun ? initialText : '', updatedAt: new Date().toISOString() };
          if (!request.result) store.put(document);
        };
        transaction.oncomplete = () => resolve(document);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error('불러오기가 취소됐어요.'));
      });
    });
  }

  save(documents: ReadonlyArray<{ id: PaneId; text: string }>): Promise<void> {
    const snapshot = documents.map(document => ({ ...document, updatedAt: new Date().toISOString() }));
    return this.enqueue(async () => {
      const database = await this.open();
      return new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE, 'readwrite');
        const store = transaction.objectStore(STORE);
        for (const document of snapshot) store.put(document);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error('저장이 취소됐어요.'));
      });
    });
  }
}
