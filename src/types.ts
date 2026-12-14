export const paneIds = ['inbox', 'notes', 'todo'] as const;
export type PaneId = (typeof paneIds)[number];
export type SaveStatus = 'loading' | 'saved' | 'saving' | 'error';

export interface NoteDocument {
  id: PaneId;
  text: string;
  updatedAt: string;
}

/** The desktop adapter can implement this interface with SQLite. */
export interface NoteStorage {
  load(id: PaneId, initialText: string): Promise<NoteDocument>;
  save(documents: ReadonlyArray<{ id: PaneId; text: string }>): Promise<void>;
}

export interface LineAction {
  pane: PaneId;
  kind: 'transfer' | 'delete';
  from: number;
}
