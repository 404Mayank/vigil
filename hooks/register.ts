import type { Child, EngineInterface, Register, SessionState } from 'claude-code'

let status: SessionState['status'] = 'idle'
let helper: Child | undefined
let queue: Promise<void> = Promise.resolve()

// `endedAgentId`: an agent whose turn is ending may still be listed as running.
async function shouldHold($: EngineInterface, endedAgentId?: string) {
  if (status !== 'waiting') return status === 'busy'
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'vigil',
      description: 'Keep the laptop awake while Claude works, in every session',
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
    await sync($)
    return next(e)
  })

  // No session.state fires when the last agent ends while a prompt is still open.
  on('turn.complete', async ($, e, next) => {
    if (status === 'waiting' && helper && e.agentId !== undefined) await sync($, e.agentId)
    return next(e)
  })
}
