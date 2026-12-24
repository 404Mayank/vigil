// Vigil's own session state, and the part of cachebeat's it reads. Only types: nothing here ships code.
export type Hold = {
  id: string // the keep_awake call's tool_use_id: a timer that finds another id here belongs to a replaced hold
  reason: string | null
  minutes: number // as asked, for the notice's "your 2h hold"
  until: number // wall ms
  conversation: string // the session id the hold was set in: after /clear its notice wakes no one
}

/** A notice owed to Claude: its hold ended, and the laptop stays up until it is delivered or can't be now. */
export type Owed = { id: string; text: string; row: string; conversation: string }

/** What survives a hot reload of the module (/reload-plugins). */
export type Kept = {
  claude: Hold | null
  yours: { since: number; reason: string | null } | null // the user's own open-ended hold (/vigil hold)
  owed: Owed | null
  nextMessage: string | null // a notice not sent: it goes with the user's next message instead
  userNote: string | null // what /vigil hold or release last did, for Claude: into a running turn, else with the user's next message
  userAt: number | null // the user's last message: Claude's holds in a row are counted from it
}

declare module 'claude-code' {
  interface PluginState {
    vigil: { kept: Kept | null }
    // cachebeat's session state, read only (its owner alone writes it): when its beats last read the prompt cache,
    // which Claude Code's own promptCache figures don't see. Loose on purpose: cachebeat may change it.
    cachebeat: { saved: { lastWarm?: unknown; seenTtl?: unknown; warmModel?: unknown } | null }
  }
}
