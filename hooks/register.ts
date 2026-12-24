import type { Register } from 'claude-code'

import { rt, setAwaitsCommand, sync } from './core'
import { isEndless } from './endless'
import { deliver, holdHooks, holdYours, releaseAll, restore, statusText } from './hold'
import { renderHooks } from './render'
import { AWAKE_STATE, cleanReason, KEEP_AWAKE } from './tools'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'vigil',
      description: 'Keep the laptop awake while Claude works: on|off (all sessions), hold|release (this session), status, protect on|off, doctor',
      argumentHint: '[on|off|hold|release|status|protect on|off|doctor]',
      immediate: true,
    })
    await $.tool.register(KEEP_AWAKE)
    await $.tool.register(AWAKE_STATE)
    // a reload ends the last copy's helper and starts this one idle: hold again if a turn is running
    const state = (await $.session.info()).state
    if (state) {
      rt.status = state.status
      rt.waitingFor = state.waitingFor
    }
    await restore($)
    await sync($)
    const result = await next(e)
    void deliver($) // a notice the last copy owed
    return result
  })

  on('command.run', { command: 'vigil' }, async ($, e) => {
    const [word = 'doctor', ...rest] = e.args.trim().split(/\s+/).filter(Boolean)
    const say = (text: string) => ({ text, isTextDisplayOnly: true as const })
    if (word === 'hold') return say(await holdYours($, cleanReason(rest.join(' '))))
    if (word === 'release') return say(await releaseAll($))
    if (word === 'status') return say(await statusText($))
    const { stdout, stderr } = await $.process.run([`${$.plugin.root}/scripts/vigil`, word, ...rest])
    return say((stdout + stderr).trim())
  })

  on('session.state', async ($, e, next) => {
    if (e.status === 'waiting' && rt.status !== 'waiting') rt.waitingSince = await $.clock.now()
    rt.status = e.status
    rt.waitingFor = e.waitingFor
    if (rt.status === 'idle') rt.mainTurn = null // in case a turn's end went unheard
    if (rt.status === 'busy') await setAwaitsCommand($, false)
    await sync($)
    void deliver($) // a notice owed goes by what the session does now
    return next(e)
  })

  // Fires as a turn ends, before session.state goes idle.
  on('classic.Stop', async ($, e, next) => {
    const tasks = e.background_tasks ?? []
    await setAwaitsCommand($, tasks.some(t => ['shell', 'monitor', 'workflow'].includes(t.type) && !isEndless(t.command ?? '')))
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) rt.mainTurn = e.turnId
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && rt.mainTurn === e.turnId) rt.mainTurn = null
    // No session.state fires when the last agent ends while a prompt is still open.
    if (rt.status === 'waiting' && rt.helper && e.agentId !== undefined) await sync($, e.agentId)
    return next(e)
  })

  holdHooks(on)
  renderHooks(on)
}
