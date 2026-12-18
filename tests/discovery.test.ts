import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// discovery/ ships in the npm package for AI agents that read it before they
// write integration code. These checks keep its facts tied to package.json and
// the source, so a rename or engine bump cannot leave it stale.
const root = join(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'discovery/tangle-agent.json'), 'utf8'));
const llms = readFileSync(join(root, 'discovery/llms.txt'), 'utf8');

function sourceText(dir: string): string {
  return readdirSync(dir)
    .map((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? sourceText(path) : name.endsWith('.ts') ? readFileSync(path, 'utf8') : '';
    })
    .join('\n');
}
const src = sourceText(join(root, 'src'));
const nodeFloor = String(pkg.engines.node).replace(/^>=\s*/, '');

describe('discovery files', () => {
  it('ship in the npm package', () => {
    expect(pkg.files).toContain('discovery');
  });

  it('name the published package, command and Node floor', () => {
    expect(manifest.npm).toBe(pkg.name);
    expect(manifest.sdk.package).toBe(pkg.name);
    expect(Object.keys(pkg.bin)).toContain(manifest.cli.bin);
    expect(manifest.requires.node).toBe(pkg.engines.node);
    for (const command of manifest.install) expect(command).toContain(pkg.name);
    expect(llms).toContain(`npm install -g ${pkg.name}`);
    expect(llms).toContain(`Node.js ${nodeFloor.split('.').slice(0, 2).join('.')} or newer`);
  });

  it('name only exports and environment variables the source has', () => {
    for (const name of manifest.sdk.exports) expect(src).toMatch(new RegExp(`export \\{[^}]*\\b${name}\\b`));
    const envVars = new Set<string>([
      ...Object.values(manifest.environment as Record<string, string>),
      ...[...llms.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)].map((match) => match[1]),
    ]);
    for (const name of envVars) expect(src, `${name} is not read anywhere in src/`).toContain(name);
  });

  it('follow the llms.txt format', () => {
    const lines = llms.split('\n');
    expect(lines[0]).toMatch(/^# \S/);
    expect(lines.slice(1).find((line) => line.trim())).toMatch(/^> /);
    const sections: string[] = [];
    let inSection = false;
    for (const line of lines) {
      if (line.startsWith('## ')) {
        sections.push(line.slice(3));
        inSection = true;
      } else if (inSection && line.trim()) {
        expect(line).toMatch(/^- \[[^\]]+\]\(https:\/\/[^)\s]+\)(: .+)?$/);
      }
    }
    expect(sections.length).toBeGreaterThan(0);
    expect(sections.at(-1)).toBe('Optional');
    expect(llms).toContain(manifest.repo);
    expect(llms).toContain(manifest.manifest);
    expect(llms).toContain('https://tangle.tools/llms.txt');
  });
});
