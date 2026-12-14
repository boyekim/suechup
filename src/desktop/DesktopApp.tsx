import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { NotePane } from '../components/NotePane';
import { DesktopSession } from './session';
import { desktopStorage } from '../storage/sqlite';
import type { NoteEditor } from '../editor/create-editor';
import { todayText, taskText } from '../editor/document';
import { paneIds, type LineAction, type PaneId } from '../types';

export function DesktopApp() {
  const label = getCurrentWindow().label;
  const pane: PaneId = paneIds.includes(label as PaneId) ? label as PaneId : 'todo';
  const storage = useMemo(() => desktopStorage(pane), [pane]);
  const editor = useRef<NoteEditor | null>(null);
  const session = useRef<DesktopSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const initial = useMemo(() => pane === 'todo' ? `${todayText()}\n\n- [ ] 오늘 할 일 적어보기` : '', [pane]);

  useEffect(() => { void invoke<boolean>('window_pinned').then(setPinned).catch(() => {}); }, []);
  const onReady = useCallback((_: PaneId, handle: NoteEditor | null) => {
    session.current?.dispose();session.current = null;editor.current = handle;
    if (!handle) return;
    const current = new DesktopSession(pane,handle,storage,setBusy,text => setNotice({text}));
    session.current = current;
    void current.start().catch(error => setNotice({text:String(error)}));
  }, [pane, storage]);
  const onChange = useCallback(() => { setNotice(previous => previous?.undo ? null : previous); }, []);
  const onAction = useCallback((action: LineAction) => {
    const current = editor.current;
    if (!current || busy) return;
    const line = current.view.state.doc.lineAt(action.from);
    if (action.kind === 'delete') {
      current.deleteLine(line.from);setNotice({text:'항목을 삭제했어요.',undo:()=>{current.undo();setNotice(null);}});return;
    }
    if (!taskText(line.text).trim()) {setNotice({text:'할 일을 먼저 적어주세요.'});return;}
    void session.current?.transfer(line.from).then(() => setNotice({text:pane === 'todo' ? 'INBOX에 복사했어요. 원본은 그대로 남아 있어요.' : 'TODO 맨 아래에 추가했어요.'})).catch(error => setNotice({text:String(error)}));
  }, [pane,busy]);

  return <main className="desktop-workspace">
    <NotePane pane={pane} initialText={initial} storage={storage} onReady={onReady} onChange={onChange} onAction={onAction} desktop={{
      busy,pinned,
      onHide:()=>{void session.current?.hide();},
      onPin:()=>{void invoke<boolean>('toggle_window_pin').then(setPinned).catch(error=>setNotice({text:String(error)}));},
    }}/>
    {notice && <div className="desktop-notice" role="status" aria-live="polite"><span>{notice.text}</span>{notice.undo && <button onClick={notice.undo}>삭제 취소</button>}<button aria-label="알림 닫기" onClick={()=>setNotice(null)}>×</button></div>}
  </main>;
}
