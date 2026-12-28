import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CalendarDays, ListTodo, Pin, PinOff, RotateCw, X } from 'lucide-react';
import { createNoteEditor, type NoteEditor } from '../editor/create-editor';
import { firstRunNote } from '../first-run';
import { defaultPaper, noteInk } from '../note-colors';
import { NoteColorPicker } from './NoteColorPicker';
import type { LineAction, NoteStorage, PaneId, SaveStatus } from '../types';

interface Props {
  pane: PaneId;
  storage: NoteStorage;
  onReady(pane: PaneId, editor: NoteEditor | null): void;
  onChange(): void;
  onAction(action: LineAction): void;
  onError(message: string): void;
  desktop?: { busy: boolean; pinned: boolean; onHide(): void; onPin(): void };
  notice?: ReactNode;
}

const labels = { saved: '저장됨', saving: '저장 중', loading: '불러오는 중', error: '저장 실패' };
const mac = navigator.userAgent.includes('Macintosh');
const pinLabel = mac ? '모든 데스크탑에서 항상 위에 표시' : '항상 위에 표시';

export function NotePane(props: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<NoteEditor | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [status, setStatus] = useState<SaveStatus>('loading');
  const [loadError, setLoadError] = useState(false);
  const [paper, setPaper] = useState<string>();
  const desktop = !!props.desktop;

  useEffect(() => {
    let cancelled = false;
    const initialText = firstRunNote(props.pane, { desktop, mac });
    void props.storage.load(props.pane, initialText).then(document => {
      if (cancelled || !parent.current) return;
      editor.current = createNoteEditor({
        parent: parent.current, pane: props.pane, text: document.text, storage: props.storage,
        onStatus: setStatus,
        onChange: () => callbacks.current.onChange(),
        onAction: action => callbacks.current.onAction(action),
      });
      callbacks.current.onReady(props.pane, editor.current);
    }).catch(() => { if (!cancelled) { setStatus('error'); setLoadError(true); } });
    return () => {
      cancelled = true;
      callbacks.current.onReady(props.pane, null);
      editor.current?.destroy();
      editor.current = null;
    };
  }, [props.pane, props.storage, desktop]);

  const background = paper ?? defaultPaper[props.pane];
  const ink = noteInk(background);
  return <section className={`note note-${props.pane}`} aria-label={`${props.pane.toUpperCase()} 포스트잇`}
    style={{ '--note-paper': background, '--note-ink': ink } as CSSProperties}
    data-dark={ink === '#FFFFFF'} data-color-loading={!paper}>
    <header className={`note-header ${props.desktop ? 'draggable-header' : ''}`} data-tauri-drag-region={props.desktop ? true : undefined}>
      <h2 data-tauri-drag-region={props.desktop ? true : undefined}>{props.pane.toUpperCase()}</h2>
      <div className="note-header-actions">
        <span className={`save-status status-${status}`} aria-live="polite">{props.desktop?.busy ? '처리 중' : labels[status]}</span>
        {status === 'error' && !loadError && <button className="icon-button" aria-label="다시 저장" onClick={() => { void editor.current?.flush().catch(() => {}); }}><RotateCw size={14} /></button>}
        <NoteColorPicker pane={props.pane} storage={props.storage} busy={props.desktop?.busy} onPaper={setPaper} onError={props.onError} />
        <button className="icon-button checklist-button" aria-label={`${props.pane.toUpperCase()} 체크리스트 전환`} title="체크리스트 · Ctrl/⌘ + Shift + 9" disabled={!editor.current || props.desktop?.busy} onClick={() => editor.current?.toggleChecklist()}><ListTodo size={17} strokeWidth={1.6} /></button>
        {props.desktop && <>
          <button className="icon-button pin-button" aria-label={pinLabel} aria-pressed={props.desktop.pinned} title={pinLabel} onClick={props.desktop.onPin}>{props.desktop.pinned ? <Pin size={14}/> : <PinOff size={14}/>}</button>
          <button className="icon-button" aria-label="포스트잇 숨기기" title="저장 후 숨기기" disabled={props.desktop.busy} onClick={props.desktop.onHide}><X size={15}/></button>
        </>}
      </div>
    </header>
    <div className="editor-mount" ref={parent} />
    {loadError && <div className="load-error" role="alert">메모를 불러오지 못했어요. 창을 새로고침해서 다시 시도해주세요.</div>}
    {props.notice}
    {props.pane === 'todo' && <footer className="note-footer"><button className="date-button" disabled={!editor.current || props.desktop?.busy} onClick={() => editor.current?.insertToday()}><CalendarDays size={14} strokeWidth={1.6} />오늘 날짜 추가하기</button></footer>}
  </section>;
}
