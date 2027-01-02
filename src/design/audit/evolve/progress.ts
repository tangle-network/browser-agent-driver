import chalk from 'chalk'
import type { PageAuditResult } from '../../../cli-design-audit.js'
import { auditSummary } from '../report.js'

type Score = number | null

export function measuredScore(results: PageAuditResult[]): Score {
  const { avgScore, complete } = auditSummary(results)
  return complete ? avgScore : null
}

export function formatScore(score: Score): string {
  return score === null ? 'unknown' : score.toFixed(1)
}

export function formatRating(score: Score): string {
  return score === null ? 'unknown' : `${formatScore(score)}/10`
}

export function compareScores(scores: Score[]) {
  const beforeScore = scores[0] ?? null
  const afterScore = scores.at(-1) ?? null
  const delta = beforeScore === null || afterScore === null || scores.includes(null)
    ? null
    : afterScore - beforeScore
  return { beforeScore, afterScore, delta }
}

export function formatChange({ beforeScore, afterScore, delta }: ReturnType<typeof compareScores>): string {
  const change = delta === null ? 'incomplete audit' : `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`
  return `${formatScore(beforeScore)} → ${formatScore(afterScore)} (${change})`
}

/** Compare adjacent rounds only. Missing measurements never indicate convergence. */
export function recordRound(history: Score[], results: PageAuditResult[]) {
  history.push(measuredScore(results))
  const change = compareScores(history.slice(-2))
  console.log(`  ${chalk.dim('  Score:')} ${formatChange(change)}`)
  const { beforeScore, afterScore, delta } = change
  const metrics: Record<string, number> = {}
  if (beforeScore !== null) metrics.beforeScore = beforeScore
  if (afterScore !== null) metrics.afterScore = afterScore
  if (delta !== null) metrics.delta = delta
  return { change, metrics }
}
