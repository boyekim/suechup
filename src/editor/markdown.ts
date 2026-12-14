import { EditorSelection, type EditorState, type Extension, type Range } from '@codemirror/state';
import { markdown, markdownKeymap } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { Autolink, Strikethrough, TaskList } from '@lezer/markdown';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { parseChecklist } from './document';

export const markdownSupport = markdown({
  extensions: [Autolink, Strikethrough, TaskList],
  addKeymap: false,
  completeHTMLTags: false,
  pasteURLAsLink: false,
});
export { markdownKeymap };

export function inCode(state: EditorState, position: number): boolean {
  for (let node = syntaxTree(state).resolveInner(position, 1); node; node = node.parent!) {
    if (['FencedCode', 'CodeBlock', 'InlineCode'].includes(node.name)) return true;
  }
  return false;
}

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
            if (!parseChecklist(line.text)) decorations.push(Decoration.mark({ class: 'md-list-mark' }).range(node.from, node.to));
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
