/** Create the same isolated preset session as the browser, without user state. */
export const name = 'deeppulse-chan-snapshot-agent'
export const inject = ['agents', 'agentLoop', 'agentPresets', 'sessionTitle']

/** Create and title the empty session before the shared driver sends input. */
export async function apply(ctx) {
  const handle = await ctx.agents.create({
    sessionId: 'deeppulse-frozen-chart',
    meta: { agentPreset: 'deeppulse-chan' },
    agentOptions: { provider: 'deeppulse-snapshot', model: 'frozen' },
    setup: async agentCtx => void await ctx.agentPresets.mount(agentCtx, 'deeppulse-chan'),
  })
  ctx.sessionTitle.rename(handle.agent.session, '工业富联 · 缠论结构解释')
  ctx.effect(() => () => handle.dispose(), 'deeppulse-chan-snapshot.handle')
}
