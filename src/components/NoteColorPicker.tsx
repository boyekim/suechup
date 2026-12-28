import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Check, Palette, RotateCcw } from 'lucide-react';
import { defaultPaper, normalizeHex, palette } from '../note-colors';
import type { NoteStorage, PaneId } from '../types';
import { ColorWheel } from './ColorWheel';
import './note-color.css';

interface Props {
  pane: PaneId;
  storage: NoteStorage;
  busy?: boolean;
  onPaper(color: string): void;
  onError(message: string): void;
}

export function NoteColorPicker({ pane, storage, busy, onPaper, onError }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<'palette' | 'wheel' | null>(null);
  const [color, setColor] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const confirmed = useRef(defaultPaper[pane]);
  const latest = useRef(0);
  const open = panel !== null;

  useEffect(() => {
    let cancelled = false;
    void storage.loadColor(pane).catch(() => {
      if (!cancelled) onError('저장된 색상을 불러오지 못해 기본색으로 표시해요.');
      return null;
    }).then(value => {
      if (cancelled) return;
      const initial = normalizeHex(value) ?? defaultPaper[pane];
      confirmed.current = initial;
      setColor(initial);
      onPaper(initial);
    });
    return () => { cancelled = true; };
  }, [pane, storage, onPaper, onError]);

  const dismiss = useCallback(() => {
    setPanel(null);
    setHovered(null);
    if (color) onPaper(color);
  }, [color, onPaper]);

  useEffect(() => {
    if (!open) return;
    if (busy) { dismiss(); return; }
    function outside(event: Event) {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !trigger.current?.contains(event.target)) dismiss();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      dismiss();
      trigger.current?.focus({ preventScroll: true });
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('blur', dismiss);
    };
  }, [open, busy, dismiss]);

  useEffect(() => {
    if (!panel) return;
    const target = panel === 'wheel' ? '.color-wheel' : '[aria-pressed=true], .color-direct';
    menu.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }, [panel]);

  function close() {
    dismiss();
    trigger.current?.focus({ preventScroll: true });
  }

  function save(next: string) {
    onPaper(next);
    if (color === next) return;
    setColor(next);
    const request = ++latest.current;
    void storage.saveColor(pane, next).then(() => {
      confirmed.current = next;
    }).catch(() => {
      if (latest.current !== request) return;
      setPanel(null);
      setHovered(null);
      setColor(confirmed.current);
      onPaper(confirmed.current);
      onError('색상을 저장하지 못해 이전 색으로 되돌렸어요.');
    });
  }

  function choose(next: string) {
    close();
    save(next);
  }

  return <>
    <button ref={trigger} className="icon-button palette-button" aria-label={pane.toUpperCase() + ' 메모 색상'}
      title="메모 색상" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={!color || busy} onClick={() => open ? close() : setPanel('palette')}>
      <Palette size={16} strokeWidth={1.6} />
    </button>
    {open && color && <div ref={menu} id={id} className="color-menu" role="dialog" aria-label="메모 색상" data-tauri-drag-region="false">
      {panel === 'wheel' ?
        <ColorWheel color={color} onPreview={onPaper} onSave={save} onDone={close} onBack={() => setPanel('palette')} />
        : <>
          <div className="color-caption"><strong>메모 색상</strong>
            <span>{palette.find(entry => entry.paper === (hovered ?? color))?.name ?? color}</span>
          </div>
          <div className="color-swatches">
            {palette.map(({ paper, ink, name }) => <button key={paper} aria-label={name} aria-pressed={color === paper}
              onPointerEnter={event => {
                if (event.pointerType === 'mouse') { setHovered(paper); onPaper(paper); }
              }}
              onPointerLeave={() => { setHovered(null); onPaper(color); }}
              onClick={() => choose(paper)}>
              <span style={{ backgroundColor: paper, color: ink }}>{color === paper && <Check size={14} strokeWidth={2.4} />}</span>
            </button>)}
          </div>
          <div className="color-bottom">
            <button className="color-direct" onClick={() => setPanel('wheel')}><span />직접 선택</button>
            <button onClick={() => choose(defaultPaper[pane])}><RotateCcw size={13} />기본색으로</button>
          </div>
        </>}
    </div>}
  </>;
}
