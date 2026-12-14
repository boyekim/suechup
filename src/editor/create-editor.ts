import { Annotation, Compartment, EditorState, Transaction, type Extension, type Range, type Text } from '@codemirror/state';
import {
  Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, keymap,
  type DecorationSet, type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { checklistEnter, lineDeletion, makeTaskLine, parseChecklist, taskText, textDifference, todayText } from './document';
import { inCode, markdownKeymap, markdownRendering, markdownSupport, toggleInlineStyle } from './markdown';
import type { LineAction, NoteStorage, PaneId, SaveStatus } from '../types';

interface Options {
  pane: PaneId;
  parent: HTMLElement;
  text: string;
  storage: NoteStorage;
  onStatus: (status: SaveStatus) => void;
  onChange: () => void;
  onAction: (action: LineAction) => void;
}

export interface SaveCapture {
  document: { id: PaneId; text: string };
  success(): void;
  failure(): void;
}

export interface NoteEditor {
  view: EditorView;
  capture(): SaveCapture;
  cancelSave(): void;
  flush(): Promise<void>;
  appendTask(line: string): void;
  insertToday(): void;
  toggleChecklist(): void;
  deleteLine(from: number): void;
  undo(): void;
  setReadOnly(value: boolean): void;
  acceptSavedText(text: string): void;
  destroy(): void;
}

const externalChange = Annotation.define<boolean>();

class Checkbox extends WidgetType {
  constructor(readonly checked: boolean, readonly description: string) { super(); }
  eq(other: Checkbox) { return this.checked === other.checked && this.description === other.description; }
  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('span');
    wrapper.className = 'task-checkbox';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.checked;
    input.setAttribute('aria-label', `${this.description || '빈 할 일'} 완료`);
    input.addEventListener('mousedown', event => event.preventDefault());
    input.addEventListener('click', event => {
      event.preventDefault();
      if (view.state.readOnly) return;
      const line = view.state.doc.lineAt(view.posAtDOM(wrapper));
      const task = parseChecklist(line.text);
      if (!task) return;
      const position = line.from + task.checkedOffset;
      view.dispatch({ changes: { from: position, to: position + task.checkedLength, insert: task.checked ? ' ' : 'x' }, userEvent: 'input.check' });
      view.focus();
    });
    wrapper.append(input);
    return wrapper;
  }
  ignoreEvent() { return true; }
}

class LineActions extends WidgetType {
  constructor(readonly pane: PaneId, readonly description: string, readonly onAction: Options['onAction']) { super(); }
  eq(other: LineActions) { return this.pane === other.pane && this.description === other.description && this.onAction === other.onAction; }
  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('span');
    wrapper.className = 'task-actions';
    wrapper.setAttribute('contenteditable', 'false');
    for (const kind of ['transfer', 'delete'] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      const actionName = kind === 'delete' ? '삭제' : this.pane === 'todo' ? 'INBOX로 복사' : 'TODO 맨 아래로 옮기기';
      button.setAttribute('aria-label', `${this.description || '빈 할 일'} ${actionName}`);
      button.title = actionName;
      button.className = kind === 'delete' ? 'trash-action' : 'transfer-action';
      button.textContent = kind === 'delete' ? '🗑️' : this.pane === 'todo' ? '↙' : '↗';
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', event => {
        event.preventDefault();
        if (view.state.readOnly) return;
        const line = view.state.doc.lineAt(view.posAtDOM(wrapper));
        this.onAction({ pane: this.pane, kind, from: line.from });
      });
      wrapper.append(button);
    }
    return wrapper;
  }
  coordsAt(dom: HTMLElement) {
    if (!dom.parentNode) return null;
    // The buttons are absolutely positioned at the right edge of the line.
    // Their rectangle is not a text position, especially on an empty task.
    // Measure the inline content before them, including CodeMirror's caret
    // buffers, so Enter and arrow navigation keep the cursor beside the text.
    const before = dom.ownerDocument.createRange();
    before.setStart(dom.parentNode, 0);
    before.setEndBefore(dom);
    const rectangles = before.getClientRects();
    const last = rectangles[rectangles.length - 1];
    return last ? { left: last.right, right: last.right, top: last.top, bottom: last.bottom } : null;
  }
  ignoreEvent() { return true; }
}

function checklistRendering(pane: PaneId, onAction: Options['onAction']): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = this.build(update.view);
    }
    build(view: EditorView) {
      const decorations: Range<Decoration>[] = [];
      const visited = new Set<number>();
      // Deliberately visit visible ranges, not the entire document.
      for (const range of view.visibleRanges) {
        for (let position = range.from; position <= range.to;) {
          const line = view.state.doc.lineAt(position);
          if (!visited.has(line.from)) {
            visited.add(line.from);
            const code = inCode(view.state, line.from);
            const task = code ? null : parseChecklist(line.text);
            if (task) {
              decorations.push(Decoration.replace({ widget: new Checkbox(task.checked, task.content) }).range(line.from + task.indent.length, line.from + task.prefix.length));
              if (task.checked) decorations.push(Decoration.line({ class: 'checked-line' }).range(line.from));
            }
            if (!code && pane !== 'notes' && (task || (pane === 'inbox' && line.text.trim()))) {
              decorations.push(Decoration.line({ class: 'action-line' }).range(line.from));
              decorations.push(Decoration.widget({ widget: new LineActions(pane, taskText(line.text), onAction), side: 1 }).range(line.to));
            }
          }
          position = line.to + 1;
        }
      }
      return Decoration.set(decorations, true);
    }
  }, {
    decorations: plugin => plugin.decorations,
    provide: plugin => EditorView.atomicRanges.of(view => view.plugin(plugin)?.decorations ?? Decoration.none),
  });
}

function toggleChecklist(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const selection = view.state.selection.main;
  const line = view.state.doc.lineAt(selection.head);
  const task = parseChecklist(line.text);
  if (task) {
    const from = line.from + task.indent.length;
    const to = line.from + task.prefix.length;
    view.dispatch({ changes: { from, to, insert: '' }, selection: { anchor: Math.max(from, selection.head - (to - from)) }, userEvent: 'input.list' });
  } else {
    view.dispatch({ changes: { from: line.from, insert: '- [ ] ' }, selection: { anchor: selection.head + 6 }, userEvent: 'input.list' });
  }
  view.focus();
  return true;
}

export function createNoteEditor(options: Options): NoteEditor {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSaved: Text;
  let destroyed = false;
  const access = new Compartment();
  const cancelSave = () => { clearTimeout(timer); timer = undefined; };
  const capture = (): SaveCapture => {
    cancelSave();
    const document = view.state.doc;
    options.onStatus('saving');
    return {
      document: { id: options.pane, text: document.toString() },
      success: () => { lastSaved = document; if (!destroyed) options.onStatus(view.state.doc === document ? 'saved' : 'saving'); },
      failure: () => { if (!destroyed) options.onStatus('error'); },
    };
  };
  const flush = async () => {
    if (view.state.doc === lastSaved) { cancelSave(); return; }
    const snapshot = capture();
    try { await options.storage.save([snapshot.document]); snapshot.success(); }
    catch (error) { snapshot.failure(); throw error; }
  };

  const view = new EditorView({
    parent: options.parent,
    state: EditorState.create({
      doc: options.text,
      extensions: [
        access.of([EditorState.readOnly.of(false), EditorView.editable.of(true)]),
        history({ minDepth: 80 }),
        drawSelection(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': `${options.pane.toUpperCase()} 편집기`, 'aria-multiline': 'true', spellcheck: 'false', autocapitalize: 'off' }),
        markdownSupport,
        markdownRendering(),
        checklistRendering(options.pane, options.onAction),
        keymap.of([
          { key: 'Mod-b', run: editor => toggleInlineStyle(editor, 'bold') },
          { key: 'Mod-i', run: editor => toggleInlineStyle(editor, 'italic') },
          { key: 'Mod-Shift-x', run: editor => toggleInlineStyle(editor, 'strike') },
          { key: 'Mod-Shift-9', run: toggleChecklist },
          { key: 'Mod-Enter', run: editor => {
            if (editor.state.readOnly) return false;
            const line = editor.state.doc.lineAt(editor.state.selection.main.head), task = parseChecklist(line.text);
            if (!task || inCode(editor.state, line.from)) return false;
            const position = line.from + task.checkedOffset;
            editor.dispatch({ changes: { from: position, to: position + task.checkedLength, insert: task.checked ? ' ' : 'x' }, userEvent: 'input.check' });
            return true;
          } },
          { key: 'Enter', run: editor => {
            if (editor.composing || editor.state.readOnly) return false;
            const selection = editor.state.selection.main, line = editor.state.doc.lineAt(selection.from);
            if (inCode(editor.state, selection.from)) return false;
            if (selection.to > line.to) return false;
            const edit = checklistEnter(line.text, line.from, selection.from, selection.to);
            if (!edit) return false;
            editor.dispatch({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor }, userEvent: 'input' });
            return true;
          } },
          { key: 'Backspace', run: editor => {
            if (editor.state.readOnly) return false;
            const selection = editor.state.selection.main, line = editor.state.doc.lineAt(selection.head), task = parseChecklist(line.text);
            if (!selection.empty || !task || inCode(editor.state, line.from) || selection.head !== line.from + task.prefix.length) return false;
            const from = line.from + task.indent.length;
            editor.dispatch({ changes: { from, to: line.from + task.prefix.length, insert: '' }, selection: { anchor: from }, userEvent: 'delete.backward' });
            return true;
          } },
          ...markdownKeymap, ...historyKeymap, ...defaultKeymap,
        ]),
        EditorView.updateListener.of(update => {
          if (!update.docChanged) return;
          options.onChange();
          if (update.transactions.some(transaction => transaction.annotation(externalChange))) return;
          options.onStatus('saving');
          cancelSave();
          timer = setTimeout(() => { void flush().catch(() => {}); }, 450);
        }),
      ],
    }),
  });
  lastSaved = view.state.doc;
  options.onStatus('saved');

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (view.state.doc === lastSaved) return;
    void flush().catch(() => {});
    event.preventDefault();
    event.returnValue = '';
  };
  const handleVisibility = () => { if (document.visibilityState === 'hidden') void flush().catch(() => {}); };
  window.addEventListener('beforeunload', handleBeforeUnload);
  document.addEventListener('visibilitychange', handleVisibility);

  return {
    view, capture, cancelSave, flush,
    appendTask: text => {
      const length = view.state.doc.length;
      const prefix = length && view.state.doc.sliceString(length - 1) !== '\n' ? '\n' : '';
      const insert = prefix + makeTaskLine(text);
      view.dispatch({ changes: { from: length, insert }, selection: { anchor: length + insert.length }, scrollIntoView: true, userEvent: 'input.transfer' });
    },
    insertToday: () => {
      if (view.state.readOnly) return;
      const length = view.state.doc.length;
      const prefix = length && view.state.doc.sliceString(length - 1) !== '\n' ? '\n\n' : length ? '\n' : '';
      const insert = prefix + todayText();
      view.dispatch({ changes: { from: length, insert }, selection: { anchor: length + insert.length }, scrollIntoView: true, userEvent: 'input.date' });
      view.focus();
    },
    toggleChecklist: () => { toggleChecklist(view); },
    deleteLine: from => {
      const line = view.state.doc.lineAt(from);
      const range = lineDeletion(line.from, line.to, view.state.doc.length);
      view.dispatch({ changes: { ...range, insert: '' }, selection: { anchor: Math.min(range.from, view.state.doc.length - (range.to - range.from)) }, annotations: Transaction.userEvent.of('delete.line') });
    },
    undo: () => { undo(view); view.focus(); },
    setReadOnly: value => { view.dispatch({effects:access.reconfigure([EditorState.readOnly.of(value),EditorView.editable.of(!value)])}); },
    acceptSavedText: text => {
      cancelSave();const difference=textDifference(view.state.doc.toString(),text);
      if (difference) view.dispatch({changes:difference,annotations:[Transaction.addToHistory.of(false),externalChange.of(true)]});
      lastSaved=view.state.doc;options.onStatus('saved');
    },
    destroy: () => {
      cancelSave();
      if (view.state.doc !== lastSaved) void flush().catch(() => {});
      destroyed = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibility);
      view.destroy();
    },
  };
}
