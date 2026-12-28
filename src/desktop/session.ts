import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { NoteEditor } from '../editor/create-editor';
import type { NativeDocument, SqliteStorage } from '../storage/sqlite';
import type { PaneId } from '../types';

const PREPARE = 'suechup:prepare-transfer';
const PREPARED = 'suechup:prepared-transfer';
const FINISH = 'suechup:finish-transfer';
interface Prepare { id: string; source: PaneId }
interface Prepared { id: string; revision?: number; error?: string }
interface Finish { id: string; document?: NativeDocument }

export class DesktopSession {
  private unlisten: UnlistenFn[] = [];
  private locked?: { id: string; flushed: boolean };
  private recovery?: ReturnType<typeof setTimeout>;
  private geometryTimer?: ReturnType<typeof setTimeout>;
  private pending = new Map<string, (value: Prepared) => void>();
  private disposed = false;
  private readonly window = getCurrentWindow();
  private activeLock() { return this.locked; }

  constructor(
    private readonly pane: PaneId,
    private readonly editor: NoteEditor,
    private readonly storage: SqliteStorage,
    private readonly onBusy: (value: boolean) => void,
    private readonly onError: (message: string) => void,
  ) {}

  async start(): Promise<void> {
    const add = async (subscription: Promise<UnlistenFn>) => {
      const unlisten = await subscription;
      if (this.disposed) unlisten(); else this.unlisten.push(unlisten);
    };
    const scope = { target: { kind: 'Window' as const, label: this.pane } };
    await add(listen<Prepare>(PREPARE, event => { void this.prepare(event.payload); },scope));
    await add(listen<Prepared>(PREPARED, event => this.pending.get(event.payload.id)?.(event.payload),scope));
    await add(listen<Finish>(FINISH, event => { void this.finish(event.payload); },scope));
    await add(listen('suechup:hide-requested', () => { void this.hide(); },scope));
    await add(listen('suechup:quit', () => { void this.quit(); },scope));
    await add(listen<number>('suechup:cancel-exit', event => this.unlock(`exit-${event.payload}`), scope));
    await add(listen<number>('suechup:prepare-exit', event => { void this.prepareExit(event.payload); }, scope));
    const remember = () => {
      clearTimeout(this.geometryTimer);
      this.geometryTimer = setTimeout(() => { void invoke('remember_window').catch(() => {}); }, 250);
    };
    await add(this.window.onMoved(remember));
    await add(this.window.onResized(remember));
    if (!this.disposed) await invoke('window_ready');
  }

  private lock(id: string, recoverTransfer = true): void {
    this.locked = { id, flushed: false };
    this.editor.setReadOnly(true);this.onBusy(true);
    if (recoverTransfer) this.recovery = setTimeout(() => { void this.recover(id); }, 10_000);
  }
  private unlock(id: string): void {
    if (this.locked?.id !== id) return;
    clearTimeout(this.recovery);this.locked = undefined;
    this.editor.setReadOnly(false);this.onBusy(false);
  }
  private async recover(id: string): Promise<void> {
    if (this.locked?.id !== id) return;
    try {
      if (this.locked.flushed) {
        const document = await this.storage.load(this.pane, '');
        this.editor.acceptSavedText(document.text);
      }
    } catch { this.onError('연결을 복원하지 못했어요. 입력 내용은 그대로 유지하고 있어요.'); }
    finally { this.unlock(id); }
  }
  private async prepare(payload: Prepare): Promise<void> {
    if (this.disposed) return;
    if (this.locked) { await emitTo(payload.source, PREPARED, { id: payload.id, error: '다른 작업을 마치는 중이에요. 잠시 후 다시 눌러주세요.' });return; }
    this.lock(payload.id);
    try {
      await this.editor.flush();
      const lock=this.activeLock();
      if (!lock || lock.id !== payload.id) throw new Error('창의 연결이 바뀌었어요. 다시 눌러주세요.');
      lock.flushed = true;
      await emitTo(payload.source, PREPARED, { id: payload.id, revision: this.storage.revision });
    } catch (error) {
      this.unlock(payload.id);
      await emitTo(payload.source, PREPARED, { id: payload.id, error: String(error) });
    }
  }
  private async finish(payload: Finish): Promise<void> {
    if (this.locked?.id !== payload.id) return;
    if (payload.document) { this.storage.accept(payload.document);this.editor.acceptSavedText(payload.document.text); }
    this.unlock(payload.id);
  }

  async transfer(from: number): Promise<void> {
    if (this.locked || this.disposed) throw new Error('잠시 후 다시 눌러주세요.');
    const id = crypto.randomUUID();
    const destination: PaneId = this.pane === 'todo' ? 'inbox' : 'todo';
    this.lock(id);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const prepared = new Promise<Prepared>((resolve, reject) => {
      this.pending.set(id, resolve);
      timeout = setTimeout(() => reject(new Error('다른 포스트잇에 연결하지 못했어요. 창을 다시 열고 눌러주세요.')), 7_000);
    });
    // Attach a rejection handler before the source flush can yield.
    void prepared.catch(() => {});
    try {
      await this.editor.flush();
      const lock=this.activeLock();
      if (this.disposed || !lock || lock.id !== id) throw new Error('창이 다시 열리고 있어요. 잠시 후 다시 눌러주세요.');
      lock.flushed = true;
      await emitTo(destination, PREPARE, { id, source: this.pane });
      const result = await prepared;
      if (result.error || result.revision === undefined) throw new Error(result.error ?? '문서의 상태를 확인하지 못했어요.');
      const documents = await invoke<NativeDocument[]>('transfer_line', { sourceRevision: this.storage.revision, destinationRevision: result.revision, lineFromUtf16: from });
      const source = documents.find(document => document.id === this.pane)!;
      this.storage.accept(source);this.editor.acceptSavedText(source.text);
      await emitTo(destination, FINISH, { id, document: documents.find(document => document.id === destination) });
    } catch (error) {
      await emitTo(destination, FINISH, { id }).catch(() => {});
      throw error;
    } finally {
      clearTimeout(timeout);this.pending.delete(id);this.unlock(id);
    }
  }

  private async saveWindow(): Promise<void> {
    await this.editor.flush();
    // A color change can still be queued even when the text hasn't changed.
    await this.storage.flush();
    await invoke('remember_window');
  }
  async hide(): Promise<void> {
    try { await this.saveWindow();await this.window.hide(); }
    catch { this.onError('저장에 실패해서 창을 숨기지 않았어요. 다시 저장해주세요.'); }
  }
  private async prepareExit(id: number): Promise<void> {
    const key = `exit-${id}`;
    let saved = false;
    // The native app cancels all three locks together on error or timeout.
    // A transfer's recovery timer must never re-enable editing during installation.
    if (!this.disposed && !this.locked && !this.editor.view.composing) {
      this.lock(key, false);
      try {
        await this.saveWindow();
        saved = !this.disposed && this.activeLock()?.id === key;
      } catch {
        this.onError('메모와 창 설정을 저장하지 못해 작업을 멈췄어요.');
      }
    }
    try { await invoke('acknowledge_exit', { id, saved }); }
    catch { this.onError('저장 결과를 앱에 전달하지 못했어요.'); }
  }
  private async quit(): Promise<void> {
    try { await this.saveWindow();await invoke('acknowledge_quit'); }
    catch { await this.window.show();this.onError('저장하지 못한 내용이 있어 종료를 멈췄어요. 다시 저장해주세요.'); }
  }
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.geometryTimer);clearTimeout(this.recovery);
    for (const unlisten of this.unlisten) unlisten();
    if (this.locked) this.unlock(this.locked.id);
    void invoke('remember_window').catch(() => {});
  }
}
