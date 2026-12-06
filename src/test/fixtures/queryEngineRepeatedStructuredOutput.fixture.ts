import { mock } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  isSessionPersistenceDisabled,
  setSessionPersistenceDisabled,
} from '../../bootstrap/state.js'
import type { AppState } from '../../state/AppState.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../../tools/SyntheticOutputTool/SyntheticOutputTool.js'
import { createAttachmentMessage } from '../../utils/attachments.js'
import {
  createAssistantMessage,
  createUserMessage,
} from '../../utils/messages.js'

const ANSWER = { capital: 'Paris' }
const CALLS_PAST_RETRY_LIMIT = 7

async function* modelThatRepeatsItsAnswer() {
  for (let call = 0; call < CALLS_PAST_RETRY_LIMIT; call++) {
    const id = `toolu_${call}`
    yield createAssistantMessage({
      content: [
        { type: 'tool_use', id, name: SYNTHETIC_OUTPUT_TOOL_NAME, input: ANSWER },
      ],
    })
    yield createAttachmentMessage({ type: 'structured_output', data: ANSWER })
    yield createUserMessage({
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          content: 'Structured output provided successfully',
        },
      ],
    })
  }
}

const savedSessionPersistenceDisabled = isSessionPersistenceDisabled()
const fixtureCwd = mkdtempSync(
  join(tmpdir(), 'openclaude-query-engine-structured-output-'),
)

try {
  mock.module('../../utils/processUserInput/processUserInput.js', () => ({
    processUserInput: mock(async () => ({
      messages: [createUserMessage({ content: 'Name the capital of France.' })],
      shouldQuery: true,
      allowedTools: [],
      model: undefined,
    })),
  }))
  mock.module('../../utils/queryContext.js', () => ({
    fetchSystemPromptParts: mock(async () => ({
      defaultSystemPrompt: [],
      userContext: {},
      systemContext: {},
    })),
  }))
  mock.module('../../utils/messages/systemInit.js', () => ({
    buildSystemInitMessage: mock(() => ({
      type: 'system',
      subtype: 'init',
      session_id: 'test-session',
      tools: [],
      mcp_servers: [],
      model: 'claude-sonnet-4',
      permissionMode: 'default',
      apiKeySource: 'none',
      cwd: fixtureCwd,
    })),
    sdkCompatToolName: (name: string) => name,
  }))
  mock.module('../../commands.js', () => ({
    REMOTE_SAFE_COMMANDS: new Set<string>(),
    builtInCommandNames: new Set<string>(),
    clearCommandsCache: () => {},
    findCommand: () => undefined,
    getCommand: () => undefined,
    getCommandName: (command: { name?: string }) => command.name ?? '',
    getCommands: () => [],
    getMcpSkillCommands: () => [],
    getSkillToolCommands: () => [],
    getSlashCommandToolSkills: mock(async () => []),
    hasCommand: () => false,
    isCommandEnabled: () => true,
  }))
  mock.module('src/entrypoints/agentSdkTypes.js', () => ({
    HOOK_EVENTS: [],
  }))
  setSessionPersistenceDisabled(true)

  const { QueryEngine } = await import('../../QueryEngine.js')
  let appState = {
    fastMode: false,
    toolPermissionContext: {
      mode: 'default',
      additionalWorkingDirectories: new Map(),
      alwaysAllowRules: {},
    },
    fileHistory: {},
    attribution: {},
  } as unknown as AppState
  const engine = new QueryEngine({
    cwd: fixtureCwd,
    tools: [],
    commands: [],
    mcpClients: [],
    agents: [],
    canUseTool: async () => ({ behavior: 'allow' }),
    getAppState: () => appState,
    setAppState: updater => {
      appState = updater(appState)
    },
    readFileCache: {} as never,
    userSpecifiedModel: 'claude-sonnet-4',
    thinkingConfig: { type: 'disabled' },
    jsonSchema: {
      type: 'object',
      properties: { capital: { type: 'string' } },
      required: ['capital'],
    },
    query: modelThatRepeatsItsAnswer as never,
  })

  const results: { subtype?: string; structured_output?: unknown }[] = []
  for await (const event of engine.submitMessage('Name the capital of France.')) {
    if ((event as { type: string }).type === 'result') {
      results.push(event as { subtype?: string; structured_output?: unknown })
    }
  }

  assert.equal(results.length, 1)
  assert.equal(results[0].subtype, 'success')
  assert.deepEqual(results[0].structured_output, ANSWER)
} finally {
  mock.restore()
  setSessionPersistenceDisabled(savedSessionPersistenceDisabled)
  rmSync(fixtureCwd, { recursive: true, force: true })
}
