// ---------------------------------------------------------------------------
// Evolve loop — audit → generate CSS fixes → inject → re-audit → compare
// ---------------------------------------------------------------------------

import * as fs from 'node:fs'
import * as path from 'node:path'
import chalk from 'chalk'
import type { Page } from 'playwright'
import type { Brain } from '../../../brain/index.js'
import type { DesignFinding, DesignEvolveResult } from '../../../types.js'
import type { PlaywrightDriver } from '../../../drivers/playwright.js'
import type { SupportedProvider } from '../../../provider-defaults.js'
import { auditOnePage, observeForAudit } from '../pipeline.js'
import { compareScores, formatChange, formatRating, measuredScore, recordRound } from './progress.js'
import type { resolveAuditPasses } from '../evaluate.js'
import { getTelemetry } from '../../../telemetry/index.js'
import type { PageAuditResult } from '../../../cli-design-audit.js'
import type { ReferenceCommonOpts } from './types.js'

export async function runEvolveLoop(
  brain: Brain,
  driver: PlaywrightDriver,
  page: Page,
  pages: string[],
  profile: string,
  initialResults: PageAuditResult[],
  outputDir: string,
  maxRounds: number,
  auditPasses: ReturnType<typeof resolveAuditPasses>,
  parentRunId?: string,
  provider?: SupportedProvider,
  model?: string,
  referenceCommonOpts?: ReferenceCommonOpts,
): Promise<DesignEvolveResult> {
  const telemetry = parentRunId ? getTelemetry() : undefined
  const scoreHistory = [measuredScore(initialResults)]
  const appliedFixes: DesignEvolveResult['appliedFixes'] = []
  const skippedFixes: DesignEvolveResult['skippedFixes'] = []
  let cumulativeCSS = ''
  let currentResults = initialResults

  console.log('')
  console.log(`  ${chalk.bold('Design Evolve')} — ${maxRounds} rounds max`)
  console.log(`  ${chalk.dim('Initial score:')} ${formatRating(scoreHistory[0])}`)
  console.log('')

  for (let round = 1; round <= maxRounds; round++) {
    if (currentResults.every(r => r.error)) {
      console.log(chalk.yellow('  No page could be measured. There is no evidence for another round.'))
      break
    }
    console.log(`  ${chalk.dim(`Round ${round}/${maxRounds}`)}`)

    // Collect all findings with CSS fixes across all pages
    const fixableFixes = currentResults
      .flatMap(r => r.findings)
      .filter(f => f.cssSelector && f.cssFix)

    if (fixableFixes.length === 0) {
      console.log(`  ${chalk.dim('  No CSS-fixable findings — generating fixes via LLM…')}`)
      // Ask the LLM to generate CSS fixes for the top findings
      const topFindings = currentResults
        .flatMap(r => r.findings)
        .filter(f => f.severity === 'critical' || f.severity === 'major')
        .slice(0, 10)

      if (topFindings.length === 0) {
        console.log(scoreHistory.at(-1) === null
          ? chalk.yellow('  Incomplete audit. No usable CSS findings remain.')
          : chalk.green('  No major/critical findings remaining'))
        break
      }

      const fixPrompt = buildFixGenerationPrompt(topFindings)
      const fixResult = await brain.auditDesign(
        await observeForAudit(driver, referenceCommonOpts?.evalMode),
        'Generate CSS fixes for the design issues listed below',
        [],
        fixPrompt,
      )

      // Parse generated fixes
      try {
        let text = fixResult.raw.trim()
        if (text.startsWith('```')) text = text.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '')
        const start = text.indexOf('{')
        const end = text.lastIndexOf('}')
        if (start >= 0 && end > start) text = text.slice(start, end + 1)
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed.fixes)) {
          for (const fix of parsed.fixes) {
            if (fix.cssSelector && fix.cssFix) {
              fixableFixes.push({
                category: 'ux' as const,
                severity: 'major' as const,
                description: fix.description || '',
                location: fix.location || '',
                suggestion: fix.cssFix,
                cssSelector: fix.cssSelector,
                cssFix: fix.cssFix,
              })
            }
          }
        }
      } catch { /* failed to parse fixes */ }
    }

    if (fixableFixes.length === 0) {
      console.log(`  ${chalk.dim('  Could not generate fixable CSS — stopping')}`)
      break
    }

    // Build CSS override from all fixable findings
    const roundCSS = fixableFixes
      .map(f => `/* ${f.severity}: ${f.description?.slice(0, 80)} */\n${f.cssSelector} { ${f.cssFix} }`)
      .join('\n\n')

    cumulativeCSS += '\n' + roundCSS

    // Track applied fixes
    for (const f of fixableFixes) {
      appliedFixes.push({
        cssSelector: f.cssSelector!,
        cssFix: f.cssFix!,
        finding: f.description,
      })
    }

    console.log(`  ${chalk.dim(`  Applying ${fixableFixes.length} CSS fixes…`)}`)

    // The pipeline owns navigation and injects the styles into the new document.
    const roundResults: PageAuditResult[] = []
    const screenshotDir = path.join(outputDir, `screenshots-round-${round}`)
    fs.mkdirSync(screenshotDir, { recursive: true })
    for (const url of pages) {
      const result = await auditOnePage({
        brain,
        driver,
        page,
        url,
        profileOverride: profile,
        screenshotDir,
        cssOverride: cumulativeCSS,
        auditPasses,
        ...(parentRunId ? { runId: parentRunId, parentRunId } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(referenceCommonOpts ?? {}),
      })
      roundResults.push(result as PageAuditResult)
    }

    const { change, metrics } = recordRound(scoreHistory, roundResults)

    if (telemetry && parentRunId) {
      telemetry.emit({
        kind: 'design-evolve-round',
        runId: parentRunId,
        parentRunId,
        ok: change.delta !== null,
        durationMs: 0, // round-level wall time would require a per-round timer; the parent run captures total duration
        ...(provider && model ? { model: { provider, name: model } } : {}),
        data: {
          mode: 'css',
          round,
          fixesApplied: fixableFixes.length,
        },
        metrics: {
          round,
          ...metrics,
          fixesApplied: fixableFixes.length,
        },
      })
    }

    currentResults = roundResults

    // Check convergence — if no improvement, stop
    if (change.delta !== null && change.delta <= 0.1 && round > 1) {
      console.log(`  ${chalk.dim('  Converged — no further improvement')}`)
      break
    }
  }

  const progress = compareScores(scoreHistory)
  console.log('')
  console.log(`  ${chalk.bold(progress.delta === null ? 'Evolve incomplete' : 'Evolve complete')}`)
  console.log(`  ${chalk.dim('Score:')} ${formatChange(progress)}`)
  console.log(`  ${chalk.dim('Rounds:')} ${scoreHistory.length - 1}`)
  console.log(`  ${chalk.dim('CSS fixes generated:')} ${appliedFixes.length}`)
  console.log('')

  return {
    ...progress,
    rounds: scoreHistory.length - 1,
    appliedFixes,
    skippedFixes,
    scoreHistory,
    cssOverride: cumulativeCSS.trim(),
  }
}

function buildFixGenerationPrompt(findings: DesignFinding[]): string {
  const findingList = findings.map((f, i) =>
    `${i + 1}. [${f.severity}/${f.category}] ${f.description}\n   Location: ${f.location}\n   Suggestion: ${f.suggestion}`
  ).join('\n')

  return `You are a CSS engineer fixing design issues. For each finding, generate a precise CSS fix.

FINDINGS TO FIX:
${findingList}

RULES:
- Use specific, targeted CSS selectors. Prefer class-based or semantic selectors.
- Each fix should be a single CSS rule (selector + property:value pairs).
- Fixes must not break other elements — be surgical.
- For spacing: use consistent values (multiples of 4 or 8px).
- For colors: ensure WCAG AA contrast (4.5:1 for text, 3:1 for large text).
- For typography: use a limited scale (14px, 16px, 20px, 24px, 32px, 48px).

RESPOND WITH ONLY a JSON object:
{
  "fixes": [
    {
      "cssSelector": "main > section:first-child",
      "cssFix": "padding-bottom: 48px; margin-bottom: 0",
      "description": "Standardize hero section bottom spacing",
      "location": "Hero → features transition"
    }
  ]
}`
}
