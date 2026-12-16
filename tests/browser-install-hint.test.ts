import { describe, expect, it } from 'vitest'
import { browserInstallCommand, withBrowserInstallHint } from '../src/browser-install-hint.js'

const MISSING_BROWSER =
  "browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/chromium_headless_shell-1248/chrome-linux/headless_shell"

describe('withBrowserInstallHint', () => {
  it('appends the two-build install command when the browser build is missing', () => {
    const message = withBrowserInstallHint(MISSING_BROWSER, '/usr/lib/node_modules/@tangle-network/browser-agent-driver')
    expect(message.startsWith(MISSING_BROWSER)).toBe(true)
    expect(message).toContain(
      '(cd "/usr/lib/node_modules/@tangle-network/browser-agent-driver" && npx playwright install chromium && npx patchright install chromium)',
    )
  })

  it('leaves a missing ffmpeg to the video probe', () => {
    const ffmpeg = "Executable doesn't exist at /root/.cache/ms-playwright/ffmpeg-1011/ffmpeg-linux"
    expect(withBrowserInstallHint(ffmpeg)).toBe(ffmpeg)
  })

  it('leaves other errors unchanged', () => {
    expect(withBrowserInstallHint('net::ERR_NAME_NOT_RESOLVED')).toBe('net::ERR_NAME_NOT_RESOLVED')
  })
})

describe('browserInstallCommand', () => {
  it('runs from this package root so the installers match its pinned versions', () => {
    expect(browserInstallCommand()).toMatch(/^\(cd ".+" && npx playwright install chromium && npx patchright install chromium\)$/)
  })
})
