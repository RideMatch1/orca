import type {
  RateLimitBucket,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'

function isMoreConstrained(candidate: RateLimitBucket, current: RateLimitBucket): boolean {
  if (candidate.usedPercent !== current.usedPercent) {
    return candidate.usedPercent > current.usedPercent
  }
  const candidateReset =
    candidate.resetsAt != null && candidate.resetsAt > 0 ? candidate.resetsAt : null
  const currentReset = current.resetsAt != null && current.resetsAt > 0 ? current.resetsAt : null
  if (candidateReset === null) {
    return false
  }
  return currentReset === null || candidateReset < currentReset
}

/** Any exhausted model pool limits the tier; summarize the most-consumed bucket rather than averaging. */
export function deriveMostConstrainedWindow(buckets: RateLimitBucket[]): RateLimitWindow | null {
  if (buckets.length === 0) {
    return null
  }
  const mostConstrained = buckets.reduce((worst, bucket) =>
    isMoreConstrained(bucket, worst) ? bucket : worst
  )
  const { usedPercent, windowMinutes, resetsAt, resetDescription } = mostConstrained
  return { usedPercent, windowMinutes, resetsAt, resetDescription }
}
