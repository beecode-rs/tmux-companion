// Supplements: ./terminal-osc52-util.contract.yaml
// Covers: the oversized-payload rejection; its 1.4M-character input cannot be
// expressed as a declarative YAML term.
import { expect, test } from 'vitest'

import { terminalOsc52Util } from '#src/renderer/src/ui-component/terminal-view/terminal-osc52-util'

const OVERSIZED_BASE64_LENGTH = 1_400_001

test('toClipboardText rejects a payload above the base64 length limit', () => {
  const oversizedData = `c;${'A'.repeat(OVERSIZED_BASE64_LENGTH)}`

  expect(terminalOsc52Util.toClipboardText({ data: oversizedData })).toBeNull()
})
