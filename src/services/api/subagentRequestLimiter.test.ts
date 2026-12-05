import { afterEach, expect, test } from 'bun:test'

import {
  _resetSubagentRequestSlotsForTesting,
  acquireSubagentRequestSlot,
  withSubagentRequestSlot,
} from './subagentRequestLimiter.js'

const LIMIT_ENV = 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENT_REQUESTS'
const SUBAGENT_SOURCE = 'agent:custom'
const MAIN_SOURCE = 'repl_main_thread'

const neverAborted = () => new AbortController().signal

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false
  void promise.then(() => {
    settled = true
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  return settled
}

afterEach(() => {
  delete process.env[LIMIT_ENV]
  _resetSubagentRequestSlotsForTesting()
})

test('holds subagent requests beyond the limit until a slot frees', async () => {
  process.env[LIMIT_ENV] = '2'
  const first = await acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted())
  await acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted())
  const third = acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted())

  expect(await isSettled(third)).toBe(false)
  first?.()
  expect(await third).not.toBeNull()
})

test('never holds main-thread requests', async () => {
  process.env[LIMIT_ENV] = '1'
  await acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted())

  expect(await isSettled(acquireSubagentRequestSlot(MAIN_SOURCE, neverAborted()))).toBe(true)
})

test.each([undefined, '0', 'abc'])('does not limit when the env value is %p', async value => {
  if (value !== undefined) process.env[LIMIT_ENV] = value
  const requests = Array.from({ length: 5 }, () =>
    acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted()),
  )

  expect(await isSettled(Promise.all(requests))).toBe(true)
})

test('an aborted waiter gets no slot and leaves the slot free', async () => {
  process.env[LIMIT_ENV] = '1'
  const holder = await acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted())
  const controller = new AbortController()
  const waiter = acquireSubagentRequestSlot(SUBAGENT_SOURCE, controller.signal)

  controller.abort()
  expect(await waiter).toBeNull()
  holder?.()
  expect(await isSettled(acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted()))).toBe(true)
})

test('releasing a slot twice frees it once', async () => {
  process.env[LIMIT_ENV] = '1'
  const holder = await acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted())
  holder?.()
  holder?.()
  await acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted())

  expect(await isSettled(acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted()))).toBe(false)
})

test.each(['completes', 'is abandoned', 'throws'] as const)(
  'returns the slot when the request stream %s',
  async ending => {
    process.env[LIMIT_ENV] = '1'
    async function* stream(): AsyncGenerator<number, void> {
      yield 1
      if (ending === 'throws') throw new Error('stream failed')
      yield 2
    }

    const consume = async () => {
      for await (const _ of withSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted(), stream)) {
        if (ending === 'is abandoned') return
      }
    }
    await consume().catch(() => undefined)

    expect(await isSettled(acquireSubagentRequestSlot(SUBAGENT_SOURCE, neverAborted()))).toBe(true)
  },
)
