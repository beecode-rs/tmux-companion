// Supplements: copySelection coordination between the system clipboard, OSC
// 52 writes and the tmux buffer poll, which needs the electron clipboard,
// node-pty spawn and TmuxService boundaries faked (the real ones spawn
// processes and talk to tmux).
import { clipboard } from 'electron'
import { type IPty, spawn } from 'node-pty'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { type SettingsRepo } from '#src/main/business/repo/settings-repo'
import { PtyService } from '#src/main/business/service/pty-service'
import { type ITerminalSelectionBufferRow } from '#src/main/business/service/terminal-selection-util'
import { type ITmuxClientRow } from '#src/main/business/service/tmux-parse-util'
import { type TmuxService } from '#src/main/business/service/tmux-service'
import { LoginPathUtil } from '#src/main/util/login-path-util'
import { PasteboardUtil } from '#src/main/util/pasteboard-util'
import { type IInstance } from '#src/shared/instance-model'
import { type ISessionInfo } from '#src/shared/session-model'

vi.mock('electron', () => {
  return {
    clipboard: {
      readText: vi.fn(),
      writeText: vi.fn(),
    },
  }
})

vi.mock('node-pty', () => {
  return {
    spawn: vi.fn(),
  }
})

const INSTANCE: IInstance = { id: 'i1', label: 'Local', type: 'local' }

const CLIENT_TTY = '/dev/ttys001'

const START_SESSION_NAME = 's-01'

const TMUX_BUFFER_POLL_TOTAL_MS = 450

const clipboardState = { changeCount: 0, text: '' }

class MemorySettingsRepoStub {
  lastSessions: string[] = []

  setLastSession(params: { fullSessionName: string }): void {
    this.lastSessions.push(params.fullSessionName)
  }

  getInstances(): IInstance[] {
    return [INSTANCE]
  }
}

class FakeTmuxService {
  bufferTexts: Record<string, string> = {}

  bufferRows: ITerminalSelectionBufferRow[] = []

  copyPaneSelectionCalls = 0

  listBufferRowsCalls = 0

  onFirstListBufferRows: (() => void) | null = null

  async copyPaneSelection(): Promise<void> {
    this.copyPaneSelectionCalls += 1
  }

  async enableSessionMouse(): Promise<void> {
    return undefined
  }

  async listBufferRows(): Promise<ITerminalSelectionBufferRow[]> {
    this.listBufferRowsCalls += 1

    if (this.listBufferRowsCalls === 1 && this.onFirstListBufferRows !== null) {
      this.onFirstListBufferRows()
    }

    return [...this.bufferRows]
  }

  async listClients(): Promise<ITmuxClientRow[]> {
    return [{ activity: 1, session: START_SESSION_NAME, tty: CLIENT_TTY }]
  }

  async listSessions(): Promise<ISessionInfo[]> {
    return [
      {
        active: false,
        hasBell: false,
        hasForegroundCommand: false,
        isAttachedByApp: true,
        isAttachedElsewhere: false,
        lastOutputAtMs: 0,
        name: START_SESSION_NAME,
        panePids: [],
        windows: 1,
      },
    ]
  }

  async readBufferText(params: { name: string }): Promise<string> {
    return this.bufferTexts[params.name] ?? ''
  }
}

const toFakePty = (): IPty => {
  return {
    kill: () => undefined,
    onData: () => undefined,
    onExit: () => undefined,
    resize: () => undefined,
    write: () => undefined,
  } as unknown as IPty
}

const toHarness = (params: {
  tmuxService?: FakeTmuxService
}): { service: PtyService; tmuxService: FakeTmuxService } => {
  const tmuxService = params.tmuxService ?? new FakeTmuxService()
  const service = new PtyService({
    settingsRepo: new MemorySettingsRepoStub() as unknown as SettingsRepo,
    tmuxService: tmuxService as unknown as TmuxService,
  })

  return { service, tmuxService }
}

const createTmuxPty = async (params: { service: PtyService }): Promise<void> => {
  await params.service.getOrCreate({ instanceId: INSTANCE.id, mode: 'tmux' })
}

const toCopySelectionResult = async (params: { service: PtyService; text?: string }): Promise<string | null> => {
  const copyPromise = params.service.copySelection({ instanceId: INSTANCE.id, mode: 'tmux', text: params.text })
  await vi.advanceTimersByTimeAsync(TMUX_BUFFER_POLL_TOTAL_MS)

  return await copyPromise
}

beforeEach(() => {
  vi.useFakeTimers()
  clipboardState.changeCount = 0
  clipboardState.text = ''
  vi.mocked(clipboard.readText).mockImplementation(() => {
    return clipboardState.text
  })
  vi.mocked(clipboard.writeText).mockImplementation((text: string) => {
    clipboardState.text = text
  })
  vi.mocked(spawn).mockImplementation(() => {
    return toFakePty()
  })
  vi.spyOn(LoginPathUtil.prototype, 'resolve').mockResolvedValue('/usr/bin:/bin')
  vi.spyOn(PasteboardUtil.prototype, 'getChangeCount').mockImplementation(async () => {
    return clipboardState.changeCount
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('getOrCreate starts the first session of an instance under the next default name', async () => {
  const tmuxService = new FakeTmuxService()
  vi.spyOn(tmuxService, 'listSessions').mockResolvedValue([])
  const { service } = toHarness({ tmuxService })

  await createTmuxPty({ service })

  expect(vi.mocked(spawn)).toHaveBeenCalledWith('tmux', ['new-session', '-A', '-s', 's-01'], expect.anything())
})

test('copySelection keeps the system clipboard text when the pane app copied it locally', async () => {
  const { service } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'old clipboard'
  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })
  clipboardState.text = 'clean local copy'

  const copied = await toCopySelectionResult({ service, text: 'padded replay\n' })

  expect(copied).toBe('clean local copy')
  expect(clipboardState.text).toBe('clean local copy')
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalled()
})

test('copySelection keeps the app copy when the same text is copied locally twice', async () => {
  const { service } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'beta gamma'
  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })
  clipboardState.changeCount += 1

  const copied = await toCopySelectionResult({ service, text: 'ta gam' })

  expect(copied).toBe('beta gamma')
  expect(clipboardState.text).toBe('beta gamma')
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalled()
})

test('copySelection compares the clipboard text when the change count is unavailable', async () => {
  vi.mocked(PasteboardUtil.prototype.getChangeCount).mockResolvedValue(null)
  const { service } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'old clipboard'
  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })
  clipboardState.text = 'clean local copy'

  const copied = await toCopySelectionResult({ service, text: 'padded replay' })

  expect(copied).toBe('clean local copy')
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalled()
})

test.each([
  { changeCount: 1, expected: 'paragraph', name: 'new text', text: 'paragraph' },
  { changeCount: 1, expected: 'old clipboard', name: 'the same text again', text: 'old clipboard' },
  { changeCount: 0, expected: null, name: 'nothing', text: 'old clipboard' },
])('readAppCopy after a multi-click where the app copied $name', async ({ changeCount, expected, text }) => {
  const { service, tmuxService } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'old clipboard'
  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })

  const copyPromise = service.readAppCopy({ instanceId: INSTANCE.id, mode: 'tmux' })
  clipboardState.changeCount = changeCount
  clipboardState.text = text
  await vi.advanceTimersByTimeAsync(300)

  expect(await copyPromise).toBe(expected)
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalled()
  expect(tmuxService.copyPaneSelectionCalls).toBe(0)
})

test('copySelection returns the OSC 52 text without polling tmux when OSC 52 already arrived', async () => {
  const { service, tmuxService } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'old clipboard'
  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })
  const written = service.writeClipboard({ instanceId: INSTANCE.id, mode: 'tmux', text: 'clean osc52' })

  const copied = await toCopySelectionResult({ service, text: 'padded replay\n' })

  expect(written).toBe('clean osc52')
  expect(copied).toBe('clean osc52')
  expect(clipboardState.text).toBe('clean osc52')
  expect(tmuxService.copyPaneSelectionCalls).toBe(0)
  expect(tmuxService.listBufferRowsCalls).toBe(0)
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalledWith('padded replay')
})

test('copySelection keeps OSC 52 text that arrives during the tmux buffer poll', async () => {
  const { service, tmuxService } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'old clipboard'
  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })
  tmuxService.onFirstListBufferRows = () => {
    service.writeClipboard({ instanceId: INSTANCE.id, mode: 'tmux', text: 'late osc52' })
  }

  const copied = await toCopySelectionResult({ service, text: 'padded replay\n' })

  expect(copied).toBe('late osc52')
  expect(clipboardState.text).toBe('late osc52')
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalledWith('padded replay')
})

test('copySelection keeps OSC 52 text when the same text is selected twice', async () => {
  const { service } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'old clipboard'

  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })
  service.writeClipboard({ instanceId: INSTANCE.id, mode: 'tmux', text: 'word' })
  const firstCopy = await toCopySelectionResult({ service, text: 'padded word\n' })

  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })
  service.writeClipboard({ instanceId: INSTANCE.id, mode: 'tmux', text: 'word' })
  const secondCopy = await toCopySelectionResult({ service, text: 'padded word\n' })

  expect(firstCopy).toBe('word')
  expect(secondCopy).toBe('word')
  expect(clipboardState.text).toBe('word')
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalledWith('padded word')
})

test('copySelection writes the replayed text when nothing else changed the clipboard', async () => {
  const { service } = toHarness({})
  await createTmuxPty({ service })
  clipboardState.text = 'old clipboard'
  service.beginSelection({ instanceId: INSTANCE.id, mode: 'tmux' })

  const copied = await toCopySelectionResult({ service, text: 'padded replay\n' })

  expect(copied).toBe('padded replay')
  expect(clipboardState.text).toBe('padded replay')
  expect(vi.mocked(clipboard.writeText)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(clipboard.writeText)).toHaveBeenCalledWith('padded replay')
})

test('copySelection writes the tmux buffer text for a normal copy-mode selection', async () => {
  const { service, tmuxService } = toHarness({})
  await createTmuxPty({ service })
  tmuxService.bufferRows = [{ createdEpochSeconds: Math.floor(Date.now() / 1000), name: 'buffer0' }]
  tmuxService.bufferTexts = { buffer0: 'tmux selection\n' }

  const copied = await toCopySelectionResult({ service })

  expect(copied).toBe('tmux selection')
  expect(clipboardState.text).toBe('tmux selection')
  expect(vi.mocked(clipboard.writeText)).toHaveBeenCalledWith('tmux selection')
  expect(tmuxService.listBufferRowsCalls).toBe(1)
})

test('writeClipboard works in tmux and machine modes and ignores empty text', async () => {
  const { service } = toHarness({})
  await createTmuxPty({ service })

  const tmuxCopied = service.writeClipboard({ instanceId: INSTANCE.id, mode: 'tmux', text: 'osc52 copy' })
  const tmuxEmptyCopied = service.writeClipboard({ instanceId: INSTANCE.id, mode: 'tmux', text: '' })

  await service.getOrCreate({ instanceId: INSTANCE.id, mode: 'machine' })
  const machineCopied = service.writeClipboard({ instanceId: INSTANCE.id, mode: 'machine', text: 'machine copy' })
  const machineEmptyCopied = service.writeClipboard({ instanceId: INSTANCE.id, mode: 'machine', text: '' })

  expect(tmuxCopied).toBe('osc52 copy')
  expect(tmuxEmptyCopied).toBeNull()
  expect(machineCopied).toBe('machine copy')
  expect(machineEmptyCopied).toBeNull()
  expect(clipboardState.text).toBe('machine copy')
  expect(vi.mocked(clipboard.writeText)).toHaveBeenCalledTimes(2)
  expect(vi.mocked(clipboard.writeText)).not.toHaveBeenCalledWith('')
})

const toEmittingPty = (): { emit: (data: string) => void } => {
  const emitter = { emit: (_data: string): void => undefined }

  vi.mocked(spawn).mockImplementation(() => {
    return {
      ...toFakePty(),
      onData: (callback: (data: string) => void) => {
        emitter.emit = callback

        return { dispose: () => undefined }
      },
    }
  })

  return emitter
}

const toReceived = (params: { service: PtyService }): string[] => {
  const received: string[] = []

  params.service.onData({
    callback: (data) => {
      received.push(data)
    },
    instanceId: INSTANCE.id,
    mode: 'tmux',
  })

  return received
}

test('output before the first subscriber is replayed to it once, in order', async () => {
  const emitter = toEmittingPty()
  const { service } = toHarness({})
  await createTmuxPty({ service })
  emitter.emit('\u001b[?1049h')
  emitter.emit('first')

  const firstReceived = toReceived({ service })
  const secondReceived = toReceived({ service })
  emitter.emit('live')

  expect(firstReceived).toEqual(['\u001b[?1049h', 'first', 'live'])
  expect(secondReceived).toEqual(['live'])
})

test('buffering stops for good after the first subscriber leaves', async () => {
  const emitter = toEmittingPty()
  const { service } = toHarness({})
  await createTmuxPty({ service })
  const unsubscribe = service.onData({ callback: () => undefined, instanceId: INSTANCE.id, mode: 'tmux' })

  unsubscribe()
  emitter.emit('unseen')

  expect(toReceived({ service })).toEqual([])
})

test('the pending output drops the oldest whole chunks above 256 KB', async () => {
  const emitter = toEmittingPty()
  const { service } = toHarness({})
  await createTmuxPty({ service })
  const chunk = 'x'.repeat(100 * 1024)
  emitter.emit(`1${chunk}`)
  emitter.emit(`2${chunk}`)
  emitter.emit(`3${chunk}`)

  expect(
    toReceived({ service }).map((data) => {
      return data[0]
    }),
  ).toEqual(['2', '3'])
})

const toSaveHarness = async (params: {
  listClients: () => Promise<ITmuxClientRow[]>
}): Promise<{ service: PtyService; settingsRepo: MemorySettingsRepoStub }> => {
  const tmuxService = new FakeTmuxService()
  const settingsRepo = new MemorySettingsRepoStub()
  const service = new PtyService({
    settingsRepo: settingsRepo as unknown as SettingsRepo,
    tmuxService: tmuxService as unknown as TmuxService,
  })
  await createTmuxPty({ service })
  await service.resolveClientTty({ instanceId: INSTANCE.id })
  vi.spyOn(tmuxService, 'listClients').mockImplementation(params.listClients)

  return { service, settingsRepo }
}

test('saveAttachedSession stores the session the client tty is on now', async () => {
  const { service, settingsRepo } = await toSaveHarness({
    listClients: async () => {
      return [
        { activity: 2, session: START_SESSION_NAME, tty: '/dev/ttys999' },
        { activity: 1, session: 'switched', tty: CLIENT_TTY },
      ]
    },
  })

  await service.saveAttachedSession({ instanceId: INSTANCE.id })

  expect(settingsRepo.lastSessions).toEqual(['switched'])
})

test('saveAttachedSession resolves without saving when the lookup fails', async () => {
  const { service, settingsRepo } = await toSaveHarness({
    listClients: async () => {
      throw new Error('ssh down')
    },
  })

  await service.saveAttachedSession({ instanceId: INSTANCE.id })

  expect(settingsRepo.lastSessions).toEqual([])
})

test('saveAttachedSession gives up on a lookup that hangs', async () => {
  const { service, settingsRepo } = await toSaveHarness({
    listClients: () => {
      return new Promise<ITmuxClientRow[]>(() => undefined)
    },
  })

  const saved = service.saveAttachedSession({ instanceId: INSTANCE.id })
  await vi.advanceTimersByTimeAsync(3000)
  await saved

  expect(settingsRepo.lastSessions).toEqual([])
})

test('saveAttachedSession saves nothing when the client was destroyed during the lookup', async () => {
  const lookup: { resolve: (rows: ITmuxClientRow[]) => void } = { resolve: () => undefined }
  const { service, settingsRepo } = await toSaveHarness({
    listClients: () => {
      return new Promise<ITmuxClientRow[]>((resolve) => {
        lookup.resolve = resolve
      })
    },
  })

  const saved = service.saveAttachedSession({ instanceId: INSTANCE.id })
  service.destroy({ instanceId: INSTANCE.id, mode: 'tmux' })
  lookup.resolve([{ activity: 1, session: 'other-instance', tty: CLIENT_TTY }])
  await saved

  expect(settingsRepo.lastSessions).toEqual([])
})
