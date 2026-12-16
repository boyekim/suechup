import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import config from '../src-tauri/tauri.conf.json' with { type: 'json' };

const todo = config.app.windows.find(window => window.label === 'todo');
let server, browser;
before(async () => {
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chrome' });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Exercise the built desktop UI without reading or writing a user's notes.
function mockTodoWindow(text = '- [ ] 산책하기\n- [ ] 책 읽기') {
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'todo' } },
    transformCallback: () => 1,
    invoke: async (command, args) => {
      if (command === 'load_note') return { id: 'todo', text, revision: 1 };
      if (command === 'save_note') {
        window.savedText = args.text;
        return { id: 'todo', text: args.text, revision: args.expectedRevision + 1 };
      }
      if (command === 'window_pinned') return false;
      if (command === 'toggle_window_pin') throw new Error('창을 고정하지 못했어요. '.repeat(30));
    },
  };
}

test('Enter, Tab and Shift+Tab edit bullets and save Markdown without moving focus', async t => {
  const page = await browser.newPage({ viewport: { width: todo.width, height: todo.height } });
  t.after(() => page.close());
  await page.addInitScript(mockTodoWindow, '');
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
  await page.addInitScript(mockTodoWindow, '');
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
  await page.addInitScript(mockTodoWindow, '기획 · 개발\n```\n· 코드\n```\n- 일정\n· 안내');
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
  await page.addInitScript(mockTodoWindow, '');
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

test('wrapped items align under the text and Backspace keeps the indentation', async t => {
  const page = await browser.newPage({ viewport: { width: todo.minWidth, height: todo.height } });
  t.after(() => page.close());
  await page.addInitScript(mockTodoWindow, '');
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
    await page.addInitScript(mockTodoWindow);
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
