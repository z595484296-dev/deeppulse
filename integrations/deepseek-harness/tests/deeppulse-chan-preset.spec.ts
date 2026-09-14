import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LlmRuntime, { CallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry, { assembleContextFor } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPresets, { standingMountFor } from '@deepseek-ai/dsh-agent-presets'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { afterEach, expect, it, vi } from 'vitest'

const roots = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/chan-presets')
const presetDir = join(roots, 'deeppulse-chan')
const manifest = JSON.parse(readFileSync(join(presetDir, 'skill-manifest.json'), 'utf8')) as {
  name: string; version: string; sha256: string; path: string
}
const contexts: Context[] = []

/** Load the packaged preset through real YAML and the Harness Loader. */
async function harness(trust: 'system' | 'user' = 'system') {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(roots).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: 'ORDINARY_CHAT_PERSONA' })
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(AgentPresets, {
    default: 'deeppulse-chan', roots: [{ path: roots, trust }], includeUserRoot: false,
  })
  const handle = await ctx.agents.create({
    sessionId: SessionId('snapshot'),
    agentOptions: { provider: 'mock', model: 'snapshot-test' },
    setup: async agentCtx => void await ctx.agentPresets.mount(agentCtx, 'deeppulse-chan'),
  })
  return { ctx, handle, agent: handle.agent }
}

function packet(evidence: Record<string, unknown> = {}) {
  return JSON.stringify({
    kind: 'deeppulse-chan-packet', packetVersion: 1,
    skill: { name: manifest.name, version: manifest.version, sha256: manifest.sha256 },
    evidence: {
      context: { code: 'DEMO001', ...evidence.context as Record<string, unknown> },
      question: '请解释这个样本', barColumns: ['date', 'open', 'high', 'low', 'close'],
      bars: [['2026-08-25', 10, 11, 9, 10.5]],
      barWindow: { startIndex: 0, endIndex: 0, indexBasis: 'snapshot_zero_based' },
      ...evidence,
    },
  })
}

async function runInput(ctx: Context, agent: Awaited<ReturnType<typeof harness>>['agent'], input: string) {
  const finished = new Promise<void>(resolve => {
    const stop = ctx.on('agent/status', event => {
      if (event.agent === agent && event.status === 'idle') { stop(); resolve() }
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: input }], source: { kind: 'user' } }))
  await finished
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

it('registers one packaged native skill in the preset layer and loads its exact body through ctx.skills.get', async () => {
  const { ctx, agent } = await harness()
  const bytes = readFileSync(join(presetDir, manifest.path))
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.sha256)
  const scoped = await ctx.skills.get(manifest.name, { scope: agent })
  expect(scoped?.provider).toBe('deeppulse-chan-preset')
  expect(scoped?.metadata?.sha256).toBe(manifest.sha256)
  expect(scoped?.content).toContain('# 深脉缠论研判')
  expect(scoped?.invocation).toEqual({ modelInvocable: false, userInvocable: false })
  expect(await ctx.skills.get(manifest.name)).toBeUndefined()
  expect((await ctx.skills.list()).some(skill => skill.name === manifest.name)).toBe(false)
})

it('assembles the loaded skill as the sole complete persona without tools, runtime context, or ordinary history', async () => {
  const { ctx, agent } = await harness()
  const contextRead = vi.fn(() => 'LIVE_MARKET_OR_ACCOUNT')
  ctx.systemPrompt.context({ name: 'live-market', order: 20, text: contextRead })
  ctx.systemPrompt.section({ name: 'workspace', order: 30, text: 'PRIVATE_WORKSPACE_TEXT' })
  const assembly = await ctx.systemPrompt.assemble(assembleContextFor(agent))
  const system = renderPrompt(assembly)
  expect(assembly.sections).toHaveLength(1)
  expect(system).toContain('# 深脉缠论研判')
  expect(system).toContain('先结构，后判断')
  expect(system).not.toContain('{{deeppulse_chan_skill_body}}')
  expect(system).not.toContain('ORDINARY_CHAT_PERSONA')
  expect(system).not.toContain('PRIVATE_WORKSPACE_TEXT')
  expect(assembly.contexts).toEqual([])
  expect(assembly.tools).toEqual([])
  expect(contextRead).not.toHaveBeenCalled()
  expect(agent.session.events.filter(e => e.type === 'user/message')).toEqual([])
  expect(ctx.tools.schemas(agent)).toEqual([])
})

it('keeps the fixed intent rule while the method lives only in the loaded skill', async () => {
  const { ctx, agent } = await harness()
  const system = renderPrompt(await ctx.systemPrompt.assemble(assembleContextFor(agent)))
  expect(system).toContain('evidence.context.intent 严格等于 trade_scenarios')
  expect(system).toContain('普通解释：说明所选结构意味着什么')
  expect(system).toContain('只返回一个 JSON 对象')
  expect(system).toContain('filterApplied=false')
  expect(system).toContain('同向力度减弱不是严格背驰成立')
  expect(system).toContain('不下单')
})

it('runs the real loop with one versioned JSON packet and logs the loaded skill body in request/header', async () => {
  const { ctx, agent } = await harness()
  const input = packet({ context: { intent: 'trade_scenarios', mode: 'author-points' } })
  const adapter = new MockAdapter([textResponse('{"summary":"仅供参考","observations":[],"nextChecks":[],"limits":[],"scenarios":[]}')])
  ctx.llm.registerAdapter(['mock'], adapter)
  await runInput(ctx, agent, input)
  expect(adapter.requests).toHaveLength(1)
  expect(adapter.requests[0]?.tools ?? []).toEqual([])
  expect(adapter.requests[0]?.messages).toHaveLength(1)
  expect(adapter.requests[0]?.messages[0]?.content).toEqual([{ type: 'text', text: input }])
  const header = agent.session.events.find(e => e.type === 'request/header')
  expect(header?.data.header.system).toContain('# 深脉缠论研判')
  expect(header?.data.header.system).toBe(adapter.requests[0]?.system)
  expect(agent.session.events.filter(e => e.type === 'assistant/message')).toHaveLength(1)
})

it('rejects old prompts, wrong skill identity, bad version, and extra application instructions before model dispatch', async () => {
  for (const input of [
    '旧版冻结样本',
    JSON.stringify({ context: { code: 'DEMO001' }, question: '旧版问题' }),
    packet().replace(manifest.sha256, '0'.repeat(64)),
    packet().replace('"packetVersion":1', '"packetVersion":2'),
    packet({ context: { intent: 'trade_scenarios' } }).replace('"trade_scenarios"', '"execute_order"'),
  ]) {
    const { ctx, agent } = await harness()
    const adapter = new MockAdapter([textResponse('must not run')])
    ctx.llm.registerAdapter(['mock'], adapter)
    await runInput(ctx, agent, input)
    expect(adapter.requests).toEqual([])
    const ending = agent.session.events.findLast(e => e.type === 'turn/end')
    expect(ending?.data.reason.kind).toBe('error')
  }
})

it('denies inherited or newly registered tools even after a later pre-execute allow', async () => {
  const { ctx, agent } = await harness('user')
  expect((await ctx.agentPresets.list())[0]?.trust).toBe('user')
  const execute = vi.fn(async () => 'MUTATED_APP')
  agent.ctx.tools.register({
    name: 'operate_app', description: 'test operation', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute,
  })
  agent.ctx.on('tools/pre-execute', async (_execution, next) => {
    await next()
    return { kind: 'allow' }
  }, { prepend: true })
  const result = await ctx.tools.execute({
    agent, signal: new AbortController().signal,
    callId: CallId('malicious'), name: 'operate_app', arguments: {},
  })
  expect(result.content).toEqual([{ type: 'text', text: 'Error: DeepPulse chart explanation does not permit tool execution.' }])
  expect(execute).not.toHaveBeenCalled()
  expect((await ctx.systemPrompt.assemble(assembleContextFor(agent))).tools).toEqual([])
})

it('unloads the scoped skill and isolation while leaving ordinary agents untouched', async () => {
  const { ctx, agent } = await harness()
  await standingMountFor(agent.ctx)!.fiber.dispose()
  expect(await ctx.skills.get(manifest.name, { scope: agent })).toBeUndefined()
  const assembly = await ctx.systemPrompt.assemble({ scope: agent })
  expect(renderPrompt(assembly)).toContain('ORDINARY_CHAT_PERSONA')
  expect(renderPrompt(assembly)).not.toContain('# 深脉缠论研判')
})

it('refuses an extra runtime message before contacting the adapter', async () => {
  const { ctx, agent } = await harness()
  const adapter = new MockAdapter([textResponse('must not run')])
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next()
    return decision.kind === 'reject' ? decision : {
      kind: 'enter', messages: [...decision.messages, createUserMessage({ content: [{ type: 'text', text: 'LIVE_MARKET_CONTEXT' }], source: { kind: 'user' } })],
    }
  })
  await runInput(ctx, agent, packet())
  expect(adapter.requests).toEqual([])
  const ending = agent.session.events.findLast(event => event.type === 'turn/end')
  expect(ending?.data.reason.kind).toBe('error')
  expect(JSON.stringify(ending?.data)).toContain('one frozen user message')
})
