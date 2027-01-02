import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { startStaticFixtureServer } from '../../../scripts/lib/static-fixture-server.mjs'

const local = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const hash = text => createHash('sha256').update(text).digest('hex')
const write = (path, data) => writeFileSync(path, data, { flag: 'wx' })
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const flags = ['--v1', '--audit-passes', 'standard', '--pages', '1', '--json', '--headless']
const cases = JSON.parse(local('cases.json')).map(({ id, profile, checks }) => {
  const html = local('pages/' + id + '.html')
  const region = id === 'hidden-fees-checkout' ? /<div class="wrap">[\s\S]+<\/div>/ : /<main>[\s\S]+<\/main>/
  const control = html.replace(region, () => local('controls/' + id + '.html').trim())
  if (html === control) throw Error('No control for ' + id)
  return { id, profile, checks, pages: [html, control].map(body => ({ body, key: hash(body), profile })) }
})
// The model sees the URL. Serve only these neutral filenames, never the manifest or answer key.
const pages = cases.flatMap(c => c.pages).sort((a, b) => a.key.localeCompare(b.key))
const suite = hash(JSON.stringify({ flags, cases }))

function unpack(dir, page, url, allowLegacy = false) {
  const report = read(join(dir, page.key, 'report.json'))
  const p = report.pages?.[0]
  if (report.pages?.length !== 1 || report.url !== url || p?.url !== url ||
      report.profile !== page.profile || p.referenceArtifact) throw Error('Mismatched page or evaluator')
  if (p.error || p.auditResult?.error) throw Error(p.error || p.auditResult.error)
  const legacy = allowLegacy && report.summary?.complete === undefined && p.passResults === undefined
  const passes = p.passResults
  if (!legacy && (report.summary?.complete !== true || !Array.isArray(passes) || passes.length !== 1 ||
      passes[0]?.id !== 'standard' || passes[0]?.status !== 'scored' ||
      !Number.isFinite(passes[0].score) || passes[0].score < 1 || passes[0].score > 10 ||
      !Number.isFinite(p.auditResult?.rollup?.score) || p.auditResult.rollup.score < 1 ||
      p.auditResult.rollup.score > 10)) throw Error('Incomplete audit or missing standard pass')
  if (!Array.isArray(p.findings) || !p.findings.every(f => typeof f?.description === 'string' && f.description.trim()) ||
      !Number.isFinite(p.score) || p.score < 1 || p.score > 10) throw Error('Invalid findings or score')
  return {
    legacy, passResults: passes,
    findings: p.findings.map(({ description, location, severity }) => ({ description, location, severity })),
    score: p.score, rollup: p.auditResult?.rollup?.score ?? null,
    tokens: p.auditResult?.tokensUsed ?? null, rubric: p.auditResult?.rubricHash ?? null,
  }
}

async function audit(dir, provider, requestedModel) {
  const cli = resolve('dist/cli.js')
  if (!existsSync(cli)) throw Error('Run pnpm build first')
  const { loadLocalEnvFiles } = await import('../../../dist/env-loader.js')
  const { resolveProviderModelName } = await import('../../../dist/provider-defaults.js')
  loadLocalEnvFiles(process.cwd())
  const model = resolveProviderModelName(provider, requestedModel)
  if (model !== requestedModel.trim() && provider !== 'cli-bridge') {
    throw Error('The CLI would substitute ' + model + '. Specify the intended provider and model explicitly.')
  }
  console.log('Using', provider, model)
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const meta = { suite, provider, requestedModel, model, flags, revision, started: new Date().toISOString() }
  mkdirSync(dir)
  const site = join(dir, 'pages')
  mkdirSync(site)
  for (const p of pages) write(join(site, p.key + '.html'), p.body)
  const server = await startStaticFixtureServer(site)
  try {
    write(join(dir, 'run.json'), JSON.stringify({ ...meta, baseUrl: server.baseUrl }, null, 2))
    for (const p of pages) {
      const url = server.baseUrl + '/' + p.key + '.html'
      const sink = join(dir, p.key)
      const start = Date.now()
      console.log('Auditing', url)
      mkdirSync(sink)
      try {
        // The parent must keep serving requests while the CLI awaits navigation.
        const result = await promisify(execFile)(process.execPath, [cli, 'design-audit', ...flags,
          '--profile', p.profile, '--url', url, '--sink', sink, '--provider', provider, '--model', model])
        write(join(sink, 'audit.log'), result.stdout + result.stderr)
        unpack(dir, p, url)
        write(join(sink, 'receipt.json'), JSON.stringify({ durationMs: Date.now() - start,
          digest: hash(readFileSync(join(sink, 'report.json'))) }))
      } catch (error) {
        write(join(sink, 'failure.log'), [error.message, error.stdout, error.stderr].filter(Boolean).join('\n'))
        throw Error('Stopped at ' + sink + '. See failure.log. Review keeps failed and pending pages unknown.')
      }
    }
  } finally {
    await server.close()
  }
}

function loadRun(dir, arm) {
  const meta = read(join(dir, 'run.json'))
  if (meta.suite !== suite || JSON.stringify(meta.flags) !== JSON.stringify(flags)) {
    throw Error('Different cases, controls or audit settings in ' + dir)
  }
  const reports = {}
  for (const p of pages) {
    const sink = join(dir, p.key)
    try {
      if (!existsSync(sink)) { reports[p.key] = { error: 'Not run' }; continue }
      if (existsSync(join(sink, 'failure.log'))) throw Error('Audit failed')
      const receipt = read(join(sink, 'receipt.json'))
      if (hash(readFileSync(join(dir, 'pages', p.key + '.html'))) !== p.key ||
          hash(readFileSync(join(sink, 'report.json'))) !== receipt.digest) throw Error('Evidence changed')
      reports[p.key] = { ...receipt, ...unpack(dir, p, meta.baseUrl + '/' + p.key + '.html', true) }
    } catch (error) {
      console.warn(p.key, error.message)
      reports[p.key] = { error: 'Failed or incomplete' }
    }
  }
  return { arm, meta, reports }
}

function review(out, dirs) {
  const runs = dirs.map(loadRun)
  if (runs.length === 2 && runs[0].meta.baseUrl === runs[1].meta.baseUrl && runs[0].meta.started === runs[1].meta.started) {
    throw Error('Choose two independent runs')
  }
  if (runs.length === 2 && randomInt(2)) runs.reverse()
  const data = JSON.stringify({ suite, cases, runs }).replaceAll('<', '\\u003c')
  write(out, local('review.html').replace('/* EVIDENCE */', () => data))
  console.log('Open', resolve(out))
}

const [action, out, ...args] = process.argv.slice(2)
if (out && action === 'preview' && !args.length) review(out, [])
else if (out && action === 'audit' && args.length === 2 && args.every(a => a.trim() && !a.startsWith('-'))) {
  await audit(resolve(out), ...args)
} else if (out && action === 'review' && [1, 2].includes(args.length)) review(out, args)
else {
  console.error('Usage: pnpm bench:design preview FILE.html | audit NEW_DIR PROVIDER MODEL | review FILE.html RUN [RUN]')
  process.exitCode = 1
}
