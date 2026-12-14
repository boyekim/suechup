import { useCallback, useMemo, useRef, useState } from 'react';
import { BookOpenText, Undo2 } from 'lucide-react';
import { NotePane } from './components/NotePane';
import type { NoteEditor } from './editor/create-editor';
import { todayText, taskText } from './editor/document';
import { IndexedDbStorage } from './storage/indexed-db';
import type { LineAction, PaneId } from './types';

const storage = new IndexedDbStorage();

interface Toast { text: string; undo?: () => void }

export function App() {
  const editors = useRef(new Map<PaneId, NoteEditor>());
  const [toast, setToast] = useState<Toast | null>(null);
  const initial = useMemo(() => ({
    todo: `${todayText()}\n\n- [ ] 수첩 첫 페이지 써보기\n- [ ] 산책 20분\n- [x] 오늘 할 일 정리하기\n\n떠오른 생각도 사이사이에 적어두기.`,
    inbox: '- [ ] 읽고 싶은 책 찾아보기\n- [ ] 사진 정리하기',
    notes: '작게 시작하고,\n매일 조금씩.\n\n주말에 할 것\n서점 들르기\n커피 원두 사기',
  }), []);

  const onReady = useCallback((pane: PaneId, editor: NoteEditor | null) => {
    if (editor) editors.current.set(pane, editor); else editors.current.delete(pane);
  }, []);
  const onChange = useCallback(() => { setToast(previous => previous?.undo ? null : previous); }, []);

  const persist = useCallback(async (panes: PaneId[]) => {
    const captures = panes.map(pane => editors.current.get(pane)?.capture()).filter(capture => !!capture);
    try {
      await storage.save(captures.map(capture => capture.document));
      captures.forEach(capture => capture.success());
    } catch {
      captures.forEach(capture => capture.failure());
      setToast({ text: '저장에 실패했어요. 입력 내용은 화면에 유지되고 있어요.' });
    }
  }, []);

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
  }, [persist]);

  return <main className="workspace">
    <div className="workspace-brand"><BookOpenText size={16} strokeWidth={1.5} /><span>SUECHUP</span></div>
    <div className="notes-layout">
      <NotePane pane="inbox" initialText={initial.inbox} storage={storage} onReady={onReady} onChange={onChange} onAction={onAction} />
      <NotePane pane="notes" initialText={initial.notes} storage={storage} onReady={onReady} onChange={onChange} onAction={onAction} />
      <NotePane pane="todo" initialText={initial.todo} storage={storage} onReady={onReady} onChange={onChange} onAction={onAction} />
    </div>
    <div className="toast" role="status" aria-live="polite">{toast?.text}{toast?.undo && <button onClick={toast.undo}><Undo2 size={13} />삭제 취소</button>}</div>
  </main>;
}
