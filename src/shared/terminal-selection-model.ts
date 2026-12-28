export interface ICopySelectionFrame {
  /** Selection text captured by the renderer, used when the pane swallowed the drag. */
  text?: string
  type: 'copy-selection'
}

export interface IReadAppCopyFrame {
  /** Asks for the text the pane app copied by itself after a multi-click. */
  type: 'read-app-copy'
}

export interface ISelectionStartFrame {
  /** Marks a mouse press; main snapshots the clipboard before the drag finishes. */
  type: 'selection-start'
}

export interface ISelectionTextFrame {
  text: string
  type: 'selection-text'
}

export interface IWriteClipboardFrame {
  /** Text decoded from an OSC 52 sequence in the renderer, written by main. */
  text: string
  type: 'write-clipboard'
}
