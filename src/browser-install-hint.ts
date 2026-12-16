import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `bad run` launches through patchright (pinned in package.json) and the other
 * commands through Playwright. Each needs its own Chromium build, so a plain
 * `npx playwright install chromium` leaves `bad run` without its browser.
 * Running both installers from the package directory installs the two builds
 * that match the versions this package resolved.
 */
export function browserInstallCommand(packageRoot = resolvePackageRoot()): string {
  return `(cd ${JSON.stringify(packageRoot)} && npx playwright install chromium && npx patchright install chromium)`;
}

/** Package root: this module compiles to `dist/browser-install-hint.js`. */
function resolvePackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

/**
 * When a launch failed because a Playwright-managed browser build is missing,
 * return the message with the exact install command appended. The ffmpeg
 * binary reports the same "Executable doesn't exist" text but is handled by the
 * video probe, so it gets no browser hint. Returns the message unchanged
 * otherwise.
 */
export function withBrowserInstallHint(message: string, packageRoot?: string): string {
  if (!/Executable doesn't exist/i.test(message) || /ffmpeg/i.test(message)) {
    return message;
  }
  return `${message}\n\nThe Chromium build this CLI needs is not installed. Install both builds it uses with:\n  ${browserInstallCommand(packageRoot)}`;
}
