import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { preview } from 'vite';
import config from '../src-tauri/tauri.conf.json' with { type: 'json' };

const todo = config.app.windows.find(window => window.label === 'todo');
let server, browser;
before(async () => {
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  browser = process.env.SUECHUP_TEST_BROWSER === 'webkit'
    ? await webkit.launch()
    : await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chrome' });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Exercise the built desktop UI without reading or writing a user's notes.
function mockNoteWindow(text = '- [ ] 산책하기\n- [ ] 책 읽기') {
  const label = new URLSearchParams(location.search).get('pane') ?? 'todo';
  window.isTauri = true;
  window.colorWrites = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label } },
    transformCallback: () => 1,
    invoke: async (command, args) => {
      if (command === 'load_note') return { id: label, text, revision: 1 };
      if (command === 'save_note') {
        window.savedText = args.text;
        return { id: label, text: args.text, revision: args.expectedRevision + 1 };
      }
      if (command === 'window_color') return localStorage.getItem(label);
      if (command === 'set_window_color') {
        if (window.failColor) throw new Error('disk full');
        window.colorWrites.push(args.color);
        localStorage.setItem(label, args.color);
      }
      if (command === 'window_pinned') return false;
      if (command === 'toggle_window_pin') throw new Error('창을 고정하지 못했어요. '.repeat(30));
    },
  };
}

test('presets preview without saving and colors persist and reset independently', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(server.resolvedUrls.local[0]);
  const colors = () => page.locator('.note').evaluateAll(panes => panes.map(p => p.style.getPropertyValue('--note-paper')));
  const original = ['#E3F2C1', '#FFF4D2', '#F8E8EE'];
  const notes = page.locator('.note-notes');
  const trigger = notes.locator('.palette-button');
  await trigger.click();
  assert.equal(await notes.locator('.color-swatches button').count(), 8);
  const sky = notes.getByRole('button', { name: '하늘' });
  await sky.hover();
  assert.deepEqual(await colors(), [original[0], '#D7EBFC', original[2]]);
  await page.keyboard.press('Escape');
  assert.deepEqual(await colors(), original);
  await trigger.click();
  await sky.click();
  await page.locator('.note-inbox .palette-button').click();
  await page.locator('.note-inbox .color-direct').click();
  await page.locator('.hex-field input').fill('6afff6');
  await page.getByRole('button', { name: '색상 선택 완료' }).click();
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.note[data-color-loading=false]').length === 3);
  assert.deepEqual(await colors(), ['#6AFFF6', '#D7EBFC', original[2]]);
  await trigger.click();
  await page.getByRole('button', { name: '기본색으로' }).click();
  assert.deepEqual(await colors(), ['#6AFFF6', original[1], original[2]]);
});

for (const { label, minWidth, minHeight } of config.app.windows) {
  test(`${label} fits the palette, wheel and RGB controls at minimum size`, async t => {
    const page = await browser.newPage({ viewport: { width: minWidth, height: minHeight } });
    t.after(() => page.close());
    await page.addInitScript(mockNoteWindow);
    await page.goto(server.resolvedUrls.local[0] + '?pane=' + label);
    const paper = () => page.locator('.note').evaluate(p => p.style.getPropertyValue('--note-paper'));
    const trigger = page.locator('.palette-button');
    async function fits() {
      const { x, y, width, height } = await page.getByRole('dialog').boundingBox();
      assert.ok(x >= 0 && x + width <= minWidth && y >= 34 && y + height <= minHeight);
    }
    await trigger.click();
    await fits();
    await page.locator('.color-direct').click();
    await fits();
    const wheel = await page.locator('.color-wheel').boundingBox();
    const center = wheel.x + wheel.width / 2;
    await page.mouse.move(center, wheel.y + 3);
    await page.mouse.down();
    const start = await paper();
    await page.mouse.move(center, wheel.y + wheel.height - 2, { steps: 4 });
    const preview = await paper();
    assert.notEqual(preview, start);
    assert.deepEqual(await page.evaluate(() => window.colorWrites), []);
    await page.mouse.up();
    await page.waitForFunction(() => window.colorWrites.length > 0);
    assert.equal(await page.evaluate(() => window.colorWrites.length), 1);
    assert.equal(await page.evaluate(() => window.colorWrites[0]), preview);

    const range = await page.getByRole('slider', { name: '밝기' }).boundingBox();
    await page.mouse.move(range.x + range.width - 6, range.y + range.height / 2);
    await page.mouse.down();
    await page.mouse.move(range.x + range.width * .2, range.y + range.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => window.colorWrites.length >= 2);
    assert.equal(await page.evaluate(() => window.colorWrites.length), 2);
    assert.notEqual(await paper(), preview);
    assert.equal(await page.locator('.note').evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)');

    const hex = page.locator('.hex-field input');
    await hex.fill('#000000');
    await page.locator('.color-channels input').first().fill('106');
    assert.equal(await hex.inputValue(), '#6A0000');
    await hex.fill('invalid');
    await hex.press('Enter');
    assert.equal(await hex.inputValue(), '#6A0000');
    await page.keyboard.press('Escape');
    await page.reload();
    await trigger.waitFor();
    assert.equal(await paper(), '#6A0000');
    assert.equal(await page.evaluate(() => window.savedText), undefined);
    await page.evaluate(() => { window.failColor = true; });
    await trigger.click();
    await page.getByRole('button', { name: '민트' }).click();
    await page.getByText(/색상을 저장하지 못해/).waitFor();
    assert.equal(await paper(), '#6A0000');
  });
}

test('Enter, Tab and Shift+Tab edit bullets and save Markdown without moving focus', async t => {
  const page = await browser.newPage({ viewport: { width: todo.width, height: todo.height } });
  t.after(() => page.close());
  await page.addInitScript(mockNoteWindow, '');
  await page.goto(server.resolvedUrls.local[0]);
  const editor = page.locator('.cm-content');
  const lines = editor.locator('.cm-line');
  await editor.focus();
  await page.keyboard.press('Minus');
  await page.keyboard.press('Enter');
  assert.deepEqual(await lines.allTextContents(), ['• ']);
  await page.keyboard.insertText('상위');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('하위');
  await page.keyboard.press('Enter');
  assert.deepEqual(await lines.allTextContents(), ['• 상위', '  • 하위', '  • ']);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.insertText('다음');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('본문');
  assert.deepEqual(await lines.allTextContents(), ['• 상위', '  • 하위', '• 다음', '본문']);
  await page.locator('.status-saved').waitFor();
  assert.equal(await page.evaluate(() => window.savedText), '- 상위\n  - 하위\n- 다음\n본문');

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Tab');
  assert.deepEqual(await lines.allTextContents(), ['  - 상위', '    - 하위', '  - 다음', '  본문']);
  await page.keyboard.press('Shift+Tab');
  assert.deepEqual(await lines.allTextContents(), ['- 상위', '  - 하위', '- 다음', '본문']);
  assert.ok(await editor.evaluate(element => element === document.activeElement));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  assert.ok(await editor.evaluate(element => element !== document.activeElement));
});

test('starting a dash list keeps the bold line above it at body size', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(mockNoteWindow, '');
  await page.goto(server.resolvedUrls.local[0]);
  const editor = page.locator('.cm-content');
  await editor.focus();
  await page.keyboard.insertText('**해야하는 것**');
  await page.keyboard.press('Enter');

  const bodySize = await editor.evaluate(element => getComputedStyle(element).fontSize);
  const checkBold = async () => {
    const style = await editor.locator('.md-bold').first().evaluate(element => {
      const { fontSize, fontWeight } = getComputedStyle(element);
      return { fontSize, fontWeight };
    });
    assert.deepEqual(style, { fontSize: bodySize, fontWeight: '700' });
  };
  await page.keyboard.press('Minus');
  await checkBold();
  await page.keyboard.press('Space');
  await checkBold();
  assert.equal(await editor.locator('.cm-line').last().textContent(), '• ');
  await page.keyboard.press('ArrowUp');
  await checkBold();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.insertText('엥?');
  await checkBold();
  assert.equal(await editor.locator('.cm-line').last().textContent(), '• 엥?');
});

test('existing middle dots and Markdown bullets look and edit alike', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(mockNoteWindow, '기획 · 개발\n```\n· 코드\n```\n- 일정\n· 안내');
  await page.goto(server.resolvedUrls.local[0]);
  const editor = page.locator('.cm-content');
  await editor.waitFor();
  const lines = editor.locator('.cm-line');
  assert.deepEqual((await lines.allTextContents()).slice(-2), ['• 일정', '• 안내']);
  const bullets = await editor.locator('.md-bullet').evaluateAll(marks => marks.map(m => m.getBoundingClientRect().x));
  assert.equal(bullets.length, 2);
  assert.equal(bullets[0], bullets[1]);
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('하위');
  assert.equal(await lines.last().textContent(), '  • 하위');
  await page.locator('.status-saved').waitFor();
  assert.equal(await page.evaluate(() => window.savedText), '기획 · 개발\n```\n· 코드\n```\n- 일정\n- 안내\n  - 하위');
});

test('a native paragraph break continues a list once after composition and preserves task indentation', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(mockNoteWindow, '');
  await page.goto(server.resolvedUrls.local[0]);
  const editor = page.locator('.cm-content');
  await editor.focus();
  await page.keyboard.insertText('- 메모');
  const paragraph = composing => editor.evaluate((element, isComposing) => element.dispatchEvent(
    new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true, isComposing }),
  ), composing);
  assert.equal(await paragraph(true), true);
  await editor.dispatchEvent('compositionend');
  assert.equal(await paragraph(false), false);
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('할 일');
  await page.locator('.checklist-button').click();
  await page.keyboard.press('Enter');
  assert.equal(await editor.getByRole('checkbox').count(), 2);
  await page.locator('.status-saved').waitFor();
  assert.equal(await page.evaluate(() => window.savedText), '- 메모\n  - [ ] 할 일\n  - [ ] ');
});

test('checking nested tasks strikes only the text, leaving indentation and empty tasks clear', async t => {
  const page = await browser.newPage({ viewport: { width: todo.width, height: todo.height } });
  t.after(() => page.close());
  const text = '- [x] 상위 항목\n  - [ ] 피드백 요청하기\n    - [x]   배포하기  \n  - [x] ';
  await page.addInitScript(mockNoteWindow, text);
  await page.goto(server.resolvedUrls.local[0]);
  const editor = page.locator('.cm-content');
  const checkbox = editor.getByRole('checkbox', { name: '피드백 요청하기 완료' });
  const struckText = () => editor.locator('.cm-line, .cm-line *').evaluateAll(elements =>
    elements.filter(el => getComputedStyle(el).textDecorationLine.includes('line-through')).map(el => el.textContent),
  );
  await checkbox.click();
  assert.deepEqual(await struckText(), ['상위 항목', '피드백 요청하기', '배포하기']);
  await checkbox.click();
  assert.deepEqual(await struckText(), ['상위 항목', '배포하기']);
});

test('wrapped items align under the text and Backspace keeps the indentation', async t => {
  const page = await browser.newPage({ viewport: { width: todo.minWidth, height: todo.height } });
  t.after(() => page.close());
  await page.addInitScript(mockNoteWindow, '');
  await page.goto(server.resolvedUrls.local[0]);
  const editor = page.locator('.cm-content');
  await editor.focus();
  await page.keyboard.insertText('- 상위');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('길게 쓴 메모가 여러 줄에 걸쳐도 같은 항목의 본문은 나란히 보여요.');
  const positions = await editor.locator('.cm-line').last().evaluate(line => {
    const text = line.lastChild;
    const range = document.createRange();
    range.setStart(text, text.textContent.indexOf('길'));
    range.setEnd(text, text.length);
    return [...range.getClientRects()].map(rect => rect.left);
  });
  assert.ok(positions.length > 1 && Math.abs(positions[0] - positions[1]) < 2);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('일반 문장');
  assert.equal(await editor.locator('.cm-line').last().textContent(), '  일반 문장');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await editor.locator('.cm-line').last().textContent(), '일반 문장');
});

for (const [width, height, deviceScaleFactor] of [
  [todo.width, todo.height, 1],
  [todo.minWidth, todo.minHeight, 1.25],
  [todo.minWidth, todo.minHeight, 1.5],
]) {
  test(`TODO notices leave the date button usable at ${width}×${height} (${deviceScaleFactor}x)`, async t => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor });
    t.after(() => page.close());
    await page.addInitScript(mockNoteWindow);
    await page.goto(server.resolvedUrls.local[0]);
    const footer = page.locator('.note-footer');
    const notice = page.getByRole('status');
    const date = page.getByRole('button', { name: '오늘 날짜 추가하기' });
    const initial = await footer.boundingBox();

    async function checkLayout() {
      await notice.waitFor();
      const editor = await page.locator('.editor-mount').boundingBox();
      const message = await notice.boundingBox();
      assert.ok(editor.y + editor.height < message.y, 'notice touches editor');
      assert.ok(message.y + message.height < initial.y, 'notice overlaps date footer');
      assert.ok(message.x >= 0 && message.x + message.width <= width, 'notice is clipped');
      assert.deepEqual(await footer.boundingBox(), initial, 'notice moved the footer');
      assert.equal(initial.y + initial.height, height, 'footer is not at the bottom');
      await date.click({ trial: true, timeout: 1500 });
    }

    const remove = page.getByRole('button', { name: '산책하기 삭제' });
    await remove.click();
    await checkLayout();
    await page.getByRole('button', { name: '삭제 취소' }).click();
    await remove.waitFor();
    await page.locator('.pin-button').click();
    await checkLayout();
    await date.click();
    await page.locator('.cm-line').filter({ hasText: /^\d{4}\.\d{2}\.\d{2}\./ }).waitFor();
  });
}
