import { validateBoundedIntEnvVar } from '../../utils/envValidation.js'

const MAX_SUBAGENT_REQUESTS_ENV = 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENT_REQUESTS'
const MAX_SUBAGENT_REQUESTS_UPPER_LIMIT = 64
const UNLIMITED = 0
const SUBAGENT_QUERY_SOURCE_PREFIX = 'agent:'

export type SlotRelease = () => void

const NO_SLOT: SlotRelease = () => {}

let activeRequests = 0
const waiters: Array<() => void> = []

function getMaxConcurrentSubagentRequests(): number {
  return validateBoundedIntEnvVar(
    MAX_SUBAGENT_REQUESTS_ENV,
    process.env[MAX_SUBAGENT_REQUESTS_ENV],
    UNLIMITED,
    MAX_SUBAGENT_REQUESTS_UPPER_LIMIT,
  ).effective
}

function createRelease(): SlotRelease {
  let released = false
  return () => {
    if (released) return
    released = true
    activeRequests--
    waiters.shift()?.()
  }
}

export async function acquireSubagentRequestSlot(
  querySource: string,
  signal: AbortSignal,
): Promise<SlotRelease | null> {
  const limit = getMaxConcurrentSubagentRequests()
  if (limit === UNLIMITED || !querySource.startsWith(SUBAGENT_QUERY_SOURCE_PREFIX)) {
    return NO_SLOT
  }
  if (signal.aborted) return null
  if (activeRequests < limit) {
    activeRequests++
    return createRelease()
  }
  return new Promise(resolve => {
    const grant = () => {
      signal.removeEventListener('abort', onAbort)
      activeRequests++
      resolve(createRelease())
    }
    const onAbort = () => {
      waiters.splice(waiters.indexOf(grant), 1)
      resolve(null)
    }
    waiters.push(grant)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function* withSubagentRequestSlot<T>(
  querySource: string,
  signal: AbortSignal,
  run: () => AsyncGenerator<T, void>,
): AsyncGenerator<T, void> {
  const release = await acquireSubagentRequestSlot(querySource, signal)
  if (release === null) return
  try {
    yield* run()
  } finally {
    release()
  }
}

export function _resetSubagentRequestSlotsForTesting(): void {
  activeRequests = 0
  waiters.length = 0
}
