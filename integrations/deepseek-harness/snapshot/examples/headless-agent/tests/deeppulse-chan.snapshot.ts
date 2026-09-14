/** Built-app snapshot of frozen chart input, isolated preset, and returned explanation. */
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeSessionLog } from '@deepseek-ai/dsh-acp-snapshot'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { expect, it } from 'vitest'

const fixtureDir = fileURLToPath(new URL('./deeppulse-chan-snapshots/', import.meta.url))
const preset = fileURLToPath(new URL('../../../packages/preset/agent-presets/tests/fixtures/chan-presets/deeppulse-chan/', import.meta.url))
const configPath = fileURLToPath(new URL('../deeppulse-chan.cordis.snapshot.yml', import.meta.url))
const driver = fileURLToPath(new URL('./fixtures/headless-driver.ts', import.meta.url))
const expectedPath = join(fixtureDir, 'session.expected.jsonl')
const refreshing = process.env.DSH_SNAPSHOT === 'refresh'

/** Records emitted by the local headless-driver fixture, not external input. */
interface DriverRecord {
  type: string
  sessionId?: string
  output?: string
  event?: { type: string; data: { content?: unknown; header?: { tools?: unknown[] } } }
}

it('returns an auditable explanation through the built headless app without tools or ordinary context', async () => {
  const task = (await readFile(join(fixtureDir, 'input.txt'), 'utf8')).trim()
  const replay = join(fixtureDir, 'replay.override.json')
  const result = await runLoaderSmoke({
    label: 'DeepPulse isolated chart explanation',
    tempDirPrefix: 'dsh-deeppulse-chart-',
    mode: 'lib',
    binScript: driver,
    libBinScript: driver,
    tsconfigPath: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)),
    configPath,
    binArgs: [configPath, task],
    env: { DSH_SNAPSHOT: 'replay', DSH_SNAPSHOT_FILE: join(fixtureDir, 'replay.jsonl'), DSH_SNAPSHOT_OVERRIDE: replay },
    prepare: async (cwd) => {
      const target = join(cwd, '.agent-presets/deeppulse-chan')
      await mkdir(target, { recursive: true })
      await cp(preset, target, { recursive: true })
    },
    inspect: async (cwd) => {
      const root = join(cwd, '.sessions')
      const files = (await readdir(root, { recursive: true })).filter(file => file.endsWith('.jsonl'))
      expect(files).toHaveLength(1)
      const raw = await readFile(join(root, files[0]!), 'utf8')
      const normalized = normalizeSessionLog(raw, { sessionIds: ['deeppulse-frozen-chart'], cwd })
      expect(normalized).toContain('# 深脉缠论研判')
      expect(normalized).toContain('deeppulse-chan-packet')
      expect(normalized).not.toContain('"tool/call"')
      expect(normalized).not.toContain('"purpose":"session-title"')
      if (refreshing) await writeFile(expectedPath, normalized)
      expect(normalized).toBe(await readFile(expectedPath, 'utf8'))
    },
  })
  expect(result.stderr).toBe('')
  const records = result.stdout.trim().split('\n').map(line => JSON.parse(line) as DriverRecord)
  const userMessages = records.filter(row => row.event?.type === 'user/message')
  expect(userMessages).toHaveLength(1)
  expect(userMessages[0]?.event?.data.content).toEqual([{ type: 'text', text: task }])
  const headers = records.filter(row => row.event?.type === 'request/header')
  expect(headers).toHaveLength(1)
  expect(headers[0]?.event?.data.header?.tools ?? []).toEqual([])
  const answer: unknown = JSON.parse(await readFile(join(fixtureDir, 'answer.json'), 'utf8'))
  expect(records.at(-1)).toMatchObject({
    type: 'result',
    sessionId: 'deeppulse-frozen-chart',
    output: JSON.stringify(answer),
  })
  const output = records.at(-1)?.output
  if (output === undefined) throw new Error('The headless driver did not return explanation text')
  expect(Object.keys(JSON.parse(output) as Record<string, unknown>)).toEqual(['summary', 'observations', 'nextChecks', 'limits'])
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
