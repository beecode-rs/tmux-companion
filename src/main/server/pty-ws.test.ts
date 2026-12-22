// Supplements: what a closing terminal socket does to its PTY, and the close
// reason sent on a failed create, which need a real socket pair and a faked
// PtyService boundary (the real one spawns processes and talks to tmux).
import { createServer, type Server } from 'node:http'
import { type AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'

import { type PtyService } from '#src/main/business/service/pty-service'
import { PtyWsServer } from '#src/main/server/pty-ws'
import { ptyCloseCodeConstant } from '#src/shared/pty-close-code-constant'
import { type TerminalMode } from '#src/shared/terminal-mode-model'

const TOKEN = 'token'

const destroy = vi.fn()

const getOrCreate = vi.fn()

const onData = vi.fn()

const onExit = vi.fn()

const saveAttachedSession = vi.fn()

const unsubscribeData = vi.fn()

const unsubscribeExit = vi.fn()

const context: { httpServer?: Server; ptyWsServer?: PtyWsServer } = {}

const toPtyServiceStub = (): PtyService => {
  return { destroy, getOrCreate, onData, onExit, saveAttachedSession, write: vi.fn() } as unknown as PtyService
}

const toDeferred = (): { promise: Promise<void>; resolve: () => void } => {
  const deferred = { resolve: (): void => undefined }
  const promise = new Promise<void>((resolve) => {
    deferred.resolve = resolve
  })

  return { promise, resolve: deferred.resolve }
}

const toSocket = async (params: { mode: TerminalMode }): Promise<WebSocket> => {
  const { port } = context.httpServer?.address() as AddressInfo
  const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/pty/i1?mode=${params.mode}&token=${TOKEN}`)

  await new Promise((resolve) => {
    ws.once('open', resolve)
  })

  return ws
}

const closeSocket = async (params: { code?: number; ws: WebSocket }): Promise<void> => {
  const closed = new Promise((resolve) => {
    params.ws.once('close', resolve)
  })

  params.ws.close(params.code)
  await closed
}

const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 50)
  })
}

beforeEach(async () => {
  getOrCreate.mockResolvedValue(undefined)
  onData.mockReturnValue(unsubscribeData)
  onExit.mockReturnValue(unsubscribeExit)
  saveAttachedSession.mockResolvedValue(undefined)

  const httpServer = createServer()
  const ptyWsServer = new PtyWsServer({ ptyService: toPtyServiceStub(), token: TOKEN })

  ptyWsServer.attach({ httpServer })
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', resolve)
  })
  context.httpServer = httpServer
  context.ptyWsServer = ptyWsServer
})

afterEach(() => {
  context.ptyWsServer?.stop()
  context.httpServer?.close()
})

test('an eviction close saves the session, then destroys the unsubscribed tmux PTY', async () => {
  const ws = await toSocket({ mode: 'tmux' })

  await closeSocket({ code: ptyCloseCodeConstant.eviction, ws })
  await settle()

  expect(destroy).toHaveBeenCalledExactlyOnceWith({ instanceId: 'i1', mode: 'tmux' })
  expect(saveAttachedSession).toHaveBeenCalledExactlyOnceWith({ instanceId: 'i1' })
  expect(unsubscribeData.mock.invocationCallOrder[0]).toBeLessThan(destroy.mock.invocationCallOrder[0] ?? 0)
  expect(saveAttachedSession.mock.invocationCallOrder[0]).toBeLessThan(destroy.mock.invocationCallOrder[0] ?? 0)
})

test('an eviction close still destroys when saving the session fails', async () => {
  saveAttachedSession.mockRejectedValue(new Error('lookup failed'))
  const ws = await toSocket({ mode: 'tmux' })

  await closeSocket({ code: ptyCloseCodeConstant.eviction, ws })
  await settle()

  expect(destroy).toHaveBeenCalledTimes(1)
})

test('an eviction close never destroys a machine PTY', async () => {
  const ws = await toSocket({ mode: 'machine' })

  await closeSocket({ code: ptyCloseCodeConstant.eviction, ws })
  await settle()

  expect(destroy).not.toHaveBeenCalled()
})

test('a normal close destroys nothing', async () => {
  const ws = await toSocket({ mode: 'tmux' })

  await closeSocket({ ws })
  await settle()

  expect(destroy).not.toHaveBeenCalled()
})

test('a socket closed while the create is pending never subscribes and destroys after it settles', async () => {
  const create = toDeferred()
  getOrCreate.mockReturnValue(create.promise)
  const ws = await toSocket({ mode: 'tmux' })

  await closeSocket({ code: ptyCloseCodeConstant.eviction, ws })
  await settle()

  expect(destroy).not.toHaveBeenCalled()

  create.resolve()
  await settle()

  expect(destroy).toHaveBeenCalledTimes(1)
  expect(onData).not.toHaveBeenCalled()
  expect(onExit).not.toHaveBeenCalled()
})

test('evict then re-attach during a pending create keeps the PTY', async () => {
  const create = toDeferred()
  getOrCreate.mockReturnValue(create.promise)
  const evicted = await toSocket({ mode: 'tmux' })

  await closeSocket({ code: ptyCloseCodeConstant.eviction, ws: evicted })
  await toSocket({ mode: 'tmux' })
  create.resolve()
  await settle()

  expect(destroy).not.toHaveBeenCalled()
  expect(onData).toHaveBeenCalledTimes(1)
})

test('an eviction keeps the PTY while another socket for the same key is open', async () => {
  const evicted = await toSocket({ mode: 'tmux' })
  await toSocket({ mode: 'tmux' })

  await closeSocket({ code: ptyCloseCodeConstant.eviction, ws: evicted })
  await settle()

  expect(destroy).not.toHaveBeenCalled()
})

test('a re-attach while the session is being saved keeps the PTY', async () => {
  const save = toDeferred()
  saveAttachedSession.mockReturnValue(save.promise)
  const evicted = await toSocket({ mode: 'tmux' })

  await closeSocket({ code: ptyCloseCodeConstant.eviction, ws: evicted })
  await toSocket({ mode: 'tmux' })
  save.resolve()
  await settle()

  expect(destroy).not.toHaveBeenCalled()
})

test('a long create error is cut to 123 bytes without splitting a character', async () => {
  getOrCreate.mockRejectedValue(new Error(`${'a'.repeat(122)}\u{e9}tail`))
  const { port } = context.httpServer?.address() as AddressInfo
  const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/pty/i1?mode=tmux&token=${TOKEN}`)

  const closed = await new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once('close', (code, reason) => {
      resolve({ code, reason: reason.toString() })
    })
  })

  expect(closed).toEqual({ code: 4001, reason: 'a'.repeat(122) })
})
