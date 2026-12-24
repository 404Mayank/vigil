// keep_awake and awake_state: Claude's own holds, the end-of-hold notice and where it goes, and the tools' rows.
import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { AWAKE_STATE, clockText, endNotice, KEEP_AWAKE, parseKeepAwake, TOOL } from '../hooks/tools'

const M = 60_000
const OPUS = 'claude-opus-5-5'

type World = {
  cache?: 'warm' | 'cold' | { expiresAt: number } // Claude Code's own promptCache; expiresAt counts from the test's start
  beatAt?: number // cachebeat's last beat, as its saved state has it, from the test's start
  unprotected?: boolean
  env?: Record<string, string>
}

type Answer = { resolve: (label: string) => void }

/** The engine beneath the plugin: a clock, helpers counted, the scripts' answers, and what reached Claude. */
async function setup($: Engine, on: On, world: World = {}) {
  const clock = mock.clock(on)
  const t0 = clock.now()
  const seen = {
    live: 0, sent: [] as { text: string; wait?: boolean; context?: readonly string[] }[], logs: [] as string[],
    asked: [] as string[], answers: [] as string[], pending: null as Answer | null, id: 's1',
  }
  on('process.open', () => {
    seen.live++
    return { value: {} } as never
  })
  on('process.read', () => ({ value: { stream: 'stdout', text: 'ready\n' } }) as never)
  on('process.close', () => {
    seen.live--
    return { value: undefined } as never
  })
  on('process.run', (_, e) => {
    const word = e.argv[1]
    const stdout = word === 'protect' ? (world.unprotected ? 'off\n' : 'on\n')
      : word === 'facts' ? `switch=on\nprotect=${world.unprotected ? 'off' : 'on'}\nhelpers=${seen.live + 2}\nbattery=64 Discharging\nac=0\nidle=timeout 420 "systemctl sleep"\ncheck=✓ turned on\n`
      : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('agent.list', () => ({ value: [] }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.log', (_, e) => (seen.logs.push(e.text), { value: undefined }) as never)
  on('session.state', (_, e) => ({ status: e.status }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('classic.Stop', () => ({}))
  on('command.register', (_, e) => ({ value: { command: e.name } }) as never)
  on('tool.register', (_, e) => ({ value: { tool: `mcp__vigil__${e.name}` } }) as never)
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: 'idle' } } }) as never)
  on('session.id', () => ({ value: seen.id }) as never)
  on('session.model', () => ({ value: OPUS }) as never)
  on('session.usage', () => {
    const c = world.cache ?? 'warm'
    const promptCache = c === 'warm' ? { isWarm: true, ttl: '1h', expiresAt: clock.now() + 30 * M }
      : c === 'cold' ? { isWarm: false, ttl: '1h' } : { isWarm: clock.now() < t0 + c.expiresAt, ttl: '1h', expiresAt: t0 + c.expiresAt }
    return { value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [], promptCache } } as never
  })
  on('state.get', { plugin: 'cachebeat', key: 'saved' }, async (_, e, next) =>
    world.beatAt === undefined ? next(e) : ({ value: { value: { lastWarm: t0 + world.beatAt, seenTtl: '1h', warmModel: OPUS }, version: 1 } }) as never)
  mock.env(on, world.env ?? {})
  on('settings.read', () => ({ value: {} }) as never)
  on('prompt.submit', (_, e) => {
    seen.sent.push({ text: e.text, wait: e.wait, context: e.context })
    return { text: e.text }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    const q = e.questions[0]!.question
    seen.asked.push(q)
    const label = seen.answers.length ? seen.answers.shift()! : await new Promise<string>(resolve => (seen.pending = { resolve }))
    return { result: { questions: e.questions, answers: { [q]: label }, annotations: {} } } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  return { clock, seen }
}

const keep = async ($: Engine, args: Record<string, unknown>) => {
  const r = (await $.tool.call({ tool: TOOL.keep, ...args } as never)) as { deny?: string; result?: unknown }
  return { deny: r.deny, answer: r.deny === undefined ? JSON.parse(r.result as string) : undefined }
}
const awake = async ($: Engine) => JSON.parse((await $.tool.call({ tool: TOOL.state } as never)).result as string)
const typed = ($: Engine, text = 'go on') => $.prompt.submit({ text, origin: { kind: 'composer' } } as never)
const notices = (seen: { sent: { text: string }[] }) => seen.sent.filter(s => s.text.startsWith('Vigil:')).map(s => s.text)

const vigil = ($: Engine, args: string) =>
  $.command.run({ command: 'vigil', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as never)

/** A model turn of the main conversation starting, and ending; a session busy without one is a command running. */
const turnStarts = ($: Engine) => $.turn.start({ text: 'go on', turnId: 'turn1' })
const turnEnds = ($: Engine) => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'turn1', reason: 'answer' })

/** A turn that calls keep_awake, then ends idle. */
async function holdFor($: Engine, args: Record<string, unknown>) {
  await $.session.state({ status: 'busy' })
  const r = await keep($, args)
  await $.session.state({ status: 'idle' })
  return r
}

test("the tools' texts fit what the model reads before loading them", () => {
  for (const spec of [KEEP_AWAKE, AWAKE_STATE]) {
    expect(spec.description.length).toBeLessThanOrEqual(4096)
    expect((spec.whenToUse ?? '').length).toBeLessThanOrEqual(400)
    expect((spec.searchHint ?? '').length).toBeLessThanOrEqual(256)
  }
  expect(AWAKE_STATE.isReadOnly).toBe(true)
})

test('reads a keep_awake call whole, or says what it refuses', () => {
  expect(parseKeepAwake({ minutes: 60, reason: ' training\nrun ' })).toEqual({ kind: 'minutes', minutes: 60, reason: 'training run' })
  expect(parseKeepAwake({ until: '5:30pm' })).toEqual({ kind: 'until', at: { hour: 17, minute: 30 }, said: '5:30pm', reason: null })
  expect(parseKeepAwake({ off: true })).toEqual({ kind: 'off' })
  for (const bad of [{}, { minutes: 2 }, { minutes: 241 }, { minutes: 60, until: '5pm' }, { until: 'soon' }, { off: true, minutes: 30 }, { off: 'yes' }]) {
    expect('error' in parseKeepAwake(bad)).toBe(true)
  }
  expect(parseKeepAwake({ minutes: 30, reason: 'x'.repeat(100) })).toMatchObject({ reason: `${'x'.repeat(59)}…` })
})

test('a hold keeps the laptop up after the turn, and its end wakes Claude on a warm cache', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  const { answer } = await holdFor($, { minutes: 60, reason: 'training run' })
  expect(answer).toMatchObject({ held: true, reason: 'training run', minutes: 60, until: new Date(clock.now() + 60 * M).toISOString() })
  expect(seen.live).toBe(1)
  await clock.advance(59 * M)
  expect([seen.live, notices(seen)]).toEqual([1, []])
  await clock.advance(2 * M)
  expect(notices(seen)).toHaveLength(1)
  expect(notices(seen)[0]).toContain('Vigil: your 1h keep_awake hold ("training run") ended at')
  expect(seen.logs).toEqual(['let go after 1h · training run'])
  expect(seen.live).toBe(0) // the turn the notice starts holds it from here
})

test('calling again replaces the timer; off lets go with no notice', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  await holdFor($, { minutes: 60 })
  await clock.advance(50 * M)
  await holdFor($, { minutes: 30 })
  await clock.advance(20 * M)
  expect([seen.live, notices(seen)]).toEqual([1, []]) // the first timer's end came and went
  await $.session.state({ status: 'busy' })
  expect((await keep($, { off: true })).answer).toMatchObject({ released: true })
  await $.session.state({ status: 'idle' })
  await clock.advance(60 * M)
  expect([seen.live, notices(seen)]).toEqual([0, []])
})

test('a cold cache with protection on asks first; unanswered or no, the line waits for the next message', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold' })
  seen.answers.push("Don't")
  await holdFor($, { minutes: 30, reason: 'build' })
  await clock.advance(31 * M)
  expect(seen.asked).toHaveLength(1)
  expect(seen.asked[0]).toContain('Tell Claude now?')
  expect([notices(seen), seen.live]).toEqual([[], 0])
  expect(seen.logs).toEqual(['let go after 30m · build · not sent on a cold cache: Claude hears it with your next message'])
  await typed($)
  expect(seen.sent.at(-1)!.context?.[0]).toContain('Vigil: your 30m keep_awake hold ("build") ended at')
  await typed($)
  expect(seen.sent.at(-1)!.context ?? []).toEqual([])
})

test('a cold cache, answered Tell Claude, wakes it', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold' })
  seen.answers.push('Tell Claude')
  await holdFor($, { minutes: 30 })
  await clock.advance(31 * M)
  expect(notices(seen)).toHaveLength(1)
})

test("cachebeat's beats count as warm, though Claude Code's own figure says cold", async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold', beatAt: 0 })
  await holdFor($, { minutes: 30 })
  await clock.advance(31 * M) // the beat at 0 on a one-hour cache: 29 minutes left
  expect([seen.asked, notices(seen).length]).toEqual([[], 1])
})

test('with protection off a cold cache wakes Claude without asking', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold', unprotected: true })
  await holdFor($, { minutes: 30 })
  await clock.advance(31 * M)
  expect([seen.asked, notices(seen).length]).toEqual([[], 1])
})

test('behind a permission prompt it holds while the cache is warm, then goes into the turn once it moves on', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  await holdFor($, { minutes: 30 })
  await clock.advance(29 * M)
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(2 * M)
  expect([notices(seen), seen.live]).toEqual([[], 1])
  await $.session.state({ status: 'busy' })
  expect(seen.sent.filter(s => s.text.startsWith('Vigil:')).map(s => s.wait)).toEqual([false])
})

test('behind an open prompt it lets go once the cache goes cold, and the line waits for the next message', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: { expiresAt: 45 * M } })
  await holdFor($, { minutes: 30 })
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(31 * M)
  expect(seen.live).toBe(1)
  await clock.advance(15 * M)
  expect([notices(seen), seen.live]).toEqual([[], 0])
  expect(seen.logs.at(-1)).toContain('the prompt cache went cold behind your open prompt')
})

test("behind Claude's question it holds until the question's auto-continue", async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold', env: { CLAUDE_AFK_TIMEOUT_MS: String(10 * M) } })
  await holdFor($, { minutes: 30 })
  await clock.advance(28 * M)
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await clock.advance(5 * M)
  expect(seen.live).toBe(1)
  await clock.advance(6 * M)
  expect([notices(seen), seen.live]).toEqual([[], 0])
})

test('a question left unanswered lets go after 5 minutes; a later Tell Claude still tells it, once', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold' })
  await holdFor($, { minutes: 30 })
  await clock.advance(31 * M)
  expect([seen.asked.length, seen.live]).toEqual([1, 1])
  await clock.advance(5 * M)
  expect([notices(seen), seen.live]).toEqual([[], 0])
  expect(seen.logs.at(-1)).toContain("you didn't answer in time")
  seen.pending?.resolve('Tell Claude')
  await clock.advance(1)
  expect(notices(seen)).toHaveLength(1)
  await typed($)
  expect(seen.sent.at(-1)!.context ?? []).toEqual([])
})

test('a new hold while the question is open: a later answer sends no stale notice', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold' })
  await holdFor($, { minutes: 30 })
  await clock.advance(31 * M)
  expect(seen.asked).toHaveLength(1)
  await holdFor($, { minutes: 60 })
  seen.pending?.resolve('Tell Claude')
  await clock.advance(1)
  expect([notices(seen), seen.live]).toEqual([[], 1])
})

test("a hold that ends under the user's own hold says the laptop stays awake", async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  await vigil($, 'hold')
  await holdFor($, { minutes: 30 })
  await clock.advance(31 * M)
  expect(notices(seen)[0]).toContain("stays awake anyway under the user's own /vigil hold")
  expect(seen.live).toBe(1)
})

test('after /clear the notice wakes no one; it waits for the next message', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  await holdFor($, { minutes: 30 })
  seen.id = 's2'
  await clock.advance(31 * M)
  expect([notices(seen), seen.live]).toEqual([[], 0])
  expect(seen.logs.at(-1)).toContain('the conversation changed')
})

test('refuses subagents, odd input, far clock times, and holds in a row past 12 hours from the user', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  await $.session.state({ status: 'busy' })
  expect((await keep($, { agentId: 'sub', minutes: 30 })).deny).toContain('Only the main conversation')
  expect((await keep($, { minutes: 1 })).deny).toContain('minutes takes 5–240')
  expect((await keep($, { hours: 2 })).deny).toBeDefined()
  await typed($)
  await clock.advance(10 * 60 * M)
  expect((await keep($, { minutes: 120 })).answer).toMatchObject({ held: true })
  expect((await keep($, { minutes: 150 })).deny).toContain('12 hours')
  await typed($)
  expect((await keep($, { minutes: 150 })).answer).toMatchObject({ held: true })
  expect(seen.live).toBe(1)
})

test('/vigil hold is open-ended until /vigil release', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  const run = (args: string) => $.command.run({ command: 'vigil', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as never)
  await run('hold demo')
  await clock.advance(24 * 60 * M)
  expect(seen.live).toBe(1)
  expect((await awake($)).session).toMatchObject({ holding: true, yourHold: { reason: 'demo' } })
  await run('release')
  expect(seen.live).toBe(0)
})

test('/vigil hold while Claude is idle starts no turn: the note goes with the next message, once', async ($: Engine, on: On) => {
  const { seen } = await setup($, on, { cache: 'cold' })
  await vigil($, 'hold demo')
  expect(notices(seen)).toEqual([])
  await typed($)
  expect(seen.sent.at(-1)!.context).toEqual(['Vigil: the user ran /vigil hold ("demo"). This session keeps the laptop awake until they run /vigil release or the session ends, so you don\'t need keep_awake while it lasts.'])
  await typed($)
  expect(seen.sent.at(-1)!.context ?? []).toEqual([])
})

test('hold then release before the next message: Claude hears only where it ended up', async ($: Engine, on: On) => {
  const { seen } = await setup($, on)
  await vigil($, 'hold')
  await vigil($, 'release')
  await typed($)
  const context = seen.sent.at(-1)!.context ?? []
  expect(context).toHaveLength(1)
  expect(context[0]).toContain('/vigil release')
})

test('/vigil hold while Claude works goes into that turn, and not again with the next message', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  await $.session.state({ status: 'busy' })
  await turnStarts($)
  await vigil($, 'hold')
  expect(notices(seen)).toEqual([]) // not from the command's own hook: Claude Code refuses that
  await clock.advance(1)
  expect(seen.sent.filter(s => s.text.startsWith('Vigil: the user ran')).map(s => s.wait)).toEqual([false])
  await turnEnds($)
  await $.session.state({ status: 'idle' })
  await typed($)
  expect(seen.sent.at(-1)!.context ?? []).toEqual([])
})

test('/vigil hold while only the command itself keeps the session busy starts no turn', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on)
  await $.session.state({ status: 'busy' }) // as Claude Code reports while an idle /vigil command runs
  await vigil($, 'hold')
  await clock.advance(M)
  expect(notices(seen)).toEqual([])
  await $.session.state({ status: 'idle' })
  await typed($)
  expect(seen.sent.at(-1)!.context?.[0]).toContain('/vigil hold')
})

test('/vigil status run while idle reports nothing held, though the command makes the session busy', async ($: Engine, on: On) => {
  await setup($, on)
  await $.session.state({ status: 'busy' })
  const { text } = await vigil($, 'status')
  expect(text?.split('\n')[0]).toBe('○ this session holds nothing')
})

test('/vigil hold while Claude works on a cold cache waits for the next message', async ($: Engine, on: On) => {
  const { clock, seen } = await setup($, on, { cache: 'cold' })
  await $.session.state({ status: 'busy' })
  await turnStarts($)
  await vigil($, 'hold')
  await clock.advance(1)
  expect(notices(seen)).toEqual([])
  await typed($)
  expect(seen.sent.at(-1)!.context?.[0]).toContain('/vigil hold')
})

test("/vigil release tells Claude its own hold ended with it", async ($: Engine, on: On) => {
  const { seen } = await setup($, on)
  await holdFor($, { minutes: 60, reason: 'build' })
  await vigil($, 'release')
  await typed($)
  expect(seen.sent.at(-1)!.context?.[0]).toContain('It also ended your keep_awake hold ("build")')
  expect(seen.live).toBe(0)
})

test('awake_state says why, who else holds, and the power', async ($: Engine, on: On) => {
  const { seen } = await setup($, on)
  await holdFor($, { minutes: 90, reason: 'demo server' })
  const s = await awake($)
  expect(s.session).toMatchObject({ holding: true, because: ['Claude asked (keep_awake)'], keepAwake: { reason: 'demo server', minutesLeft: 90 }, noticeOwed: false })
  expect([s.otherSessionsHolding, s.switch, s.cacheProtection]).toEqual([2, 'on', 'on'])
  expect(s.power).toEqual({ batteryPercent: 64, batteryState: 'Discharging', onCharger: false })
  expect(s.idle).toEqual(['timeout 420 "systemctl sleep"'])
  expect(seen.live).toBe(1)
})

const row = (component: 'ToolUse' | 'ToolResult', tool: string, input: unknown) => ({
  plugin: 'vigil', surface: 'terminal', component, requestId: 'u1',
  props: component === 'ToolUse'
    ? { tool_use_id: 'u1', tool, input, isRunning: false, isErrored: false, isInterrupted: false }
    : { tool_use_id: 'u1', tool, output: '{}', isErrored: false },
}) as never

const draw = async ($: Engine, site: never) => {
  const ui = await $.ui.mount(site)
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  await ui.unmount()
  return texts
}

test('each call is one dim row in the transcript, its answer not drawn', async ($: Engine, on: On) => {
  await setup($, on)
  expect(await draw($, row('ToolUse', TOOL.keep, { minutes: 120, reason: 'training run' }))).toEqual(['vigil · awake for 2h · training run'])
  expect(await draw($, row('ToolUse', TOOL.keep, { until: '6:30pm' }))).toEqual(['vigil · awake until 6:30pm'])
  expect(await draw($, row('ToolUse', TOOL.keep, { off: true }))).toEqual(['vigil · released'])
  expect(await draw($, row('ToolUse', TOOL.state, {}))).toEqual(['vigil · read state'])
  expect(await draw($, row('ToolResult', TOOL.keep, { minutes: 30 }))).toEqual([''])
  expect(await draw($, row('ToolResult', TOOL.state, {}))).toEqual([''])
})

test('the notice tells Claude what ended and what to do', () => {
  const at = new Date(2026, 11, 24, 18, 30).getTime()
  expect(endNotice({ minutes: 120, reason: 'training run' }, at)).toEqual({
    text: `Vigil: your 2h keep_awake hold ("training run") ended at ${clockText(at, at)}. The laptop sleeps on its normal idle timer unless you call keep_awake again. Check on the job, then extend the hold or let it end; don't start new work for this notice.`,
    row: 'let go after 2h · training run',
  })
})
