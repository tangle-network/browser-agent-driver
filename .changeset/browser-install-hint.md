---
'@tangle-network/browser-agent-driver': patch
---

When a command fails because its Chromium build is not installed, `bad` now prints the exact command that installs it. `bad run` launches through patchright and the other commands through Playwright, and each needs its own Chromium build. The printed command runs both installers from the package directory: `(cd "<package dir>" && npx playwright install chromium && npx patchright install chromium)`. The README, `scripts/install.sh` and the release notes now install both builds the same way. Before, they ran `npx playwright install chromium` alone, which left `bad run` failing with `Executable doesn't exist at .../chromium_headless_shell-1248/...`.
