import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, ChevronLeft, Sun } from 'lucide-react';
import { hexToRgb, hsvToRgb, normalizeHex, rgbToHex, rgbToHsv, wheelPosition, type HSV } from '../note-colors';

interface Props {
  color: string;
  onPreview(color: string): void;
  onSave(color: string): void;
  onBack(): void;
  onDone(): void;
}

function ColorField({ label, value, onEdit }: {
  label: string; value: string; onEdit(value: string): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const hex = label === 'HEX';
  const valid = (text: string) => hex ? !!normalizeHex(text) : /^\d{1,3}$/.test(text) && Number(text) <= 255;
  const hint = hex ? 'HEX 색상 코드' : label + ' (0–255)';
  return <label className={hex ? 'color-field hex-field' : 'color-field'} title={hint}>
    {hex ? <span className="color-sample" /> : label}
    <input aria-label={hint} type="text" inputMode={hex ? 'text' : 'numeric'} spellCheck={false}
      value={draft ?? value} aria-invalid={draft !== null && !valid(draft)}
      onFocus={event => event.target.select()}
      onChange={event => {
        const next = event.target.value.trim();
        setDraft(next);
        if (valid(next)) onEdit(next);
      }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      onBlur={() => setDraft(null)} />
  </label>;
}

export function ColorWheel({ color, onPreview, onSave, onBack, onDone }: Props) {
  // Keep HSV while dragging so black and gray don't lose the wheel position.
  const [hsv, setHsv] = useState(() => rgbToHsv(hexToRgb(color)));
  const slider = useRef<HTMLInputElement>(null);
  const rgb = hsvToRgb(hsv);
  const angle = hsv.hue * Math.PI / 180;
  const x = hsv.saturation * Math.sin(angle);
  const y = -hsv.saturation * Math.cos(angle);
  const brightness = Math.round(hsv.value * 100);

  function update(next: HSV, save: boolean) {
    setHsv(next);
    const paper = rgbToHex(hsvToRgb(next));
    if (save) onSave(paper);
    else onPreview(paper);
  }

  // Let the range control own its drag in both WebKit and WebView2. React's
  // onChange previews each input, the native change commits the final value.
  const commitBrightness = useEffectEvent((value: number) => update({ ...hsv, value }, true));
  useEffect(() => {
    const input = slider.current!;
    const commit = () => commitBrightness(input.valueAsNumber / 100);
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, []);

  function pick(event: PointerEvent<HTMLDivElement>, save: boolean) {
    const rect = event.currentTarget.getBoundingClientRect();
    update(wheelPosition(hsv, 2 * (event.clientX - rect.left) / rect.width - 1,
      2 * (event.clientY - rect.top) / rect.height - 1), save);
  }

  function move(event: KeyboardEvent) {
    const step = event.shiftKey ? .1 : .02;
    const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
    const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    update(wheelPosition(hsv, x + dx, y + dy), true);
  }

  return <div className="color-custom">
    <div className="color-top">
      <button aria-label="기본 팔레트로 돌아가기" title="기본 팔레트" onClick={onBack}><ChevronLeft size={16} /></button>
      <strong>직접 선택</strong>
      <ColorField label="HEX" value={rgbToHex(rgb)} onEdit={text => update(rgbToHsv(hexToRgb(normalizeHex(text)!), hsv.hue), true)} />
      <button aria-label="색상 선택 완료" title="완료" onClick={onDone}><Check size={16} /></button>
    </div>
    <div className="color-wheel" role="group" tabIndex={0} aria-label="색상환, 방향키로 색상과 채도 조절"
      onKeyDown={move}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pick(event, false);
      }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event, false); }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event, true); }}
      onPointerCancel={() => onSave(rgbToHex(rgb))}>
      <span className="wheel-shade" style={{ opacity: 1 - hsv.value }} />
      <span className="wheel-thumb" style={{ left: (50 + x * 50) + '%', top: (50 + y * 50) + '%' }} />
    </div>
    <label className="color-brightness">
      <Sun size={14} aria-hidden="true" /><span>밝기</span>
      <input ref={slider} type="range" min="0" max="100" aria-label="밝기" aria-valuetext={brightness + '%'} value={brightness}
        style={{ backgroundImage: 'linear-gradient(to right, #000, ' + rgbToHex(hsvToRgb({ ...hsv, value: 1 })) + ')' }}
        onChange={event => update({ ...hsv, value: event.target.valueAsNumber / 100 }, false)} />
      <span>{brightness}%</span>
    </label>
    <div className="color-channels">
      {['R', 'G', 'B'].map((channel, index) =>
        <ColorField key={channel} label={channel} value={String(rgb[index])} onEdit={text => {
          const next: typeof rgb = [...rgb];
          next[index] = Number(text);
          update(rgbToHsv(next, hsv.hue), true);
        }} />)}
    </div>
  </div>;
}
