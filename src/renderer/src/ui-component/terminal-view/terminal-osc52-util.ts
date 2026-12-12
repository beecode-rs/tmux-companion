// OSC 52 lets a pane-side app write the terminal clipboard itself. xterm's
// parser hands this util everything after '52;': a target selector and a
// base64 payload. Only system-clipboard targets are honored, read queries
// ('?') are ignored, and the base64 is capped so a runaway sequence cannot
// allocate an unbounded buffer.
const MAX_OSC52_BASE64_LENGTH = 1_400_000

export const terminalOsc52Util = {
  _isClipboardTarget(params: { target: string }): boolean {
    if (params.target === '') {
      return true
    }

    return params.target.includes('c')
  },

  _toDecodedText(params: { base64: string }): string | null {
    try {
      const binaryText = atob(params.base64)
      const bytes = Uint8Array.from(binaryText, (char) => {
        return char.charCodeAt(0)
      })

      return new TextDecoder('utf-8').decode(bytes)
    } catch {
      return null
    }
  },

  toClipboardText(params: { data: string }): string | null {
    const semicolonIndex = params.data.indexOf(';')

    if (semicolonIndex < 0) {
      return null
    }

    const target = params.data.slice(0, semicolonIndex)
    const payload = params.data.slice(semicolonIndex + 1)

    if (!terminalOsc52Util._isClipboardTarget({ target })) {
      return null
    }

    const trimmedPayload = payload.trim()

    if (trimmedPayload === '?' || trimmedPayload === '') {
      return null
    }

    const compactPayload = payload.replace(/\s+/g, '')

    if (compactPayload.length > MAX_OSC52_BASE64_LENGTH) {
      return null
    }

    return terminalOsc52Util._toDecodedText({ base64: compactPayload })
  },
}
