import { useCallback, useEffect, useRef, useState } from 'react';

interface Notice {
  text: string;
  undo?: () => void;
  error?: boolean;
}

interface NoticeElement extends EventTarget {
  matches(selector: string): boolean;
}

export function scheduleNotice(element: NoticeElement, notice: Notice, dismiss: () => void) {
  let remaining = notice.error ? 10_000 : notice.undo ? 6_000 : 4_000;
  let started: number;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pause = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    remaining -= performance.now() - started;
  };
  const resume = () => {
    if (timer !== undefined || element.matches(':hover, :focus-within')) return;
    started = performance.now();
    timer = setTimeout(dismiss, remaining);
  };

  element.addEventListener('mouseenter', pause);
  element.addEventListener('mouseleave', resume);
  element.addEventListener('focusin', pause);
  element.addEventListener('focusout', resume);
  resume();
  return () => {
    clearTimeout(timer);
    element.removeEventListener('mouseenter', pause);
    element.removeEventListener('mouseleave', resume);
    element.removeEventListener('focusin', pause);
    element.removeEventListener('focusout', resume);
  };
}

export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const clearUndo = useCallback(() => setNotice(previous => previous?.undo ? null : previous), []);

  useEffect(() => {
    if (!notice || !noticeRef.current) return;
    return scheduleNotice(noticeRef.current, notice, () => {
      setNotice(current => current === notice ? null : current);
    });
  }, [notice]);

  return { notice, setNotice, noticeRef, clearUndo };
}
