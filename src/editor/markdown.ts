import { EditorSelection, type EditorState, type Extension, type Range, type StateCommand } from '@codemirror/state';
import { insertNewlineContinueMarkupCommand, markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { Autolink, Strikethrough, TaskList } from '@lezer/markdown';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { checklistEnter, parseChecklist } from './document';

export const markdownSupport = markdown({
  extensions: [Autolink, Strikethrough, TaskList],
  addKeymap: false,
  completeHTMLTags: false,
  pasteURLAsLink: false,
});

export function inCode(state: EditorState, position: number): boolean {
  for (let node = syntaxTree(state).resolveInner(position, 1); node; node = node.parent!) {
    if (['FencedCode', 'CodeBlock', 'InlineCode'].includes(node.name)) return true;
  }
  return false;
}

// An empty second item should end the list, not insert a blank line above it.
const continueMarkdown = insertNewlineContinueMarkupCommand({ nonTightLists: false });

export const continueNoteList: StateCommand = target => {
  const { state, dispatch } = target;
  const selection = state.selection.main;
  const line = state.doc.lineAt(selection.from);
  const indent = /^[ \t]*/.exec(line.text)![0];
  const marker = line.from + indent.length;
  if (state.readOnly || selection.to > line.to || inCode(state, marker) || inCode(state, selection.from)) return false;

  const edit = checklistEnter(line.text, line.from, selection.from, selection.to);
  if (edit) {
    dispatch(state.update({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      selection: { anchor: edit.anchor }, scrollIntoView: true, userEvent: 'input',
    }));
    return true;
  }

  // Complete a bare marker or shorthand like "-메모" on Enter.
  const item = line.text.slice(indent.length);
  const shorthand = selection.head === line.to && /^[-·•](?:$|\p{L})/u.test(item);
  const dot = /^[·•][ \t]/.test(item) && selection.head >= marker + 2;
  if (selection.empty && (shorthand || dot)) {
    // Old guides used literal dots. Only canonicalize the item being edited.
    const empty = dot && !item.slice(1).trim();
    const changes = empty
      ? state.changes({ from: line.from, to: line.to, insert: indent ? indent.replace(/(?: {1,2}|\t)$/, '') + '- ' : '' })
      : state.changes([
        { from: marker, to: marker + (dot ? 2 : 1), insert: '- ' },
        { from: selection.head, insert: item.length === 1 ? '' : `\n${indent}- ` },
      ]);
    dispatch(state.update({
      changes, selection: { anchor: changes.mapPos(selection.head, 1) },
      scrollIntoView: true, userEvent: 'input',
    }));
    return true;
  }
  if (continueMarkdown(target)) return true;
  // Immediately below a paragraph Markdown treats a lone dash as a heading underline.
  if (selection.empty && selection.head === line.to && /^-[ \t]+$/.test(item)) {
    dispatch(state.update({
      changes: { from: marker, to: line.to }, selection: { anchor: marker }, userEvent: 'input',
    }));
    return true;
  }
  return false;
};

type InlineStyle = 'bold' | 'italic' | 'strike' | 'code';
const inlineStyles = {
  bold: { node: 'StrongEmphasis', marker: 'EmphasisMark', delimiter: '**' },
  italic: { node: 'Emphasis', marker: 'EmphasisMark', delimiter: '*' },
  strike: { node: 'Strikethrough', marker: 'StrikethroughMark', delimiter: '~~' },
  code: { node: 'InlineCode', marker: 'CodeMark', delimiter: '`' },
} as const;

/** Commands edit the Markdown source, so formatting survives saving and copying. */
export function inlineStyleTransaction(state: EditorState, style: InlineStyle) {
  if (state.readOnly) return null;
  const range = state.selection.main;
  const spec = inlineStyles[style];
  const delimiter = spec.delimiter;
  if (range.from >= delimiter.length && state.sliceDoc(range.from - delimiter.length, range.from) === delimiter && state.sliceDoc(range.to, range.to + delimiter.length) === delimiter) {
    const changes = state.changes([
      { from: range.from - delimiter.length, to: range.from, insert: '' },
      { from: range.to, to: range.to + delimiter.length, insert: '' },
    ]);
    return {
      changes,
      selection: EditorSelection.range(changes.mapPos(range.anchor), changes.mapPos(range.head)),
      userEvent: 'input.format',
    };
  }
  for (let node = syntaxTree(state).resolveInner(range.from, 1); node; node = node.parent!) {
    if (node.name !== spec.node || range.to > node.to) continue;
    const marks = node.getChildren(spec.marker);
    if (marks.length !== 2) continue;
    const changes = state.changes(marks.map(mark => ({ from: mark.from, to: mark.to, insert: '' })));
    return {
      changes,
      selection: EditorSelection.range(changes.mapPos(range.anchor), changes.mapPos(range.head)),
      userEvent: 'input.format',
    };
  }
  const selected = state.sliceDoc(range.from, range.to);
  // A selection may include the visible source markers themselves.
  if (selected.length >= delimiter.length * 2 && selected.startsWith(delimiter) && selected.endsWith(delimiter)) {
    const insert = selected.slice(delimiter.length, -delimiter.length);
    return {
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.range(range.from, range.from + insert.length),
      userEvent: 'input.format',
    };
  }
  return {
    changes: { from: range.from, to: range.to, insert: delimiter + selected + delimiter },
    selection: EditorSelection.range(range.from + delimiter.length, range.to + delimiter.length),
    userEvent: 'input.format',
  };
}

export function toggleInlineStyle(view: EditorView, style: InlineStyle): boolean {
  const transaction = inlineStyleTransaction(view.state, style);
  if (!transaction) return false;
  view.dispatch(transaction);
  view.focus();
  return true;
}

class Bullet extends WidgetType {
  toDOM() {
    const mark = document.createElement('span');
    mark.className = 'md-list-mark md-bullet';
    mark.textContent = '•';
    return mark;
  }
}
export const bullet = Decoration.replace({ widget: new Bullet() });

/** Style and hide source punctuation only in the visible part of the document. */
export function markdownRendering(): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet = Decoration.none;
    atomic: DecorationSet = Decoration.none;
    constructor(view: EditorView) { this.build(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.build(update.view);
    }
    build(view: EditorView) {
      const decorations: Range<Decoration>[] = [];
      const hidden: Range<Decoration>[] = [];
      const seen = new Set<string>();
      const tree = syntaxTree(view.state);
      const active = (from: number, to: number) => view.hasFocus && view.state.selection.ranges.some(range =>
        range.empty ? range.head >= from && range.head <= to : range.from < to && range.to > from,
      );
      const punctuation = (from: number, to: number, reveal: boolean) => {
        if (from >= to) return;
        if (reveal) decorations.push(Decoration.mark({ class: 'md-punctuation' }).range(from, to));
        else {
          const replacement = Decoration.replace({}).range(from, to);
          decorations.push(replacement); hidden.push(replacement);
        }
      };
      for (const visible of view.visibleRanges) {
        tree.iterate({ from: visible.from, to: visible.to, enter: reference => {
          const node = reference.node;
          const key = `${node.name}:${node.from}:${node.to}`;
          if (seen.has(key) && !['FencedCode', 'CodeBlock'].includes(node.name)) return;
          seen.add(key);
          const style = ({ StrongEmphasis: 'md-bold', Emphasis: 'md-italic', Strikethrough: 'md-strike', InlineCode: 'md-code', Link: 'md-link', Autolink: 'md-link', URL: 'md-link' } as Record<string, string>)[node.name];
          if (style) decorations.push(Decoration.mark({ class: style }).range(node.from, node.to));
          const inline = Object.values(inlineStyles).find(style => style.node === node.name);
          if (inline) {
            for (const mark of node.getChildren(inline.marker)) punctuation(mark.from, mark.to, active(node.from, node.to));
          }
          if (node.name === 'Link') {
            for (const child of node.getChildren('LinkMark')) punctuation(child.from, child.to, active(node.from, node.to));
            for (const child of [...node.getChildren('URL'), ...node.getChildren('LinkTitle')]) punctuation(child.from, child.to, active(node.from, node.to));
          }
          if (/^(ATX|Setext)Heading[1-6]$/.test(node.name)) {
            // Don't restyle the preceding paragraph while starting a dash list.
            const underline = node.name === 'SetextHeading2' && node.getChild('HeaderMark');
            if (underline && underline.to - underline.from === 1) {
              if (underline.to < node.to && !active(underline.from, underline.to)) {
                decorations.push(bullet.range(underline.from, underline.to));
              }
              return;
            }
            const line = view.state.doc.lineAt(node.from);
            decorations.push(Decoration.line({ class: `md-heading md-h${node.name.slice(-1)}` }).range(line.from));
            for (const mark of node.getChildren('HeaderMark')) {
              // Do not replace line breaks in a view plugin (Setext headings).
              if (view.state.doc.lineAt(mark.from).number !== line.number) continue;
              let end = mark.to;
              if (mark.from === node.from && view.state.sliceDoc(end, end + 1) === ' ') end++;
              punctuation(mark.from, end, active(node.from, node.to));
            }
          }
          if (node.name === 'QuoteMark') {
            const line = view.state.doc.lineAt(node.from);
            decorations.push(Decoration.line({ class: 'md-quote' }).range(line.from));
            punctuation(node.from, node.to, active(line.from, line.to));
          }
          if (node.name === 'ListMark') {
            const line = view.state.doc.lineAt(node.from);
            if (parseChecklist(line.text)) return;
            const unordered = node.parent?.parent?.name === 'BulletList';
            const mark = unordered && node.to < line.to && !active(node.from, node.to)
              ? bullet : Decoration.mark({ class: 'md-list-mark' });
            decorations.push(mark.range(node.from, node.to));
          }
          if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
            const start = Math.max(node.from, visible.from);
            const end = Math.min(node.to, visible.to);
            for (let position = start; position <= end;) {
              const line = view.state.doc.lineAt(position);
              const key = `code-line:${line.from}`;
              if (!seen.has(key)) {
                seen.add(key);
                decorations.push(Decoration.line({ class: 'md-code-block' }).range(line.from));
              }
              position = line.to + 1;
            }
          }
        } });
      }
      this.decorations = Decoration.set(decorations, true);
      this.atomic = Decoration.set(hidden, true);
    }
  }, {
    decorations: plugin => plugin.decorations,
    provide: plugin => EditorView.atomicRanges.of(view => view.plugin(plugin)?.atomic ?? Decoration.none),
  });
}
