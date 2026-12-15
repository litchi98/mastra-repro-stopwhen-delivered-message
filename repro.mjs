import { Agent } from '@mastra/core/agent'
import { createDurableAgent } from '@mastra/core/agent/durable'
import { Mastra } from '@mastra/core/mastra'
import { InMemoryStore } from '@mastra/core/storage'
import { createTool } from '@mastra/core/tools'
import { Memory } from '@mastra/memory'
import { z } from 'zod'

const FOLLOW_UP = 'Also, what is 2 + 2?'
const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Stub model, no network. The first call streams a sentence, then holds until release(),
// then calls open_page. Every later call answers with text.
function stubModel() {
  const prompts = []
  let release
  const released = new Promise((r) => (release = r))
  const model = {
    specificationVersion: 'v2',
    provider: 'stub',
    modelId: 'stub',
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error('not used')
    },
    doStream: async ({ prompt }) => {
      prompts.push(prompt)
      const n = prompts.length
      const stream = new ReadableStream({
        async start(c) {
          c.enqueue({ type: 'stream-start', warnings: [] })
          c.enqueue({ type: 'response-metadata', id: `r${n}`, modelId: 'stub', timestamp: new Date(0) })
          c.enqueue({ type: 'text-start', id: `t${n}` })
          c.enqueue({ type: 'text-delta', id: `t${n}`, delta: n === 1 ? 'Opening the settings page.' : `Reply ${n}.` })
          c.enqueue({ type: 'text-end', id: `t${n}` })
          if (n === 1) {
            await released
            c.enqueue({ type: 'tool-call', toolCallId: 'call-1', toolName: 'open_page', input: '{"page":"settings"}' })
            c.enqueue({ type: 'finish', finishReason: 'tool-calls', usage })
          } else {
            c.enqueue({ type: 'finish', finishReason: 'stop', usage })
          }
          c.close()
        },
      })
      return { stream, rawCall: { rawPrompt: null, rawSettings: {} }, warnings: [] }
    },
  }
  return { model, prompts, release }
}

const openPage = createTool({
  id: 'open_page',
  description: 'Show the user a button that opens a page in the app.',
  inputSchema: z.object({ page: z.string() }),
  execute: async () => ({ status: 'ok' }),
})

const calledOpenPage = (calls) => (calls ?? []).some((c) => (c.toolName ?? c.name ?? c.payload?.toolName) === 'open_page')

// Each case ends the run after the step that called open_page, except "no stop condition".
const cases = {
  'no stop condition': {},
  stopWhen: { stopWhen: ({ steps }) => calledOpenPage(steps.at(-1)?.toolCalls) },
  'onIterationComplete': {
    onIterationComplete: ({ toolCalls }) => (calledOpenPage(toolCalls) ? { continue: false } : undefined),
  },
  'maxSteps: 1': { maxSteps: 1 },
  // Workaround: onIterationComplete also gets `messages`, which include drained input.
  'onIterationComplete, checks messages': {
    onIterationComplete: ({ toolCalls, messages }) =>
      calledOpenPage(toolCalls) && messages.at(-1)?.role === 'assistant' ? { continue: false } : undefined,
  },
}

for (const durable of [false, true]) {
  for (const [name, defaultOptions] of Object.entries(cases)) {
    const { model, prompts, release } = stubModel()
    const storage = new InMemoryStore()
    const memory = new Memory({ storage })
    const base = new Agent({
      id: 'a',
      name: 'a',
      instructions: 'Answer briefly.',
      model,
      tools: { open_page: openPage },
      memory,
      defaultOptions,
    })
    const agent = durable ? createDurableAgent({ agent: base }) : base
    new Mastra({ agents: { a: agent }, storage, logger: false })
    const target = { resourceId: 'user-1', threadId: `thread-${durable}-${name}` }

    const first = await agent.sendMessage('Open the settings page for me.', { ...target }).accepted
    const reader = first.output.fullStream.getReader()
    let firstTextSeen
    const textSeen = new Promise((r) => (firstTextSeen = r))
    const done = (async () => {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        if (value.type === 'text-delta') firstTextSeen()
      }
    })()
    await textSeen
    // The first model call has streamed text and has not finished. A second user message arrives.
    const second = await agent.sendMessage(FOLLOW_UP, { ...target, ifActive: { behavior: 'deliver' } }).accepted
    release()
    await done
    // Time for a follow-up run, if the runtime starts one.
    await sleep(1500)

    const sawFollowUp = prompts.some((p) => JSON.stringify(p).includes(FOLLOW_UP))
    const { messages } = await memory.recall({ ...target })
    const at = messages.findIndex((m) => (m.role === 'user' || m.role === 'signal') && JSON.stringify(m.content).includes(FOLLOW_UP))
    const label = `${(durable ? 'DurableAgent' : 'Agent').padEnd(12)} ${name.padEnd(36)}`
    console.log(
      `${label}: follow-up accepted=${second.action}${second.runId === first.runId ? ' (same run)' : ''}, model calls=${prompts.length}, ` +
        `model saw follow-up=${sawFollowUp ? 'yes' : 'NO'}, follow-up stored in thread=${at >= 0 ? 'yes' : 'no'}`,
    )
  }
}
process.exit(0)
