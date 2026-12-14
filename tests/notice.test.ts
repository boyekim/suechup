import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleNotice } from '../src/use-notice';

describe('notice dismissal', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    [{ text: '복사했어요.' }, 4_000],
    [{ text: '삭제했어요.', undo: () => {} }, 6_000],
    [{ text: '저장에 실패했어요.', error: true }, 10_000],
  ] as const)('dismisses %o after %i ms', (notice, duration) => {
    const element = Object.assign(new EventTarget(), { matches: () => false });
    const dismiss = vi.fn();
    const dispose = scheduleNotice(element, notice, dismiss);
    vi.advanceTimersByTime(duration - 1);
    expect(dismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(dismiss).toHaveBeenCalledOnce();
    dispose();
  });

  it('waits for both hover and keyboard focus to leave, then uses the remaining time', () => {
    let focused = false;
    const element = Object.assign(new EventTarget(), { matches: () => focused });
    const dismiss = vi.fn();
    const dispose = scheduleNotice(element, { text: '삭제했어요.', undo: () => {} }, dismiss);
    vi.advanceTimersByTime(2_000);
    element.dispatchEvent(new Event('mouseenter'));
    vi.advanceTimersByTime(8_000);
    focused = true;
    element.dispatchEvent(new Event('focusin'));
    element.dispatchEvent(new Event('mouseleave'));
    vi.advanceTimersByTime(8_000);
    focused = false;
    element.dispatchEvent(new Event('focusout'));
    vi.advanceTimersByTime(3_999);
    expect(dismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(dismiss).toHaveBeenCalledOnce();
    dispose();
  });

  it('cancels the old timer when a notice is replaced', () => {
    const element = Object.assign(new EventTarget(), { matches: () => false });
    const dismiss = vi.fn();
    const dispose = scheduleNotice(element, { text: '첫 번째' }, dismiss);
    vi.advanceTimersByTime(3_000);
    dispose();
    const clear = scheduleNotice(element, { text: '두 번째' }, dismiss);
    vi.advanceTimersByTime(3_999);
    expect(dismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(dismiss).toHaveBeenCalledOnce();
    clear();
  });
});
