import type { Child, EngineInterface, Register, SessionState } from 'claude-code'

import { isEndless } from './endless'

const COMMAND_LIMIT_MS = 2 * 60 * 60 * 1000

let status: SessionState['status'] = 'idle'
// The last turn ended with a command still running, whose end wakes Claude again.
let awaitsCommand = false
let stopLimit: (() => void) | undefined
let helper: Child | undefined
let queue: Promise<void> = Promise.resolve()

// `endedAgentId`: an agent whose turn is ending may still be listed as running.
async function shouldHold($: EngineInterface, endedAgentId?: string) {
  if (status === 'busy' || awaitsCommand) return true
  if (status === 'idle') return false
  const agents = await $.agent.list()
  return agents.some(a => a.status === 'running' && a.id !== endedAgentId)
}

async function hold($: EngineInterface) {
  try {
    const { token } = await $.process.open({ argv: [`${$.plugin.root}/scripts/vigil`, 'hold'] })
    const piece = await $.process.read({ token })
    if ('stream' in piece && piece.stream === 'stdout') {
      helper = token
      return
    }
    $.ui.toast(`Not keeping the laptop awake: ${'text' in piece ? piece.text.trim() : 'vigil-hold exited'}`)
  } catch (error) {
    $.ui.toast(`Not keeping the laptop awake: ${error instanceof Error ? error.message : error}`)
  }
}

async function release($: EngineInterface) {
  const token = helper
  helper = undefined
  if (token) await $.process.close({ token })
}

// One at a time, so a quick busy/idle flip can't leave a helper behind.
function sync($: EngineInterface, endedAgentId?: string) {
  const step = async () => {
    const wanted = await shouldHold($, endedAgentId)
    if (wanted && !helper) await hold($)
    if (!wanted && helper) await release($)
  }
  queue = queue.then(step, step)
  return queue
}

function setAwaitsCommand($: EngineInterface, value: boolean) {
  awaitsCommand = value
  stopLimit?.()
  stopLimit = undefined
  if (!value) return
  const timer = $.clock.after(COMMAND_LIMIT_MS, () => {
    setAwaitsCommand($, false)
    void sync($)
  })
  stopLimit = () => timer.cancel()
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'vigil',
      description: 'Keep the laptop awake while Claude works: on|off (all sessions), doctor',
      argumentHint: '[on|off|doctor]',
      immediate: true,
    })
    return next(e)
  })

  on('command.run', { command: 'vigil' }, async ($, e) => {
    const { stdout, stderr } = await $.process.run([`${$.plugin.root}/scripts/vigil`, e.args.trim() || 'doctor'])
    return { text: (stdout + stderr).trim(), isTextDisplayOnly: true }
  })

  on('session.state', async ($, e, next) => {
    status = e.status
    if (status === 'busy') setAwaitsCommand($, false)
    await sync($)
    return next(e)
  })

  // Fires as a turn ends, before session.state goes idle.
  on('classic.Stop', ($, e, next) => {
    const tasks = e.background_tasks ?? []
    setAwaitsCommand($, tasks.some(t => ['shell', 'monitor', 'workflow'].includes(t.type) && !isEndless(t.command ?? '')))
    return next(e)
  })

  // No session.state fires when the last agent ends while a prompt is still open.
  on('turn.complete', async ($, e, next) => {
    if (status === 'waiting' && helper && e.agentId !== undefined) await sync($, e.agentId)
    return next(e)
  })
}
