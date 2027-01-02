/**
 * Audit pipeline — orchestrates the full design audit for one page.
 *
 *   load page → classify → compose rubric → measure → evaluate → result
 *
 * The pipeline is the only place that knows about all stages. Each stage is
 * a pure function elsewhere in this module.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type { Page } from 'playwright'
import type { Brain } from '../../brain/index.js'
import { PlaywrightDriver } from '../../drivers/playwright.js'
import { classifyPage, defaultClassification } from './classify.js'
import { composeRubric, composeRubricFromProfile } from './rubric/loader.js'
import { gatherMeasurements } from './measure/index.js'
import { AuditPassFailure, evaluatePage, type AuditPassId, type AuditOverrides } from './evaluate.js'
import { dismissCookieBanners } from '../cookie-consent.js'
import type { PageAuditResult, PageClassification } from './types.js'
import { getTelemetry, shortHash } from '../../telemetry/index.js'
import { loadEthicsRules } from './ethics/loader.js'
import { checkEthics, pageTextBlob } from './ethics/check.js'
import { classifyEnsemble } from './classify-ensemble.js'
import { loadAnchors } from './rubric/anchor-loader.js'
import { buildAuditResult } from './build-result.js'
import type {
  AudienceTag,
  ModalityTag,
  RegulatoryContextTag,
  AudienceVulnerabilityTag,
  EthicsViolation,
  EnsembleClassification,
  Dimension,
  DimensionScore,
} from './score-types.js'
// Type-only — erased at runtime, so v1 (default) never loads the reference
// engine. The engine modules are pulled in lazily inside the stage-6 branch.
import type {
  EvalMode,
  ReferenceContext,
  Exemplar,
  ReferenceGroundedConfig,
} from './reference/index.js'

// A driver can capture JPEGs for its own artifacts. Only the explicit v1
// scoring path below may attach a viewport to an outgoing model request.
export async function observeForAudit(driver: PlaywrightDriver, mode?: EvalMode) {
  const state = await driver.observe()
  if (mode === 'reference-grounded') return state
  const { screenshot, screenshotMediaType, ...context } = state
  return context
}

export interface AuditOnePageOptions {
  brain: Brain
  driver: PlaywrightDriver
  page: Page
  url: string
  /** When set, skip classification and use this profile fragment directly */
  profileOverride?: string
  /** Directory to save the screenshot (skipped when undefined) */
  screenshotDir?: string
  /** Reuse the viewport PNG for v1 page scoring when explicitly requested. */
  v1Vision?: boolean
  /** CSS from the active evolution round, scoped to this document. */
  cssOverride?: string
  /** User-supplied rubric fragments directory */
  userRubricsDir?: string
  /** Focused LLM audit passes to run for the subjective evaluation layer */
  auditPasses?: AuditPassId[]
  /** Telemetry correlation — links every page envelope to its parent run. */
  runId?: string
  parentRunId?: string
  /** Provider/model — captured into telemetry so a rollup can group by model. */
  provider?: string
  model?: string
  /**
   * Evolve-aware overrides. The GEPA harness passes these per-trial to A/B
   * candidate prompts; production runs leave them undefined.
   */
  overrides?: AuditOverrides
  /**
   * Reference-grounded eval wiring (opt-in). When `evalMode` is
   * `'reference-grounded'`, stage 6 routes to the reference engine instead of
   * `evaluatePage`; absent/`'v1'` leaves the existing path byte-identical. The
   * `reference`, `corpus`, and `referenceConfig` are acquired ONCE upstream and
   * threaded in (siblings of `overrides`, never inside `AuditOverrides`).
   */
  evalMode?: EvalMode
  reference?: ReferenceContext
  corpus?: Exemplar[]
  referenceConfig?: ReferenceGroundedConfig
  /**
   * Layer 7 — bypass the ethics gate entirely. Audited + warned. Test-only.
   */
  skipEthics?: boolean
  /** Override directory containing ethics `*.yaml` rule files. */
  ethicsRulesDir?: string
  /** Layer 6 hints used by ethics + composable predicates. */
  audience?: AudienceTag[]
  modality?: ModalityTag[]
  regulatoryContext?: RegulatoryContextTag[]
  audienceVulnerability?: AudienceVulnerabilityTag[]
}

/**
 * Audit one page through the full design-audit pipeline.
 */
export async function auditOnePage(opts: AuditOnePageOptions): Promise<PageAuditResult> {
  const {
    brain,
    driver,
    page,
    url,
    profileOverride,
    screenshotDir,
    userRubricsDir,
    auditPasses,
    runId,
    parentRunId,
    provider,
    model,
    overrides,
    skipEthics,
    ethicsRulesDir,
    audience,
    modality,
    regulatoryContext,
    audienceVulnerability,
  } = opts
  const startedAt = Date.now()

  try {
    // ── 1. Load the page ──
    await page
      .goto(url, { waitUntil: 'networkidle', timeout: 20_000 })
      .catch(() => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 }))
    await page.waitForTimeout(2000)
    await dismissCookieBanners(page)

    // Navigation replaces the document, so apply the round's styles here,
    // before both the model observation and the saved screenshot.
    if (opts.cssOverride) {
      await page.addStyleTag({ content: opts.cssOverride })
      await page.waitForTimeout(500)
    }
    const state = await observeForAudit(driver, opts.evalMode)

    // ── 2. Save screenshot ──
    let screenshotPath: string | undefined
    if (screenshotDir) {
      const slug = new URL(url).pathname.replace(/\//g, '_').replace(/^_/, '') || 'index'
      screenshotPath = path.join(screenshotDir, `${slug}.png`)
    }
    // Repeat audits can run without a saved file. A single capture supplies
    // the report and both scoring calls. Keep classification on its original input.
    const useVision = opts.v1Vision === true && opts.evalMode !== 'reference-grounded'
    const capture = screenshotPath || useVision
      ? await page.screenshot({ path: screenshotPath, type: 'png', fullPage: false })
      : undefined
    const scoringState = useVision && capture
      ? { ...state, screenshot: capture.toString('base64'), screenshotMediaType: 'image/png' as const }
      : state

    // ── 3. Classify (or use profile override) ──
    // Layer 1 always produces an ensemble classification — either from the
    // ensemble classifier (URL + DOM + LLM) or synthesized from an explicit
    // profile override. The audit-result builder needs an ensemble shape;
    // restricting it to non-override runs would silently drop the entire
    // multi-dim scoring + patches contract whenever --profile is passed.
    let classification: PageClassification
    let ensemble: EnsembleClassification
    if (profileOverride) {
      const base = {
        ...defaultClassification(),
        type: profileOverride as PageClassification['type'],
        confidence: 1,
      }
      ensemble = {
        ...base,
        signals: [{
          source: 'llm',
          type: base.type,
          confidence: 1,
          rationale: `operator-supplied profile=${profileOverride}`,
        }],
        signalsAgreed: true,
        ensembleConfidence: 1,
        firstPrinciplesMode: false,
      }
      classification = ensemble
    } else {
      ensemble = await classifyEnsemble({ brain, state, url })
      classification = ensemble
    }

    // ── 4. Compose rubric ──
    const rubric = profileOverride
      ? composeRubricFromProfile(profileOverride)
      : composeRubric(classification, undefined, userRubricsDir)

    // Confidence fallback: if classifier isn't confident, fall back to general
    if (!profileOverride && classification.confidence < 0.5) {
      // Re-compose with universal-only fragments
      const fallbackClass: PageClassification = {
        ...classification,
        type: 'unknown',
      }
      Object.assign(rubric, composeRubric(fallbackClass, undefined, userRubricsDir))
    }

    // ── 5. Measure (deterministic, runs in parallel) ──
    const measurements = await gatherMeasurements(page)

    // ── 6. Evaluate ──
    // Single flag-gated branch: reference-grounded mode routes to the engine,
    // which returns a `PageAuditResult` so stages 7-9 run unchanged. The default
    // path (`evalMode` absent/'v1') is the original `evaluatePage` call, untouched.
    // The engine is imported lazily here so v1 never loads it.
    let result: PageAuditResult
    // Engine-computed per-dimension scores, surfaced from the reference branch and
    // handed to stage 8 as `precomputedScores` so the engine is the SINGLE scoring
    // authority (no second `brain.auditDesign` pass). Undefined in v1 ⇒ stage 8 is
    // byte-identical to the legacy path.
    let precomputedScores: Record<Dimension, DimensionScore> | undefined
    if (opts.evalMode === 'reference-grounded') {
      const { evaluateReferenceGrounded, resolveReferenceConfig } = await import('./reference/index.js')
      const evaluation = await evaluateReferenceGrounded(brain, {
        url,
        classification,
        measurements,
        ...(screenshotPath ? { screenshotPath } : {}),
        ...(opts.reference ? { reference: opts.reference } : {}),
        corpus: opts.corpus ?? [],
        config: opts.referenceConfig ?? resolveReferenceConfig(),
      })
      result = evaluation.result
      precomputedScores = evaluation.dimensionScores
      // Surface the rich artifact so the CLI can render the full redesign brief.
      // Reference branch only — v1 results never carry this field.
      result.referenceArtifact = evaluation.artifact
    } else {
      result = await evaluatePage(brain, {
        url,
        state: scoringState,
        classification,
        rubric,
        measurements,
        screenshotPath,
        auditPasses,
        overrides,
      })
    }

    // ── 7. Ethics gate (Layer 7) — apply rollup floor when rules fire ──
    if (skipEthics) {
      console.warn(`[ethics] --skip-ethics: gate bypassed for ${url} (test-only)`)
      result.ethicsViolations = []
    } else {
      const rules = loadEthicsRules(ethicsRulesDir)
      const ethicsViolations = await checkEthics(
        rules,
        {
          pageText: pageTextBlob(state.snapshot, { url, title: state.title }),
          snapshot: state.snapshot,
          classification,
          audience,
          modality,
          regulatoryContext,
          audienceVulnerability,
        },
        { brain },
      )
      if (ethicsViolations.length > 0) {
        const minCap = Math.min(...ethicsViolations.map((v) => v.rollupCap))
        if (typeof result.score === 'number' && result.score > minCap) {
          result.preEthicsScore = result.score
          result.score = minCap
        }
      }
      result.ethicsViolations = ethicsViolations
    }

    // ── 8. Layer 1 — multi-dim scoring + rollup ──
    try {
      const anchors = loadAnchors()
      const anchor = anchors.get(ensemble.type)
      const auditResult = await buildAuditResult({
        brain,
        state: scoringState,
        pageRef: url,
        ensemble,
        rubric,
        measurements,
        v1Result: result,
        anchor,
        runId,
        overrides,
        // Reference mode only: the engine already scored every dimension, so pass
        // them through and skip stage 8's `brain.auditDesign` + `generatePatches`.
        ...(precomputedScores ? { precomputedScores } : {}),
      })
      result.auditResult = auditResult
      result.ensembleClassification = ensemble
    } catch (buildErr) {
      // Don't let the audit-result builder break the legacy summary. Log + move on.
      console.warn(`[audit] failed to build result for ${url}: ${(buildErr as Error).message}`)
    }

    if (runId) {
      const findings = result.findings ?? []
      const ethicsViolations: EthicsViolation[] = result.ethicsViolations ?? []
      getTelemetry().emit({
        kind: 'design-audit-page',
        runId,
        parentRunId,
        ok: !result.error,
        durationMs: Date.now() - startedAt,
        ...(provider && model ? { model: { provider, name: model, rubricHash: shortHash(rubric.body) } } : {}),
        data: {
          url,
          classification,
          rubricFragments: rubric.fragments.map((f) => f.id),
          rubricDimensions: rubric.dimensions,
          auditPasses: auditPasses ?? ['standard'],
          designSystemScore: result.designSystemScore,
          summary: result.summary,
          strengths: result.strengths,
          findings: findings.map((f) => ({
            category: f.category,
            severity: f.severity,
            description: f.description,
            location: f.location,
            cssSelector: f.cssSelector,
            impact: f.impact,
            effort: f.effort,
            blast: f.blast,
          })),
        },
        metrics: {
          score: result.score,
          findingCount: findings.length,
          criticalCount: findings.filter((f) => f.severity === 'critical').length,
          majorCount: findings.filter((f) => f.severity === 'major').length,
          minorCount: findings.filter((f) => f.severity === 'minor').length,
          contrastAaPassRate: measurements.contrast.summary.aaPassRate,
          a11yViolations: measurements.a11y.violations.length,
          tokensUsed: result.tokensUsed ?? 0,
          ethicsViolations: ethicsViolations.length,
          ethicsCriticalFloor: ethicsViolations.filter((v) => v.severity === 'critical-floor').length,
          ethicsMajorFloor: ethicsViolations.filter((v) => v.severity === 'major-floor').length,
        },
        tags: {
          pageType: classification.type,
          domain: classification.domain,
          maturity: classification.maturity,
          designSystem: classification.designSystem,
        },
      })
    }

    return result
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    if (runId) {
      getTelemetry().emit({
        kind: 'design-audit-page',
        runId,
        parentRunId,
        ok: false,
        durationMs: Date.now() - startedAt,
        ...(provider && model ? { model: { provider, name: model } } : {}),
        data: { url },
        metrics: err instanceof AuditPassFailure && err.tokensUsed !== undefined ? { tokensUsed: err.tokensUsed } : {},
        error,
      })
    }
    return {
      url,
      score: 0,
      summary: 'Audit failed',
      ...(err instanceof AuditPassFailure ? { passResults: err.passResults, tokensUsed: err.tokensUsed } : {}),
      strengths: [],
      findings: [],
      ethicsViolations: [],
      error,
    }
  }
}
