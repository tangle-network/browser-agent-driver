import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// A checkout (including a worktree) has its own .git entry. Do not configure a
// parent consumer repository when running from an archive or installed package.
if (existsSync(new URL('../.git', import.meta.url))) {
  try {
    execFileSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
      cwd: root,
      stdio: 'inherit',
    });
  } catch (error) {
    // A gate checkout mounts .git read-only; hooks are a developer convenience,
    // so a failed setup must not fail the install.
    console.warn(`[prepare] git hooks not configured: ${error.message}`);
  }
}
