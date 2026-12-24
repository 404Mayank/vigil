import type { AgentInfo, ChildPiece } from 'claude-code'
import { expect, mock, test, type TestBody } from 'claude-code/testing'

import { isEndless } from '../hooks/endless'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const HELD: ChildPiece = { stream: 'stdout', text: 'ready\n' }

// Stands for the engine: counts live helpers and lists the agents given.
function engine(on: On, piece: ChildPiece = HELD) {
  const seen = { open: 0, live: 0, toasts: [] as string[], agents: [] as Partial<AgentInfo>[] }
  on('process.open', () => {
    seen.open++
    seen.live++
    return { value: {} }
  })
  on('process.read', () => ({ value: piece }))
  on('process.close', () => {
    seen.live--
    return { value: undefined }
  })
  on('agent.list', () => ({ value: seen.agents as AgentInfo[] }))
  on('ui.toast', (_, e) => {
    seen.toasts.push(String(e.text))
    return { value: undefined }
  })
  on('session.state', (_, e) => ({ status: e.status }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('classic.Stop', () => ({}))
  return seen
}

const agentEnds = ($: Engine, agentId: string) =>
  $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId, reason: 'answer' })

test('holds while busy, releases when idle', async ($, on) => {
  const seen = engine(on)
  await $.session.state({ status: 'busy' })
  expect(seen.live).toBe(1)
  await $.session.state({ status: 'idle' })
  expect(seen.live).toBe(0)
})

test('a prompt waiting on the person releases', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(seen.live).toBe(0)
  await $.session.state({ status: 'busy' })
  expect(seen.live).toBe(1)
})

test('while waiting, holds until the last agent ends', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.state({ status: 'busy' })
  seen.agents = [{ id: 'a', status: 'running' }, { id: 'b', status: 'running' }]
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(seen.open).toBe(1)
  expect(seen.live).toBe(1)
  await agentEnds($, 'a')
  expect(seen.live).toBe(1)
  seen.agents = [{ id: 'a', status: 'completed' }, { id: 'b', status: 'running' }]
  await agentEnds($, 'b')
  expect(seen.live).toBe(0)
})

const turnEnds = async ($: Engine, ...commands: string[]) => {
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: commands.map(command => ({ id: command, type: 'shell', status: 'running', description: '', command })),
  })
  await $.session.state({ status: 'idle' })
}

test('holds after the turn while a command runs, until the turn that ends without one', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.state({ status: 'busy' })
  await turnEnds($, 'npm run dev', 'npm test')
  expect(seen.live).toBe(1)
  await $.session.state({ status: 'busy' })
  await turnEnds($, 'npm run dev')
  expect(seen.live).toBe(0)
})

test('stops holding for a command after two hours', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  await $.session.state({ status: 'busy' })
  await turnEnds($, 'make')
  await clock.advance(119 * 60_000)
  expect(seen.live).toBe(1)
  await clock.advance(2 * 60_000)
  expect(seen.live).toBe(0)
})

test('tells endless commands from ones that finish', () => {
  const endless = ['npm run dev', 'cd web && pnpm dev --port 3000', 'npx vite', 'tail -f app.log', 'tail -n 5 -F a', 'journalctl -u x -f',
    'python3 -m http.server 8000', 'docker compose up', 'npx tsc --watch', 'uvicorn app:app --reload']
  const finite = ['npm test', 'npm run build', 'npx vite build', 'npx vitest run', 'pytest tests/dev', 'docker compose up -d', 'tail -n 50 log',
    'gh pr checks --watch', 'gh run watch 1', 'cargo test serve', 'sleep 60 && echo done', 'jest --watch=false', 'make -j8']
  expect(endless.filter(c => !isEndless(c))).toEqual([])
  expect(finite.filter(isEndless)).toEqual([])
})

test('quick flips leave no helper behind', async ($, on) => {
  const seen = engine(on)
  await Promise.all([
    $.session.state({ status: 'busy' }),
    $.session.state({ status: 'idle' }),
    $.session.state({ status: 'busy' }),
    $.session.state({ status: 'idle' }),
  ])
  expect(seen.live).toBe(0)
})

test('says so when the helper cannot hold', async ($, on) => {
  const seen = engine(on, { stream: 'stderr', text: 'no such name\n' })
  await $.session.state({ status: 'busy' })
  expect(seen.toasts).toEqual(['Not keeping the laptop awake: no such name'])
})

test('/vigil passes its argument on, doctor by default', async ($, on) => {
  engine(on)
  const ran: string[] = []
  on('process.run', (_, e) => {
    ran.push(e.argv.at(-1)!)
    return { value: { exitCode: 0, stdout: 'Off in every session\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const typed = { command: 'vigil', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 80 } } as const
  const answer = await $.command.run({ ...typed, args: ' off ' })
  expect(answer.text).toBe('Off in every session')
  await $.command.run({ ...typed, args: '' })
  expect(ran).toEqual(['off', 'doctor'])
})
