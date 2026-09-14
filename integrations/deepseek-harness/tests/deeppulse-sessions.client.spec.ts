import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import { SessionRuntime } from '../src/client/sessions/service.ts'
import { FakeApiClient, ok } from './fake-api.client.ts'
import { fakeRemote } from './fake-api.client.ts'

const sid = (value: string) => value as SessionId

describe('background isolated sessions', () => {
  it('forwards the preset and caller id without changing the current session', async () => {
    const ctx = new Context()
    const api = new FakeApiClient()
    const svc = new SessionRuntime(ctx, api, fakeRemote())
    api.onList = () => Promise.resolve(ok({
      items: [{ sessionId: sid('ordinary'), updatedAt: 1, running: false, blank: false }], hasMore: false,
    }))
    await svc.refresh()
    svc.open(sid('ordinary'))
    api.onCreate = () => Promise.resolve(ok({ sessionId: sid('isolated'), agentPreset: 'deeppulse-chan' }))
    const created = await svc.create({ sessionId: sid('isolated'), agentPreset: 'deeppulse-chan' })
    expect(created).toBe('isolated')
    expect(api.callsOf('session.create')).toEqual([{ sessionId: 'isolated', agentPreset: 'deeppulse-chan' }])
    expect(svc.list.getSnapshot().current).toBe('ordinary')
    await svc.prepare(created)
    expect(svc.binding(created)?.session.getSnapshot().openState).toBe('open')
    expect(svc.list.getSnapshot().current).toBe('ordinary')
    await svc.prepare(created)
    expect(api.callsOf('session.history').filter(value => (value as { sessionId: string }).sessionId === created)).toHaveLength(1)
  })

  it('rejects missing ids and history failure rather than reporting ready', async () => {
    const ctx = new Context()
    const api = new FakeApiClient()
    const svc = new SessionRuntime(ctx, api, fakeRemote())
    await expect(svc.prepare(sid('missing'))).rejects.toThrow('not locally addressable')
    api.onCreate = () => Promise.resolve(ok({ sessionId: sid('failed') }))
    const created = await svc.create()
    api.onHistory = () => Promise.reject(new Error('history disconnected'))
    await expect(svc.prepare(created)).rejects.toThrow('history disconnected')
    expect(svc.list.getSnapshot().current).toBeUndefined()
  })
})
