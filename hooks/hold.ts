// Holds set on purpose: Claude's (keep_awake, always with a timer) and the user's own (/vigil hold, open-ended). When
// Claude's runs out, the laptop stays up until Claude has been told, or until it can't be told now.
import type { EngineInterface, On } from 'claude-code'
import type { Hold, Kept, Owed } from '../types'
import { atTime, reasons, rt, sync } from './core'
import { CHAIN_LIMIT_MS, clockText, endNotice, MIN, minutesText, nextClock, parseKeepAwake, TOOL } from './tools'

const KEPT = { plugin: 'vigil', key: 'kept' } as const
const CACHEBEAT = { plugin: 'cachebeat', key: 'saved' } as const

const TTL_MS = { '5m': 5 * MIN, '1h': 60 * MIN } as const
/** Warmth a wake needs left: a request that starts on the last seconds of a cache may find it gone. */
const WARM_ENOUGH = 60_000
/** How long the cold-cache question stays open; unanswered, the notice isn't sent now. */
const ASK_FOR = 5 * MIN
const TELL = 'Tell Claude'
const DONT = "Don't"

/** Timers of this copy of the module; a hot reload starts them again from the kept state. */
let stopTimer: (() => void) | undefined
let stopBound: (() => void) | undefined
/**
 * The notice whose cold-cache question is on screen. Claude Code doesn't run a plugin's own hooks on the questions it
 * asks (re-entry), so vigil can't close its question: it lets go of the laptop when the time is up instead, and an
 * answer that comes later is still acted on.
 */
let asking: string | null = null
let isDelivering = false

const json = (x: unknown) => JSON.stringify(x)

/** Writes what survives a hot reload. Fire and forget: a failed write costs only the reload's memory. */
async function keep($: EngineInterface) {
  const copy: Kept = JSON.parse(JSON.stringify(rt.kept))
  await $.state.set(KEPT, copy).catch(() => undefined)
}

// ---- the prompt cache ----

/**
 * How long the prompt cache stays warm from now, in ms (negative once cold). Claude Code's own figure, or cachebeat's
 * last beat when that is later: Claude Code doesn't see beats, which are forks. Conservative: an unknown lifetime is the
 * shorter one, and after /model the old model's warmth doesn't count.
 */
export async function warmthLeft($: EngineInterface) {
  const now = await $.clock.now()
  const { promptCache } = await $.session.usage()
  let expires = promptCache?.isWarm && promptCache.expiresAt !== undefined ? promptCache.expiresAt : -Infinity
  try {
    const { value: saved } = await $.state.get(CACHEBEAT)
    if (saved && typeof saved.lastWarm === 'number') {
      const ttl = promptCache?.ttl ?? (saved.seenTtl === '1h' ? '1h' : '5m')
      const key = (m: string) => m.toLowerCase().replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
      const sameModel = typeof saved.warmModel !== 'string' || key(saved.warmModel) === key(await $.session.model())
      if (sameModel) expires = Math.max(expires, saved.lastWarm + TTL_MS[ttl])
    }
  } catch {
    // no cachebeat, or its state reads otherwise: Claude Code's figure alone
  }
  return expires - now
}

/** Claude Code's auto-continue for an unanswered question, in ms, or null when it has none (as cachebeat's ttl.ts reads it). */
async function autoContinueMs($: EngineInterface): Promise<number | null> {
  const fromEnv = await $.env.get('CLAUDE_AFK_TIMEOUT_MS')
  if (fromEnv !== undefined) {
    const ms = Math.trunc(Number(fromEnv.trim().replaceAll(',', '')))
    if (ms > 0) return ms
  }
  for (const source of ['policy', 'flag', 'user'] as const) {
    const set = (await $.settings.read({ source })).askUserQuestionTimeout
    if (set === '60s') return MIN
    if (set === '5m') return 5 * MIN
    if (set === '10m') return 10 * MIN
    if (set === 'never') return null
  }
  return null
}

/** Whether the user's cache protection is on: the switch file `scripts/vigil protect` keeps. */
async function isProtected($: EngineInterface) {
  try {
    const { stdout } = await $.process.run([`${$.plugin.root}/scripts/vigil`, 'protect'])
    return !stdout.includes('off')
  } catch {
    return true
  }
}

// ---- holds ----

function cancelTimers() {
  stopTimer?.()
  stopTimer = undefined
  stopBound?.()
  stopBound = undefined
}

/** Clears Claude's hold and any notice still owed for it, its question included: a newer call, or the user, decides now. */
function clearClaude() {
  cancelTimers()
  rt.kept.claude = null
  rt.kept.owed = null
  rt.kept.nextMessage = null
}

function arm($: EngineInterface, hold: Hold) {
  stopTimer?.()
  stopTimer = atTime($, hold.until, () => void end($, hold.id))
}

/** Claude's hold ran out: it moves to a notice owed, still held, then delivery starts. */
async function end($: EngineInterface, id: string) {
  const hold = rt.kept.claude
  if (!hold || hold.id !== id) return // replaced or released meanwhile
  const now = await $.clock.now()
  if (now < hold.until) return arm($, hold) // moved later meanwhile
  const { text, row } = endNotice(hold, hold.until, Boolean(rt.kept.yours))
  rt.kept.claude = null
  rt.kept.owed = { id, text, row, conversation: hold.conversation }
  await keep($)
  await deliver($)
}

/** The notice reached Claude, or was queued into its running turn. */
async function delivered($: EngineInterface, owed: Owed) {
  if (rt.kept.owed?.id !== owed.id) return
  cancelTimers()
  rt.kept.owed = null
  $.ui.log(owed.row)
  await keep($)
  await sync($)
}

/** The notice can't reach Claude now: Vigil lets go, and the line goes with the user's next message instead. */
async function giveUp($: EngineInterface, owed: Owed, why: string) {
  if (rt.kept.owed?.id !== owed.id) return
  cancelTimers()
  rt.kept.owed = null
  rt.kept.nextMessage = owed.text
  $.ui.log(`${owed.row} · ${why}: Claude hears it with your next message`)
  await keep($)
  await sync($)
}

async function submit($: EngineInterface, owed: Owed, options: { wait?: false; consent?: string } = {}) {
  const result = await $.prompt.submit({ text: owed.text, ...options }).catch((err: unknown) => ({ drop: String(err) }))
  if (result.drop !== undefined) await giveUp($, owed, 'not sent')
  else await delivered($, owed)
}

/**
 * Tries to tell Claude its hold ended, by what the session is doing now. Runs at the end and again at every state change
 * while the notice is owed, so nothing waits queued behind a prompt that might be superseded.
 */
export async function deliver($: EngineInterface) {
  const owed = rt.kept.owed
  if (!owed || isDelivering || asking === owed.id) return
  isDelivering = true
  try {
    if (owed.conversation !== (await $.session.id())) return await giveUp($, owed, 'the conversation changed')
    if (rt.status === 'busy') return await submit($, owed, { wait: false })
    if (rt.status === 'waiting') return await holdBehindPrompt($, owed)
    stopBound?.()
    stopBound = undefined
    if ((await warmthLeft($)) >= WARM_ENOUGH || !(await isProtected($))) return await submit($, owed)
    await askFirst($, owed)
  } finally {
    isDelivering = false
  }
}

/**
 * A prompt is open (a question, a permission): the notice waits for it, held until the question's own auto-continue,
 * or else while the cache stays warm, read again when it would lapse, as beats move it.
 */
async function holdBehindPrompt($: EngineInterface, owed: Owed) {
  if (stopBound) return
  const now = await $.clock.now()
  const afk = rt.waitingFor === 'input needed' ? await autoContinueMs($) : null
  if (afk !== null) {
    stopBound = atTime($, (rt.waitingSince ?? now) + afk + 30_000, () => {
      stopBound = undefined
      void giveUp($, owed, 'your question stayed open')
    })
    return
  }
  const check = async () => {
    stopBound = undefined
    if (rt.kept.owed?.id !== owed.id || rt.status !== 'waiting') return
    const left = await warmthLeft($)
    if (left <= 0) return void giveUp($, owed, 'the prompt cache went cold behind your open prompt')
    stopBound = atTime($, (await $.clock.now()) + left + 30_000, () => void check())
  }
  await check()
}

/**
 * The cache has gone cold and protection is on: the user decides whether the notice starts a turn. Unanswered by the
 * time it names, vigil lets go and the line waits for the user's next message; the question may stay on screen, and a
 * "Tell Claude" given later still tells Claude, unless a newer hold has replaced this one.
 */
async function askFirst($: EngineInterface, owed: Owed) {
  const now = await $.clock.now()
  const text = `Vigil: Claude's keep_awake hold ended, and its prompt cache has gone cold, so telling Claude now caches the whole conversation again. If you haven't answered by ${clockText(now + ASK_FOR, now)}, vigil lets the laptop sleep and Claude hears it with your next message. Tell Claude now?`
  asking = owed.id
  const timer = $.clock.after(ASK_FOR, () => void giveUp($, owed, "you didn't answer in time"))
  let answer: string | null = null
  try {
    answer = await $.ui.ask(text, { options: [TELL, DONT], header: 'Vigil' })
  } catch {
    // dismissed (Esc), Claude Code's auto-continue, or nowhere to ask (a -p run)
  } finally {
    timer.cancel()
    if (asking === owed.id) asking = null
  }
  const consent = 'Answered "Tell Claude" to Vigil\'s question'
  if (rt.kept.owed?.id === owed.id) {
    if (answer === TELL) await submit($, owed, { consent })
    else await giveUp($, owed, 'not sent on a cold cache')
    return
  }
  // answered after vigil let go: the line still waits for the next message, unless a newer hold or a release dropped it
  if (answer !== TELL || rt.kept.nextMessage !== owed.text) return
  rt.kept.nextMessage = null
  await keep($)
  const result = await $.prompt.submit({ text: owed.text, consent }).catch((err: unknown) => ({ drop: String(err) }))
  if (result.drop !== undefined) {
    rt.kept.nextMessage ??= owed.text
    await keep($)
  }
}

// ---- what the tools and the command answer ----

type Facts = Record<string, string[]>

/** `scripts/vigil facts`: key=value lines, a key may repeat. */
async function facts($: EngineInterface): Promise<Facts> {
  const out: Facts = {}
  try {
    const { stdout } = await $.process.run([`${$.plugin.root}/scripts/vigil`, 'facts'], { timeoutMs: 120_000 })
    for (const line of stdout.split('\n')) {
      const at = line.indexOf('=')
      if (at > 0) (out[line.slice(0, at)] ??= []).push(line.slice(at + 1))
    }
  } catch (error) {
    out.check = [`✗ scripts/vigil facts: ${error instanceof Error ? error.message : error}`]
  }
  return out
}

function powerOf(f: Facts) {
  const [battery] = f.battery ?? []
  const [percent, state] = battery?.split(' ') ?? []
  const ac = f.ac?.some(v => v === '1')
  return {
    batteryPercent: percent === undefined ? null : Number(percent),
    batteryState: state ?? null,
    onCharger: f.ac ? Boolean(ac) : null,
  }
}

/** What awake_state answers, and /vigil status draws. */
export async function stateNow($: EngineInterface) {
  const f = await facts($)
  const now = await $.clock.now()
  const claude = rt.kept.claude
  const isOn = f.switch?.[0] !== 'off'
  const because = await reasons($, undefined, true)
  const mine = rt.helper ? 1 : 0
  return {
    session: {
      holding: because.length > 0 && isOn,
      because,
      keepAwake: claude && {
        reason: claude.reason, until: new Date(claude.until).toISOString(), untilLocal: clockText(claude.until, now),
        minutesLeft: Math.max(0, Math.ceil((claude.until - now) / MIN)),
      },
      yourHold: rt.kept.yours && { since: new Date(rt.kept.yours.since).toISOString(), reason: rt.kept.yours.reason },
      noticeOwed: Boolean(rt.kept.owed),
    },
    otherSessionsHolding: Math.max(0, Number(f.helpers?.[0] ?? 0) - mine),
    switch: isOn ? 'on' : 'off',
    cacheProtection: f.protect?.[0] === 'off' ? 'off' : 'on',
    power: powerOf(f),
    idle: f.idle ?? [],
    always: 'Closing the lid suspends, and the battery hibernates at 5 %, whatever Vigil holds.',
    health: f.check ?? [],
  }
}

/** /vigil status, in lines. */
export async function statusText($: EngineInterface) {
  const s = await stateNow($)
  const p = s.power
  return [
    s.switch === 'off' ? '○ turned off everywhere: /vigil on turns it back on' : s.session.holding ? `● this session holds the laptop awake: ${s.session.because.join(', ')}` : '○ this session holds nothing',
    s.session.keepAwake ? `• Claude's hold: until ${s.session.keepAwake.untilLocal} (${minutesText(s.session.keepAwake.minutesLeft)} left)${s.session.keepAwake.reason ? ` · ${s.session.keepAwake.reason}` : ''}` : '',
    s.session.yourHold ? `• your hold: until /vigil release${s.session.yourHold.reason ? ` · ${s.session.yourHold.reason}` : ''}` : '',
    `• other sessions holding: ${s.otherSessionsHolding}`,
    `• cache protection: ${s.cacheProtection}`,
    p.batteryPercent !== null ? `• battery ${p.batteryPercent}%${p.onCharger ? ', on the charger' : p.onCharger === false ? ', on battery' : ''}` : '',
  ].filter(Boolean).join('\n')
}

// ---- the user's own hold ----

/** A note for Claude that is on its way into the running turn: the user's next message doesn't carry it as well. */
let noteInFlight: string | null = null

/**
 * Tells Claude what /vigil hold or release just did. The latest note replaces any earlier one not yet read, so Claude
 * hears where things stand, not each step. While Claude works, on a warm cache, it goes into that turn. Otherwise it
 * waits for the user's next message: a plugin's prompt would start a turn of its own, which on a cold cache would cache
 * the whole conversation again unasked (cachebeat's cold guard asks only about messages the user types).
 */
async function tellClaude($: EngineInterface, text: string) {
  rt.kept.userNote = text
  await keep($)
  // a model turn of the main conversation is running: the session alone reads busy while an idle /vigil command runs
  const turn = rt.mainTurn
  if (turn === null || (await warmthLeft($)) < WARM_ENOUGH) return
  // Claude Code refuses a submit from a command.run hook (it would wait on the turn the hook holds): a timer's callback
  // runs outside the hook, once the command has answered
  $.clock.after(1, () => void sendIntoTurn($, text, turn))
}

function sendIntoTurn($: EngineInterface, text: string, turn: string) {
  if (rt.mainTurn !== turn || rt.kept.userNote !== text) return // the turn ended, or a newer note: the next message carries it
  noteInFlight = text
  void $.prompt.submit({ text, wait: false }).then(
    async result => {
      if (noteInFlight === text) noteInFlight = null
      if (result.drop === undefined && rt.kept.userNote === text) {
        rt.kept.userNote = null
        await keep($)
      }
    },
    () => {
      if (noteInFlight === text) noteInFlight = null
    },
  )
}

const quoted = (reason: string | null) => (reason ? ` ("${reason}")` : '')

export async function holdYours($: EngineInterface, reason: string | null) {
  rt.kept.yours = { since: await $.clock.now(), reason }
  await keep($)
  await sync($)
  await tellClaude($, `Vigil: the user ran /vigil hold${quoted(reason)}. This session keeps the laptop awake until they run /vigil release or the session ends, so you don't need keep_awake while it lasts.`)
  return 'Holding the laptop awake in this session until /vigil release, or until the session ends. Claude is told.'
}

/** /vigil release: the user's hold and Claude's, with no end-of-hold notice: the user decided. Claude is told what ended. */
export async function releaseAll($: EngineInterface) {
  const now = await $.clock.now()
  const { yours, claude, owed, nextMessage } = rt.kept
  rt.kept.yours = null
  clearClaude()
  await keep($)
  await sync($)
  const ended = [
    claude ? `It also ended your keep_awake hold${quoted(claude.reason)}, which ran until ${clockText(claude.until, now)}: you won't be told when it would have ended.` : '',
    !claude && (owed || nextMessage) ? 'Your keep_awake hold had already run out; its end notice is dropped.' : '',
    yours || claude || owed ? '' : 'Nothing was held on purpose.',
  ].filter(Boolean).join(' ')
  const note = ['Vigil: the user ran /vigil release. This session now keeps the laptop awake only while you work.', ended, "Don't set a new keep_awake hold unless the user asks."]
  await tellClaude($, note.filter(Boolean).join(' '))
  return yours || claude || owed
    ? `Released: this session holds the laptop only while Claude works.${claude ? " Claude's own hold ended too." : ''} Claude is told.`
    : 'Nothing was held on purpose here: this session holds the laptop only while Claude works. Claude is told.'
}

// ---- hooks ----

/** A reload starts this copy with what the last one kept: holds, a notice owed, and Claude's timer again. */
export async function restore($: EngineInterface) {
  try {
    const { value } = await $.state.get(KEPT)
    if (value) rt.kept = { ...rt.kept, ...value }
  } catch {
    // nothing kept: a new session
  }
  if (rt.kept.claude) arm($, rt.kept.claude)
}

export function holdHooks(on: On) {
  on('tool.call', { tool: TOOL.keep }, async ($, e) => {
    if (e.agentId) return { deny: 'Only the main conversation keeps the laptop awake.' }
    const asked = parseKeepAwake(e)
    if ('error' in asked) return { deny: `Nothing changed: ${asked.error}.` }
    if (asked.kind === 'off') {
      const had = Boolean(rt.kept.claude || rt.kept.owed)
      clearClaude()
      await keep($)
      await sync($)
      return { result: json({ released: had, stillHolding: await reasons($) }) }
    }
    const now = await $.clock.now()
    const until = asked.kind === 'until' ? nextClock(asked.at, now) : now + asked.minutes * MIN
    const minutes = Math.ceil((until - now) / MIN)
    if (asked.kind === 'until' && (minutes < 5 || minutes > 240)) {
      return { deny: `Nothing changed: ${asked.said} is ${minutesText(minutes)} away; a hold is 5 minutes to 4 hours. An open-ended hold is the user's, with /vigil hold.` }
    }
    const from = rt.kept.userAt ?? now
    if (until - from > CHAIN_LIMIT_MS) {
      return { deny: "Nothing changed: Claude's holds can't run past 12 hours from the user's last message. Ask the user; they can hold it open-ended with /vigil hold." }
    }
    clearClaude()
    rt.kept.userAt ??= now
    rt.kept.claude = { id: String(e.tool_use_id), reason: asked.reason, minutes, until, conversation: await $.session.id() }
    arm($, rt.kept.claude)
    await keep($)
    await sync($)
    const s = await stateNow($)
    const notes = [
      s.switch === 'off' ? 'The user turned Vigil off everywhere (/vigil off): nothing keeps the laptop awake until they turn it back on.' : '',
      s.power.onCharger === false && s.power.batteryPercent !== null && s.power.batteryPercent < 20 ? `On battery at ${s.power.batteryPercent}%: it hibernates at 5 % whatever Vigil holds.` : '',
    ].filter(Boolean)
    return {
      result: json({
        held: true, reason: asked.reason, minutes, until: new Date(until).toISOString(), untilLocal: clockText(until, now),
        ...(notes.length ? { notes } : {}),
      }),
    }
  })

  on('tool.call', { tool: TOOL.state }, async ($, e) => ({ result: json(await stateNow($)) }))

  // the user's own message: Claude's holds in a row count from it, and a notice that couldn't be sent goes with it
  on('prompt.submit', async ($, e, next) => {
    const origin = e.origin as { kind: string; name?: string } | undefined
    const isUser = !origin || origin.kind === 'composer' || origin.kind === 'bridge'
    if (!isUser || e.command) return next(e)
    rt.kept.userAt = await $.clock.now()
    const { nextMessage, userNote } = rt.kept
    const lines = [nextMessage, userNote === noteInFlight ? null : userNote].filter((l): l is string => Boolean(l))
    if (!lines.length) {
      await keep($)
      return next(e)
    }
    // a message cachebeat's cold guard (or anything else) drops takes nothing: the lines wait for the next one
    const result = await next({ ...e, context: [...(e.context ?? []), ...lines] })
    if (result.drop === undefined) {
      if (rt.kept.nextMessage === nextMessage) rt.kept.nextMessage = null
      if (userNote && lines.includes(userNote) && rt.kept.userNote === userNote) rt.kept.userNote = null
    }
    await keep($)
    return result
  })
}
