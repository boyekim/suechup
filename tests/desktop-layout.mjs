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
function mockTodoWindow() {
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'todo' } },
    transformCallback: () => 1,
    invoke: async (command, args) => {
      if (command === 'load_note') return { id: 'todo', text: '- [ ] 산책하기\n- [ ] 책 읽기', revision: 1 };
      if (command === 'save_note') return { id: 'todo', text: args.text, revision: args.expectedRevision + 1 };
      if (command === 'window_pinned') return false;
      if (command === 'toggle_window_pin') throw new Error('창을 고정하지 못했어요. '.repeat(30));
    },
  };
}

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
