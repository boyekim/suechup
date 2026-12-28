import { useCallback, useRef } from 'react';
import { Undo2 } from 'lucide-react';
import { NotePane } from './components/NotePane';
import type { NoteEditor } from './editor/create-editor';
import { taskText } from './editor/document';
import { IndexedDbStorage } from './storage/indexed-db';
import type { LineAction, PaneId } from './types';
import { useNotice } from './use-notice';

const storage = new IndexedDbStorage();

export function App() {
  const editors = useRef(new Map<PaneId, NoteEditor>());
  const { notice: toast, setNotice: setToast, noticeRef, clearUndo } = useNotice();
  const onError = useCallback((text: string) => setToast({ text, error: true }), [setToast]);

  const onReady = useCallback((pane: PaneId, editor: NoteEditor | null) => {
    if (editor) editors.current.set(pane, editor); else editors.current.delete(pane);
  }, []);

  const persist = useCallback(async (panes: PaneId[]) => {
    const captures = panes.map(pane => editors.current.get(pane)?.capture()).filter(capture => !!capture);
    try {
      await storage.save(captures.map(capture => capture.document));
      captures.forEach(capture => capture.success());
    } catch {
      captures.forEach(capture => capture.failure());
      setToast({ text: '저장에 실패했어요. 입력 내용은 화면에 유지되고 있어요.', error: true });
    }
  }, [setToast]);

  const onAction = useCallback((action: LineAction) => {
    const source = editors.current.get(action.pane);
    if (!source) return;
    const line = source.view.state.doc.lineAt(action.from);
    if (action.kind === 'delete') {
      source.deleteLine(line.from);
      setToast({ text: '항목을 삭제했어요.', undo: () => { source.undo(); setToast(null); } });
      return;
    }
    const text = taskText(line.text);
    if (!text.trim()) { setToast({ text: '할 일을 먼저 적어주세요.' }); return; }
    const destination: PaneId = action.pane === 'todo' ? 'inbox' : 'todo';
    const target = editors.current.get(destination);
    if (!target) { setToast({ text: '포스트잇을 준비하고 있어요. 잠시 후 다시 눌러주세요.' }); return; }
    target.appendTask(line.text);
    if (action.pane === 'inbox') source.deleteLine(line.from);
    // Both documents are committed in one IndexedDB transaction for a move.
    void persist(action.pane === 'inbox' ? ['inbox', 'todo'] : ['inbox']);
    setToast({ text: action.pane === 'todo' ? 'INBOX에 복사했어요. 원본은 그대로 남아 있어요.' : 'TODO 맨 아래에 추가했어요.' });
  }, [persist, setToast]);

  return <main className="workspace">
    <div className="workspace-brand"><img src="/suechup.png" width={22} height={22} alt="" /><span>SUECHUP</span></div>
    <div className="notes-layout">
      <NotePane pane="inbox" storage={storage} onReady={onReady} onChange={clearUndo} onAction={onAction} onError={onError} />
      <NotePane pane="notes" storage={storage} onReady={onReady} onChange={clearUndo} onAction={onAction} onError={onError} />
      <NotePane pane="todo" storage={storage} onReady={onReady} onChange={clearUndo} onAction={onAction} onError={onError} />
    </div>
    <div ref={noticeRef} className="toast" role="status" aria-live="polite">{toast?.text}{toast?.undo && <button onClick={toast.undo}><Undo2 size={13} />삭제 취소</button>}</div>
  </main>;
}
