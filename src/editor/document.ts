export interface ChecklistLine {
  indent: string;
  prefix: string;
  checked: boolean;
  checkedOffset: number;
  checkedLength: number;
  content: string;
}

export function parseChecklist(text: string): ChecklistLine | null {
  const match = /^([ \t]*)(?:[-*+·•][ \t]+)?\[([ xX]?)\](?:[ \t])?/.exec(text);
  if (!match) return null;
  // Preserve Markdown links such as [x](url) and [x][reference].
  if (match[0][match[1].length] === '[' && match[0].endsWith(']') && ['(', '['].includes(text[match[0].length])) return null;
  return {
    indent: match[1],
    prefix: match[0],
    checked: match[2].toLowerCase() === 'x',
    checkedOffset: match[0].lastIndexOf('[') + 1,
    checkedLength: match[2].length,
    content: text.slice(match[0].length),
  };
}

export function taskText(text: string): string {
  return parseChecklist(text)?.content ?? text;
}

export function makeTaskLine(text: string): string {
  return '- [ ] ' + taskText(text);
}

export function appendLine(existing: string, line: string): string {
  return existing + (existing && !existing.endsWith('\n') ? '\n' : '') + line;
}

export function todayText(date = new Date(), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone,
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone }).format(date);
  return `${value.year}.${value.month}.${value.day}.${weekday}`;
}

export interface TextEdit { from: number; to: number; insert: string; anchor: number }

/** UTF-16 offsets match CodeMirror's document positions. */
export function checklistEnter(
  line: string, lineStart: number, selectionFrom: number, selectionTo: number,
): TextEdit | null {
  const task = parseChecklist(line);
  if (!task) return null;
  if (!task.content.trim()) {
    return {
      from: lineStart, to: lineStart + line.length,
      insert: task.indent, anchor: lineStart + task.indent.length,
    };
  }
  const from = Math.max(selectionFrom, lineStart + task.prefix.length);
  const insert = `\n${task.indent}- [ ] `;
  return { from, to: Math.max(from, selectionTo), insert, anchor: from + insert.length };
}

export function lineDeletion(from: number, to: number, documentLength: number): { from: number; to: number } {
  if (to < documentLength) return { from, to: to + 1 };
  return { from: from > 0 ? from - 1 : 0, to };
}

/** Preserve cursor/history mappings when another window appends a task. */
export function textDifference(previous: string, next: string): { from: number; to: number; insert: string } | null {
  if (previous === next) return null;
  let from=0;
  while(from<previous.length && from<next.length && previous[from]===next[from]) from++;
  const low=(code:number)=>code>=0xdc00&&code<=0xdfff;
  if(from>0 && low(previous.charCodeAt(from))) from--;
  let suffix=0;
  while(suffix<previous.length-from && suffix<next.length-from && previous[previous.length-1-suffix]===next[next.length-1-suffix]) suffix++;
  if(suffix>0 && low(previous.charCodeAt(previous.length-suffix))) suffix--;
  return {from,to:previous.length-suffix,insert:next.slice(from,next.length-suffix)};
}
