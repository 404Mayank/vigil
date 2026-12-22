// Commands that never finish by themselves, so nothing waits for them. One this
// misses only holds until the time limit in register.ts.
const ENDLESS = [
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|preview|watch)\b/,
  /\b(next|astro|nuxt|wrangler)\s+dev\b/,
  /\bvite(\s+(dev|preview|-)|\s*$)/,
  /\b(nodemon|uvicorn|gunicorn|http\.server|http-server|live-server)\b/,
  /\bflask\s+run\b|\bmanage\.py\s+runserver\b|\brails\s+s(erver)?\b|\bcargo\s+watch\b|\bjupyter\s+(lab|notebook)\b/,
  /\bdocker[\s-]compose\b.*\sup\b(?!.*\s(-d|--detach)\b)/,
  /\b(tail|journalctl)\b[^|;&]*\s(-\w*[fF]\w*|--follow)\b/,
  /(?<!\bgh\b.*)\s--watch\b(?!=false)/, // gh's --watch ends with the run it watches
]

export const isEndless = (command: string) => ENDLESS.some(pattern => pattern.test(command))
