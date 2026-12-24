// Whether this session holds the laptop awake, and the helper process that does it. register.ts and hold.ts feed it.
import type { Child, EngineInterface, SessionState } from 'claude-code'
import type { Kept } from '../types'

export const COMMAND_LIMIT_MS = 2 * 60 * 60 * 1000

export const rt = {
  status: 'idle' as SessionState['status'],
  waitingFor: undefined as SessionState['waitingFor'],
  waitingSince: null as number | null,
  // The last turn ended with a command still running, whose end wakes Claude again.
  awaitsCommand: false,
  stopLimit: undefined as (() => void) | undefined,
  helper: undefined as Child | undefined,
  // the main conversation's model turn under way (turn.start to turn.complete), null between turns
  mainTurn: null as string | null,
  queue: Promise.resolve() as Promise<void>,
  kept: { claude: null, yours: null, owed: null, nextMessage: null, userNote: null, userAt: null } as Kept,
}

/**
 * Why this session holds the laptop now, in words; empty when it doesn't. `isReport`: for /vigil status and awake_state,
 * where a busy session with no model turn and no agent running is the /vigil command itself, so it isn't "working".
 */
export async function reasons($: EngineInterface, endedAgentId?: string, isReport = false) {
  const why: string[] = []
  if (rt.kept.claude) why.push('Claude asked (keep_awake)')
  if (rt.kept.yours) why.push('you asked (/vigil hold)')
  if (rt.kept.owed) why.push("telling Claude its hold ended")
  if (rt.status === 'busy') {
    if (!isReport || rt.mainTurn !== null) why.push('working')
    else if ((await $.agent.list()).some(a => a.status === 'running')) why.push('an agent is running')
  }
  if (rt.awaitsCommand) why.push('a background command is running')
  if (rt.status === 'waiting' && !rt.awaitsCommand) {
    const agents = await $.agent.list()
    if (agents.some(a => a.status === 'running' && a.id !== endedAgentId)) why.push('an agent is running')
  }
  return why
}

// `endedAgentId`: an agent whose turn is ending may still be listed as running.
async function shouldHold($: EngineInterface, endedAgentId?: string) {
  return (await reasons($, endedAgentId)).length > 0
}

async function hold($: EngineInterface) {
  try {
    const { token } = await $.process.open({ argv: [`${$.plugin.root}/scripts/vigil`, 'hold'] })
    const piece = await $.process.read({ token })
    if ('stream' in piece && piece.stream === 'stdout') {
      rt.helper = token
      return
    }
    $.ui.toast(`Not keeping the laptop awake: ${'text' in piece ? piece.text.trim() : 'vigil-hold exited'}`)
  } catch (error) {
    $.ui.toast(`Not keeping the laptop awake: ${error instanceof Error ? error.message : error}`)
  }
}

async function release($: EngineInterface) {
  const token = rt.helper
  rt.helper = undefined
  if (token) await $.process.close({ token })
}

// One at a time, so a quick busy/idle flip can't leave a helper behind.
export function sync($: EngineInterface, endedAgentId?: string) {
  const step = async () => {
    const wanted = await shouldHold($, endedAgentId)
    if (wanted && !rt.helper) await hold($)
    if (!wanted && rt.helper) await release($)
  }
  rt.queue = rt.queue.then(step, step)
  return rt.queue
}

/**
 * Runs `fn` once the wall clock reaches `at`. Waits in steps of at most ten minutes and checks the clock after each, so
 * a timer that slept through a suspend (lid closed) fires on waking rather than a suspend's length late.
 */
export function atTime($: EngineInterface, at: number, fn: () => void) {
  let isCancelled = false
  let timer: { cancel: () => void } | undefined
  const step = async () => {
    if (isCancelled) return
    const left = at - (await $.clock.now())
    if (isCancelled) return
    if (left <= 0) return fn()
    timer = $.clock.after(Math.min(left, 10 * 60_000), () => void step())
  }
  void step()
  return () => {
    isCancelled = true
    timer?.cancel()
  }
}

export async function setAwaitsCommand($: EngineInterface, value: boolean) {
  rt.awaitsCommand = value
  rt.stopLimit?.()
  rt.stopLimit = undefined
  if (!value) return
  const now = await $.clock.now()
  rt.stopLimit = atTime($, now + COMMAND_LIMIT_MS, () => {
    rt.stopLimit = undefined
    rt.awaitsCommand = false
    void sync($)
  })
}
