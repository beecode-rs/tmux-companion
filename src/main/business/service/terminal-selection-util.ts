export interface ITerminalSelectionBufferRow {
  createdEpochSeconds: number
  name: string
}

export interface ITerminalSwallowedDragResolution {
  shouldWriteClipboard: boolean
  text: string | null
}

export const terminalSelectionUtil = {
  // Priority when a mouse-reporting pane swallowed a drag: a fresh OSC 52
  // write, then a system-clipboard write the app made itself (even of the same
  // text), and only then the xterm cell-grid replay, which covers just the
  // cells the mouse traveled and carries TUI margin padding.
  resolveSwallowedDragSelection(params: {
    clipboardAfter: string
    clipboardBefore: string | null
    isClipboardRewritten: boolean
    osc52Changed: boolean
    osc52Text: string | null
    replayedText?: string
  }): ITerminalSwallowedDragResolution {
    if (params.osc52Changed && params.osc52Text !== null && params.osc52Text !== '') {
      return { shouldWriteClipboard: false, text: params.osc52Text }
    }

    const isClipboardTextChanged = params.clipboardBefore !== null && params.clipboardAfter !== params.clipboardBefore

    if ((params.isClipboardRewritten || isClipboardTextChanged) && params.clipboardAfter !== '') {
      return { shouldWriteClipboard: false, text: params.clipboardAfter }
    }

    if (params.replayedText !== undefined && params.replayedText !== '') {
      return {
        shouldWriteClipboard: true,
        text: terminalSelectionUtil.toClipboardText({ raw: params.replayedText }),
      }
    }

    return { shouldWriteClipboard: false, text: null }
  },

  toBufferRows(params: { stdout: string }): ITerminalSelectionBufferRow[] {
    return params.stdout
      .split('\n')
      .map((line) => {
        const fields = line.split('\t')
        const createdEpochSeconds = Number(fields[0])
        const name = fields[1] ?? ''

        if (!Number.isInteger(createdEpochSeconds) || createdEpochSeconds <= 0 || name === '') {
          return null
        }

        return { createdEpochSeconds, name }
      })
      .filter((row) => {
        return row !== null
      })
  },

  toClipboardText(params: { raw: string }): string {
    if (params.raw.endsWith('\n')) {
      return params.raw.slice(0, -1)
    }

    return params.raw
  },

  toNewestRecentBufferName(params: {
    minCreatedEpochSeconds: number
    rows: ITerminalSelectionBufferRow[]
  }): string | null {
    const recentRows = params.rows.filter((row) => {
      return row.createdEpochSeconds >= params.minCreatedEpochSeconds
    })

    const newestRow = recentRows.reduce<ITerminalSelectionBufferRow | null>((champion, challenger) => {
      if (champion !== null && champion.createdEpochSeconds >= challenger.createdEpochSeconds) {
        return champion
      }

      return challenger
    }, null)

    return newestRow?.name ?? null
  },
}
