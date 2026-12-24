// The tools' transcript rows: one dim line each, as cachebeat draws its own. The answer's JSON goes to the model only.
import type { On } from 'claude-code'
import { keepSummary, TOOL } from './tools'

export function renderHooks(on: On) {
  on('ui.render', { component: 'ToolUse', props: { tool: TOOL.keep } }, async ($, e, next) => {
    const line = keepSummary((e.props.input ?? {}) as Record<string, unknown>)
    if (e.props.isErrored || line === null) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return <Box marginTop={1}><Text dimColor>{`vigil · ${line}`}</Text></Box>
  })

  on('ui.render', { component: 'ToolUse', props: { tool: TOOL.state } }, async ($, e, next) => {
    if (e.props.isErrored) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return <Box marginTop={1}><Text dimColor>vigil · read state</Text></Box>
  })

  for (const tool of [TOOL.keep, TOOL.state]) {
    on('ui.render', { component: 'ToolResult', props: { tool } }, async ($, e, next) => {
      if (e.props.isErrored) return next(e)
      const { Text } = $.ui.resolve(e)
      return <Text>{''}</Text>
    })
  }
}
