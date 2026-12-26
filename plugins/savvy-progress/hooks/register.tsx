import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRun, Flow, Panel, Phase, PlannedTask, TaskMirror } from '../types'
import { SPRITE_COLS, SPRITE_FRAMES, SPRITE_ROWS, spritePixels, spritePng } from './sprite'
import { activityOf, applyStepCall, applyTaskCall, finishPlan, isOpen, NUDGE_AFTER, nudgeText, TASK_TOOLS, taskFlow } from './tasks'

const flow = atom({ plugin: 'savvy-progress', key: 'flow' } as const, null)
const agents = atom({ plugin: 'savvy-progress', key: 'agents' } as const, [])
const panel = atom({ plugin: 'savvy-progress', key: 'panel' } as const, {
  isCompact: false,
  isDoneCollapsed: false,
  autoOpenedFor: '',
})
const now = atom({ plugin: 'savvy-progress', key: 'now' } as const, 0)
// Whether the agents pane is up, for the footer button's label.
const paneOpen = atom({ plugin: 'savvy-progress', key: 'isOpen' } as const, false)
const taskList = atom({ plugin: 'savvy-progress', key: 'tasks' } as const, { items: [], kind: 'task', sinceUpdate: 0 })
const activity = atom({ plugin: 'savvy-progress', key: 'activity' } as const, '')

const TOOL = 'mcp__savvy-progress__progress'
const STEP_TOOL = 'mcp__savvy-progress__step'
// Added to the end of each savvy worker's brief. Their system prompt words step
// reporting as a condition ("if the step tool appears among your tools") and they
// skip it even with the tool listed; the same request in the brief is followed.
const STEP_BRIEF = `

Progress reporting: before any other work, call \`${STEP_TOOL}\` with \`total\` (your plan in 3-8 steps) and \`done: 0\`; call it again with \`done\` and a few-word \`note\` as each step finishes. When the task is done, make one last call right before your final report with \`done\` equal to \`total\`; if you stop blocked or partly done, leave \`done\` where it is. It only draws a progress bar.`
const PANE = 'savvy-agents'
// A worker of the flow: its name past any `<plugin>:` prefix starts with `savvy-`.
// The raw type won't do: every agent of a plugin named `savvy-…` starts so.
const isWorker = (type: string): boolean => (type.split(':').pop() ?? '').startsWith('savvy-')
const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']
const TIERS: readonly string[] = ['fable', 'heavy', 'careful', 'medium', 'light']
// The tools' schemas are advice to the model, not a check: what a call may ask
// the band and the panel to draw is bounded here.
const MAX_TASKS = 200
const MAX_AFTER = 20
const MAX_TITLE = 120
const ACCENT = '#8f8cf4'
const DONE = '#5fbf8f'

type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
  tasks?: { title?: string; tier?: string; after?: number[] }[]
}

// ---------------------------------------------------------------------------
// Language: the `language` option, else Claude Code's `language` setting, else the
// process locale; English when nothing says Hebrew or Russian.

type Lang = 'en' | 'ru' | 'he'

const STRINGS = {
  en: {
    pane: 'Agents',
    cost: 'Cost',
    tokens: 'Tokens',
    time: 'Time',
    collapse: 'Collapse',
    expand: 'Expand',
    running: 'Running',
    finished: 'Finished',
    planned: 'Planned',
    empty: 'No subagents yet.',
    round: 'round',
    failed: 'error',
    after: 'after',
    tokensWord: 'tokens',
    agentsCount: 'agents',
    isRunning: 'running',
    isFinished: 'finished',
    isPlanned: 'planned',
    opened: 'Agents panel opened.',
    closed: 'Agents panel closed.',
    show: 'Agents',
    hide: 'Hide agents',
    done: 'Done',
    plan: 'Plan',
    design: 'Design',
    tasks: 'Tasks',
    review: 'Review',
    busy: 'running',
    ctx: 'ctx',
    open: 'Open',
    noTranscript: 'Transcript not available',
    tier: { light: 'light', medium: 'medium', careful: 'careful', heavy: 'heavy', fable: 'fable', other: 'other' },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
  ru: {
    pane: 'Агенты',
    cost: 'Стоимость',
    tokens: 'Токены',
    time: 'Время',
    collapse: 'Свернуть',
    expand: 'Развернуть',
    running: 'Работают',
    finished: 'Завершены',
    planned: 'Запланированы',
    empty: 'Субагентов пока нет.',
    round: 'раунд',
    failed: 'ошибка',
    after: 'после',
    tokensWord: 'токенов',
    agentsCount: 'агентов',
    isRunning: 'работает',
    isFinished: 'завершён',
    isPlanned: 'запланирована',
    opened: 'Панель агентов открыта.',
    closed: 'Панель агентов закрыта.',
    show: 'Агенты',
    hide: 'Скрыть агентов',
    done: 'Готово',
    plan: 'План',
    design: 'Дизайн',
    tasks: 'Задачи',
    review: 'Ревью',
    busy: 'в работе',
    ctx: 'ctx',
    open: 'Открыть',
    noTranscript: 'Лог недоступен',
    tier: { light: 'light', medium: 'medium', careful: 'careful', heavy: 'heavy', fable: 'fable', other: 'other' },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
  he: {
    pane: 'סוכנים',
    cost: 'עלות',
    tokens: 'טוקנים',
    time: 'זמן',
    collapse: 'כיווץ',
    expand: 'הרחבה',
    running: 'פועלים',
    finished: 'הסתיימו',
    planned: 'מתוכננים',
    empty: 'עדיין אין סוכנים.',
    round: 'סבב',
    failed: 'שגיאה',
    after: 'אחרי',
    tokensWord: 'טוקנים',
    agentsCount: 'סוכנים',
    isRunning: 'פועל',
    isFinished: 'הסתיים',
    isPlanned: 'מתוכנן',
    opened: 'חלונית הסוכנים נפתחה.',
    closed: 'חלונית הסוכנים נסגרה.',
    show: 'סוכנים',
    hide: 'הסתר סוכנים',
    done: 'הושלם',
    plan: 'תכנון',
    design: 'עיצוב',
    tasks: 'משימות',
    review: 'בדיקה',
    busy: 'בעבודה',
    ctx: 'הקשר',
    open: 'פתח',
    noTranscript: 'התמליל אינו זמין',
    tier: { light: 'קל', medium: 'בינוני', careful: 'זהיר', heavy: 'כבד', fable: 'פייבל', other: 'אחר' },
    effort: { low: 'נמוך', medium: 'בינוני', high: 'גבוה', xhigh: 'גבוה מאוד', max: 'מקסימלי' },
  },
} as const

// Module scope is fine here: session.start sets it again on every (re)load.
let lang: Lang = 'en'
const tr = () => STRINGS[lang]

// Hebrew draws every row mirrored: crab and title on the right, numbers on the left.
const isRtl = () => lang === 'he'

// Tier and effort words as shown; anything unknown shows as it came.
const tierWord = (tier: string): string => (tr().tier as Record<string, string>)[tier] ?? tier
const effortWord = (effort: string): string => (tr().effort as Record<string, string>)[effort] ?? effort

const isRussian = (v: unknown): boolean => typeof v === 'string' && /^(ru|russian|рус)/i.test(v.trim())
const isHebrew = (v: unknown): boolean => typeof v === 'string' && /^(he|iw|hebrew|עברית)/i.test(v.trim())
const langOf = (v: unknown): Lang => (isHebrew(v) ? 'he' : isRussian(v) ? 'ru' : 'en')

async function detectLang($: EngineInterface, option: unknown): Promise<Lang> {
  if (option === 'en' || option === 'ru' || option === 'he') return option
  try {
    const settings = (await $.settings.read()) as Record<string, unknown>
    if (typeof settings.language === 'string' && settings.language.trim()) return langOf(settings.language)
  } catch {
    // No settings: fall through to the locale.
  }
  const locale = (await $.env.get('LC_ALL')) || (await $.env.get('LC_MESSAGES')) || (await $.env.get('LANG'))
  return langOf(locale)
}

const blank = (): Flow => ({
  title: 'savvy-flow',
  total: 0,
  done: 0,
  running: 0,
  phase: 'plan',
  isFinished: false,
  tasks: [],
})

// A closed flow gives way only to a call that brings a flow of its own (a title,
// a plan or a total). A bare report after the close (`done`, a phase) keeps the
// closed flow, as it was reset to a blank one before; `finished: false` reopens it.
const bringsFlow = (input: ProgressInput): boolean =>
  input.title !== undefined || (input.tasks?.length ?? 0) > 0 || input.total !== undefined

const isNewFlow = (prev: Flow | null, input: ProgressInput): boolean =>
  !prev ||
  (prev.isFinished && bringsFlow(input)) ||
  (input.title !== undefined && clip(input.title.trim(), MAX_TITLE) !== prev.title)

// Only a known tier is kept: the name is later a key into the tier tables.
const tierName = (v: string): string => {
  const t = v.replace(/^savvy-/, '').trim().toLowerCase()
  return TIERS.includes(t) ? t : ''
}

const cleanTasks = (tasks: ProgressInput['tasks']): PlannedTask[] | undefined =>
  tasks
    ?.filter(t => t.title?.trim())
    .slice(0, MAX_TASKS)
    .map(t => ({
      title: (t.title ?? '').trim(),
      tier: tierName(t.tier ?? ''),
      after: (t.after ?? []).filter(n => Number.isInteger(n) && n > 0).slice(0, MAX_AFTER),
    }))

const merge = (prev: Flow | null, input: ProgressInput): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const base = isNewFlow(prev, input) || !prev ? blank() : { ...blank(), ...prev }
  const tasks = cleanTasks(input.tasks) ?? base.tasks
  const total = Math.min(MAX_TASKS, Math.max(0, Math.round(input.total ?? (input.tasks ? tasks.length : base.total))))
  const done = Math.min(total || Infinity, Math.max(0, Math.round(input.done ?? base.done)))
  const phase = input.phase && PHASES.includes(input.phase) ? input.phase : base.phase
  return {
    ...base,
    title: clip(input.title?.trim() || base.title, MAX_TITLE),
    total,
    done,
    phase: input.finished ? 'close' : phase,
    // Left out, it stays as it was: false for an open or new flow, true for a closed one.
    isFinished: input.finished ?? base.isFinished,
    tasks,
  }
}

const label = (f: Flow): string => {
  const s = tr()
  if (f.isFinished) return s.done
  if (f.phase === 'plan') return s.plan
  if (f.phase === 'design') return s.design
  const count = f.total ? `${f.done}/${f.total}` : `${f.running} ${s.busy}`
  return `${f.phase === 'review' ? s.review : s.tasks} ${count}`
}

const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

// Deterministic noise so the dither does not shimmer between redraws.
const noise = (x: number, y: number): number => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return s - Math.floor(s)
}

// The whole row is one SVG: the desktop wraps sibling elements onto new lines,
// so title, bar, percent and the crab live in one drawing; only the count and
// the dismiss are Buttons beside it.
const H = 22
const BAR_H = 16
const CRAB_W = 26
// The crab's drawing grid is 30 units wide, props included.
const CRAB_BOX = 30
const CELL = 3
const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

const xml = (s: string): string =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s)

// CJK, fullwidth forms and emoji advance about 1em; at 0.56em a Chinese title was sized at half its width and the bar drew over it.
// 中日韩文字、全角标点和 emoji 约占 1em；按 0.56em 算时中文标题宽度被低估近一半，进度条会压到标题上。
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

// Rough advance of system UI text, in em; good enough to size the title's slot.
const charEm = (ch: string): number =>
  WIDE.test(ch) ? 1 : /[\s.,:;'|!il1()[\]]/.test(ch) ? 0.3 : /[A-ZА-ЯЁmwшщжюМШЩЖЮ@%]/.test(ch) ? 0.72 : 0.56

const textWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

// Cuts `s` to fit `maxW` pixels, with an ellipsis when it had to cut.
const fitText = (s: string, size: number, maxW: number): string => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

const rowSvg = (f: Flow, W: number, isWorking: boolean): string => {
  // The title takes what it needs, up to 40% of the row; the bar takes the rest.
  const title = fitText(f.title, 13, Math.max(60, W * 0.4))
  const BAR_X = Math.round(16 + textWidth(title, 13) + 12)
  const BAR_W = Math.max(60, W - BAR_X - 46 - CRAB_W)
  const color = f.isFinished ? DONE : ACCENT
  const y0 = (H - BAR_H) / 2
  const fillW = Math.round(BAR_W * ratio(f))
  const runW = f.total ? Math.round((BAR_W * Math.min(f.total, f.done + f.running)) / f.total) : 0
  const dots: string[] = []
  // Positions are worked out left to right; right to left mirrors each box
  // inside the bar (`bx`) and across the row (`rx`). Text is never mirrored.
  const rtl = isRtl()
  const bx = (x: number, w: number): number => (rtl ? BAR_W - x - w : x)
  const rx = (x: number, w: number): number => (rtl ? W - x - w : x)

  // Dithered fill: sparse at the start, dense toward the head.
  const cols = Math.floor(fillW / CELL)
  const rows = Math.floor(BAR_H / CELL)
  for (let c = 0; c < cols; c++) {
    const density = 0.35 + 0.6 * Math.pow(c / Math.max(1, cols), 1.2)
    for (let r = 0; r < rows; r++) {
      if (noise(c, r) < density) dots.push(`<rect class="t${Math.floor(noise(r, c) * 4)}" x="${bx(c * CELL + 1, 2)}" y="${r * CELL + 1}" width="2" height="2"/>`)
    }
  }
  // Handed to workers, not yet accepted: a faint second layer.
  const faint: string[] = []
  for (let c = cols; c < Math.floor(runW / CELL); c++) {
    for (let r = 0; r < rows; r++) {
      if (noise(c + 7, r + 3) < 0.2) faint.push(`<rect class="t${Math.floor(noise(r + 5, c) * 4)}" x="${bx(c * CELL + 1, 1.7)}" y="${r * CELL + 1}" width="1.7" height="1.7"/>`)
    }
  }

  const ticks: string[] = []
  for (let i = 1; i < f.total; i++) {
    const x = Math.round((BAR_W * i) / f.total)
    if (x > fillW + 4) ticks.push(`<rect x="${bx(x, 1.5)}" y="${BAR_H / 2 - 4}" width="1.5" height="8" rx="0.75"/>`)
  }

  const text = label(f)
  const pillW = Math.round(18 + text.length * 6.6)
  const pillX = bx(Math.max(0, Math.min(BAR_W - pillW, fillW - pillW)), pillW)
  const percent = `${Math.round(ratio(f) * 100)}%`
  // `direction="rtl"` puts Hebrew words and numbers in reading order; `start` is then the right edge.
  const titleAt = rtl ? `x="${W - 16}" direction="rtl" text-anchor="start"` : 'x="16"'
  const percentAt = rtl ? `x="${CRAB_W + 6}" y="${H / 2 + 4.5}"` : `x="${W - CRAB_W - 6}" y="${H / 2 + 4.5}" text-anchor="end"`
  const crabW = CRAB_BOX * 0.8

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
.t{fill:#1f1f1f}.m{fill:#8a8a8a}.k{fill:#e4e4e2}.tk{fill:#b4b4b0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.m{fill:#9a9a9a}.k{fill:#2c2c2c}.tk{fill:#5a5a5a}}
/* Pixels twinkle in four out-of-phase groups; a finished bar settles to a slow glow. */
.t0,.t1,.t2,.t3{animation:tw ${f.isFinished ? 3.2 : 2.2}s ease-in-out infinite}
.t1{animation-duration:${f.isFinished ? 3.8 : 2.8}s;animation-delay:-.7s}.t2{animation-duration:${f.isFinished ? 4.4 : 1.9}s;animation-delay:-1.3s}.t3{animation-duration:${f.isFinished ? 3.5 : 3.3}s;animation-delay:-.4s}
@keyframes tw{0%,100%{opacity:1}50%{opacity:${f.isFinished ? 0.8 : 0.3}}}
@media (prefers-reduced-motion: reduce){.t0,.t1,.t2,.t3{animation:none}}
</style>
<defs><clipPath id="c"><rect x="0" y="0" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath></defs>
<circle cx="${rtl ? W - 5 : 5}" cy="${H / 2}" r="4" fill="${color}"/>
<text class="t" ${titleAt} y="${H / 2 + 4.5}" font-family="${FONT}" font-size="13" font-weight="500">${xml(title)}</text>
<g transform="translate(${rx(BAR_X, BAR_W)},${y0})">
<rect class="k" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/>
<g clip-path="url(#c)">
<g fill="${color}">${dots.join('')}</g>
<g fill="${color}" opacity="0.45">${faint.join('')}</g>
<g class="tk">${ticks.join('')}</g>
</g>
<rect x="${pillX}" width="${pillW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${color}"/>
<text x="${pillX + pillW / 2}" y="${BAR_H / 2 + 4}" text-anchor="middle"${rtl ? ' direction="rtl"' : ''} font-family="${FONT}" font-size="11" font-weight="600" fill="#ffffff">${xml(text)}</text>
</g>
<text class="m" ${percentAt} font-family="${FONT}" font-size="12.5" font-variant-numeric="tabular-nums">${percent}</text>
${CRAB_CSS}${crab(rx(W - CRAB_W + 1, crabW), 0, 'other', false, isWorking, 0.8, rtl)}
</svg>`
}

const barText = (f: Flow, width: number): string => {
  const filled = Math.round(width * ratio(f))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

// ---------------------------------------------------------------------------
// Agents panel: every subagent of the session, plus the tasks the flow planned.

const TIER_COLOR: Record<string, string> = {
  fable: '#7F77DD',
  heavy: '#D85A30',
  careful: '#BA7517',
  medium: '#378ADD',
  light: '#1D9E75',
  other: '#888780',
}

// What each savvy tier runs on, for planned tasks that have no run yet.
const colorOf = (tier: string): string => TIER_COLOR[tier] ?? '#888780'

const TIER_MODEL: Record<string, [model: string, effort: string]> = {
  fable: ['Fable', 'high'],
  heavy: ['Opus', 'xhigh'],
  careful: ['Opus', 'high'],
  medium: ['Opus', 'medium'],
  light: ['Sonnet', 'low'],
}

// "Opus · xhigh", with the effort word in the panel's language; '' for an unknown tier.
const tierModel = (tier: string): string => {
  const m = TIER_MODEL[tier]
  return m ? `${m[0]} · ${effortWord(m[1])}` : ''
}

// "Opus 5.5 · low" for a run, or just the model when no effort was seen.
const runModel = (a: AgentRun): string => (a.effort ? `${modelName(a.model)} · ${effortWord(a.effort)}` : modelName(a.model))

// USD per million tokens: input, output, cache read, cache write. The first row that
// matches a model id wins, so a release sits above its family.
// The panel shows the engine's own reading of an agent (`$.agent.list()`: cost,
// tokenCount, window), the figures Claude Code's own rows show. These prices are the
// fallback where the engine keeps none, a teammate in a pane of its own: usage gives
// one cache-write count with no split by lifetime, so writes go at the 1-hour rate
// (2x input), an over-estimate for subagents, whose writes are 5-minute.
type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

const PRICES: [RegExp, Price][] = [
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 4]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]

// Haiku 5.5 is priced by prompt length: a request whose prompt (input, cache reads and
// cache writes together) is over 100,000 tokens pays these prices instead.
const HAIKU_LONG_PROMPT = 100_000
const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

// `isRequest` says the usage is one model request, which is what a prompt-length price
// is set by; a turn's sum is priced at the model's ordinary prices.
const costOf = (model: string, u: Usage, isRequest: boolean): number => {
  const prompt = isRequest ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0
  const [i, o, r, w] = priceOf(model, prompt)
  return (
    ((u.input_tokens || 0) * i +
      (u.output_tokens || 0) * o +
      (u.cache_read_input_tokens || 0) * r +
      (u.cache_creation_input_tokens || 0) * w) /
    1e6
  )
}

// Haiku 4.5 and the Claude 3 models have a 200K window; the rest, Haiku 5.5 included, 1M.
const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

// `savvy-careful`, or `savvy-flow:savvy-careful` when the agents ship in a plugin.
const tierOf = (type: string): string => {
  const bare = type.replace(/^[^:]*:/, '')
  const t = bare.replace(/^savvy-/, '').toLowerCase()
  return Object.hasOwn(TIER_COLOR, t) && bare.startsWith('savvy-') ? t : 'other'
}

const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const fmtTokens = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`

const fmtCost = (usd: number): string => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`

const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const elapsed = (a: AgentRun, at: number): number => (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt

type Planned = PlannedTask & { n: number }

const plannedOf = (f: Flow | null, list: AgentRun[]): Planned[] => {
  if (!f || f.isFinished) return []
  const started = new Set(list.map(a => norm(a.description)))
  return (f.tasks ?? []).map((t, i) => ({ ...t, n: i + 1 })).filter(t => !started.has(norm(t.title)))
}

const totals = (list: AgentRun[], at: number) => {
  const cost = list.reduce((s, a) => s + a.costUsd, 0)
  const tokens = list.reduce((s, a) => s + a.tokens, 0)
  const start = Math.min(...list.map(a => a.startedAt))
  const end = Math.max(...list.map(a => a.endedAt ?? Math.max(at, a.startedAt)))
  return { cost, tokens, time: list.length ? end - start : 0 }
}

// --- desktop drawings: each row is one SVG, as the band above the prompt is.

// The pane's backdrop: a dotted grid as tall as the content laid over it; the
// row SVGs are transparent, so it shows through between their marks.
const GRID_STEP = 16
// A Text or Button row on the desktop is about 20px; the grid errs taller.
const LINE_H = 24
// Cells at the end of a desktop agent card that hold its Open button.
const VIEW_CELLS = 8
// Pixels a desktop cell is taken to be when sizing the panel's drawings: a little
// more than the Code tab's code font advances, so the surface only ever scales down.
const CELL_PX = 9
// The engine refuses an Svg taller than 4096px, so a long grid is stacked from
// tiles of at most this height; a multiple of GRID_STEP keeps the dots aligned.
const GRID_TILE = 4096
const gridTiles = (H: number) => Array.from({ length: Math.ceil(H / GRID_TILE) }, (_, i) => Math.min(GRID_TILE, H - i * GRID_TILE))
const gridSvg = (W: number, H: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>.d{fill:#d9d8d4}@media (prefers-color-scheme: dark){.d{fill:#3a3a38}}</style>
<defs><pattern id="g" width="${GRID_STEP}" height="${GRID_STEP}" patternUnits="userSpaceOnUse"><circle class="d" cx="${GRID_STEP / 2}" cy="${GRID_STEP / 2}" r="1"/></pattern></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/>
</svg>`

const PANE_CSS = `<style>
.t{fill:#1f1f1f}.s{fill:#6b6b68}.m{fill:#9a9a96}.k{fill:#ecebe8}.ln{stroke:#e4e4e1}.tile{fill:#f4f3f0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.s{fill:#a8a8a4}.m{fill:#7d7d79}.k{fill:#2c2c2b}.ln{stroke:#333331}.tile{fill:#262625}}
.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}
</style>`

// Pixel Clawd from DockCrab (Clawdy): a 24×18 crab on a 30×28 grid, one costume per tier.
// The body keeps the brand clay; the tier's color lives in the costume's accent.
const CLAY = '#D97757'
const INK = '#1F1E1D'

// `cls` puts a pixel in a named group: `bd` (the default) is the body and its
// costume, `la`/`lb` the leg pairs, anything else a prop with its own motion.
type Fill = (x: number, y: number, w: number, h: number, c: string, cls?: string) => void

const stamp = (f: Fill, x: number, y: number, rows: string[], map: Record<string, string>, cls?: string): void =>
  rows.forEach((row, dy) => [...row].forEach((ch, dx) => map[ch] && f(x + dx, y + dy, 1, 1, map[ch] ?? '', cls)))

// `armCls` lets a raised claw travel with the prop it holds.
const crabBody = (f: Fill, armFront = 0, armCls?: string): void => {
  f(7, 10, 16, 12, CLAY)
  f(3, 14, 4, 4, CLAY)
  f(23, 14 + armFront, 4, 4, CLAY, armCls)
  f(9, 12, 2, 2, INK)
  f(19, 12, 2, 2, INK)
  f(7, 22, 2, 4, CLAY, 'la')
  f(17, 22, 2, 4, CLAY, 'la')
  f(11, 22, 2, 4, CLAY, 'lb')
  f(21, 22, 2, 4, CLAY, 'lb')
}

// The terminal's Clawd, as Claude Code's own logo draws it (▐▛███▜▌ / ▝▜█████▛▘ /
// ▘▘ ▝▝): 18×6 pixels in quadrant blocks, 2×2 a cell, three rows. The eyes are
// notches in the body. Walking swaps the legs and raises the arms. # clay.
const TERM_CRAB: readonly (readonly string[])[] = [
  [
    '...############...',
    '...##.######.##...',
    '.################.',
    '...############...',
    '....#.#....#.#....',
    '..................',
  ],
  [
    '...############...',
    '.#.##.######.##.#.',
    '..##############..',
    '...############...',
    '.....#.#..#.#.....',
    '..................',
  ],
]
// By the cell's filled quarters: top-left 1, top-right 2, bottom-left 4, bottom-right 8.
const QUADRANTS = [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█']
export type CrabCell = { ch: string; fg?: string }

// A running crab scuttles side to side in a box two cells wider than itself:
// one pixel (half a cell) each frame, swapping legs every other frame.
export const CRAB_FRAME_MS = 125
const SWAY_PX = 4
export const CRAB_COLS = (TERM_CRAB[0]![0]!.length + SWAY_PX) / 2
export const CRAB_ROWS = TERM_CRAB[0]!.length / 2
const SWAY = [0, 1, 2, 3, 4, 3, 2, 1]

// `frame` picks the legs, `shift` the pixels from the left; a crab at rest
// stands in the middle.
export const termCrab = (frame: number, shift = SWAY_PX / 2): CrabCell[][] => {
  const px = TERM_CRAB[frame % 2]!
  const on = (x: number, y: number) => px[y]![x - shift] === '#'
  const rows: CrabCell[][] = []
  for (let y = 0; y < px.length; y += 2) {
    const cells: CrabCell[] = []
    for (let x = 0; x < CRAB_COLS * 2; x += 2) {
      const q = (on(x, y) ? 1 : 0) | (on(x + 1, y) ? 2 : 0) | (on(x, y + 1) ? 4 : 0) | (on(x + 1, y + 1) ? 8 : 0)
      cells.push(q === 0 ? { ch: ' ' } : { ch: QUADRANTS[q]!, fg: CLAY })
    }
    rows.push(cells)
  }
  return rows
}

// Where a running agent's crab is at time `t`. Each agent starts at its own
// point of the cycle, so a crowd doesn't march in step.
export const crabTick = (t: number, id: string): number => {
  let phase = 0
  for (const ch of id) phase = (phase * 31 + ch.charCodeAt(0)) % SWAY.length
  return Math.floor(t / CRAB_FRAME_MS) + phase
}
export const crabPose = (t: number, id: string): [frame: number, shift: number] => {
  const tick = crabTick(t, id)
  return [Math.floor(tick / 2), SWAY[tick % SWAY.length]!]
}

// A Raster's `cells`: base64 of [codePoint, fg, bg] u32 triplets, row-major.
const TERM_DEFAULT = 0x01000000
export const rasterCells = (rows: CrabCell[][]): string => {
  const words = new Uint32Array(rows.length * rows[0]!.length * 3)
  let i = 0
  for (const row of rows) {
    for (const c of row) {
      words[i++] = c.ch.codePointAt(0)!
      words[i++] = c.fg ? parseInt(c.fg.slice(1), 16) : TERM_DEFAULT
      words[i++] = TERM_DEFAULT
    }
  }
  // toBase64 is the runtime's (ES2026); the bundled lib doesn't declare it yet.
  return (new Uint8Array(words.buffer) as Uint8Array & { toBase64(): string }).toBase64()
}

export const crabKey = (id: string) => `crab-${id}`

// Pure CSS, run by the compositor: no redraws. Periods divide one second, so the
// once-a-second redraw of a running row restarts them in phase. Every crab walks;
// each costume adds its prop's own motion on top.
const CRAB_CSS = `<style>
.run .la{animation:st .5s steps(1) infinite}.run .lb{animation:st .5s steps(1) infinite -.25s}
.run .bd{animation:bob .5s steps(1) infinite -.125s}
.run g{transform-box:fill-box}
@keyframes st{50%{transform:translateY(-1px)}}@keyframes bob{50%{transform:translateY(1px)}}
.c-fable.run{animation:float 1s ease-in-out infinite}
.c-fable.run .la,.c-fable.run .lb,.c-fable.run .bd{animation:none}
.c-fable.run .ant{animation:blink 1s steps(1) infinite}
.c-fable.run .star{animation:blink .5s steps(1) infinite -.25s}
@keyframes float{50%{transform:translateY(-2px)}}@keyframes blink{50%{opacity:.15}}
.c-heavy.run .it{animation:scan 1s steps(1) infinite}
.c-heavy.run .gl{animation:blink 1s steps(1) infinite -.5s}
@keyframes scan{25%{transform:translate(-1px,1px)}50%{transform:translate(-2px,2px)}75%{transform:translate(-1px,1px)}}
.c-careful.run .it{transform-origin:100% 100%;animation:twist .5s ease-in-out infinite}
@keyframes twist{50%{transform:rotate(-35deg)}}
.c-medium.run .pan{transform-origin:0 50%;animation:tilt 1s ease-in-out infinite}
.c-medium.run .egg{animation:flip 1s ease-in-out infinite}
@keyframes tilt{20%,40%{transform:rotate(-12deg)}}@keyframes flip{30%{transform:translateY(-5px) scaleY(-1)}60%{transform:translateY(0)}}
.c-light.run .la{animation-duration:.25s}.c-light.run .lb{animation-duration:.25s;animation-delay:-.125s}
.c-light.run .flag{transform-origin:0 50%;animation:wave .25s steps(1) infinite}
@keyframes wave{50%{transform:skewY(-12deg) scaleX(.85)}}
.c-explore.run .it{transform-origin:50% 100%;animation:fence .5s ease-in-out infinite}
@keyframes fence{50%{transform:rotate(25deg)}}
@media (prefers-reduced-motion: reduce){.run,.run g{animation:none!important}}
</style>`

const COSTUMES: Record<string, (f: Fill, t: string) => void> = {
  // Fable: astronaut in a glass dome; floats instead of walking, the antenna and the star blink.
  fable: (f, t) => {
    crabBody(f)
    f(6, 7, 18, 1, '#E6E8EE'); f(5, 8, 1, 14, '#E6E8EE'); f(24, 8, 1, 14, '#E6E8EE'); f(6, 22, 18, 1, '#C9CCD2')
    f(6, 8, 18, 14, 'rgba(169,214,245,.32)'); f(8, 9, 2, 1, '#fff'); f(8, 10, 1, 2, '#fff')
    f(14, 4, 2, 3, '#C9CCD2'); f(14, 2, 2, 2, t, 'ant'); f(13, 18, 4, 2, t)
    f(27, 3, 1, 3, '#F5C542', 'star'); f(26, 4, 3, 1, '#F5C542', 'star')
  },
  // Heavy: detective with a deerstalker; the magnifier sweeps and glints.
  heavy: (f, t) => {
    crabBody(f, -4, 'it')
    stamp(f, 6, 3, ['......bbbbbb......', '....bbcbbcbbbb....', '...bbbbbbbbbbbb...', '..bcbbcbbcbbcbbb..', '.bbbbbbbbbbbbbbbb.', 'dddddddddddddddddd'], { b: '#7A4A26', c: '#A0703F', d: '#5A3519' })
    f(6, 9, 18, 1, t)
    stamp(f, 23, 1, ['.kkk.', 'k...k', 'k...k', 'k...k', '.kkk.'], { k: '#3A3A3C' }, 'it')
    f(24, 2, 3, 3, 'rgba(169,214,245,.7)', 'it'); f(25, 6, 1, 4, '#7A4A26', 'it'); f(24, 2, 1, 1, '#fff', 'gl')
  },
  // Careful: engineer in a hard hat; the wrench turns a bolt.
  careful: (f, t) => {
    crabBody(f)
    stamp(f, 6, 4, ['.....yyyyyyyy.....', '...yyyyyhhyyyyy...', '..yyyyyyhhyyyyyy..', '..yyyyyyhhyyyyyy..', '.yyyyyyyhhyyyyyyy.', 'dddddddddddddddddd'], { y: '#F5C542', h: '#FBE08A', d: '#C99A1E' })
    f(13, 5, 4, 2, t)
    stamp(f, 0, 10, ['.s.s', 'sss.', '.s..', '.s..'], { s: '#8E929A' }, 'it')
  },
  // Medium: chef, the toque traced from DockCrab's Sprites.chefHat; tosses the omelette.
  medium: (f, t) => {
    crabBody(f, -4, 'pan')
    stamp(f, 6, 0, ['........lll.......', '.......lllll......', '.wwwwgwwwwwwgwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwgwwwwwggwwwww', '.wwwwgwwwwwggwwwww', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.'], { w: '#F4F3EE', l: '#F7F6F2', g: '#D2D1C8', b: t, d: '#B45F43' })
    f(22, 8, 7, 2, '#4A4A48', 'pan'); f(26, 10, 1, 1, '#4A4A48', 'pan'); f(24, 7, 3, 1, '#F5B731', 'egg')
  },
  // Light: racer in a helmet; runs at double pace, the checkered flag flutters.
  light: (f, t) => {
    crabBody(f, -4)
    stamp(f, 6, 5, ['....rrrrrrrrrr....', '..rrrrrrwwrrrrrr..', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.kkkkkkkkkkkkkkkkr'], { r: t, w: '#F8F6F1', k: INK })
    f(25, 1, 1, 9, '#8E929A')
    stamp(f, 26, 1, ['wkwk', 'kwkw', 'wkwk'], { w: '#F8F6F1', k: INK }, 'flag')
  },
  // Explore: pirate scouting the code; the cutlass fences.
  explore: f => {
    crabBody(f)
    stamp(f, 5, 3, ['.kk..............kk.', '.kkk....kkkk....kkk.', '..kkkkkkkwwkkkkkkk..', '..kkkkkkkkkkkkkkkk..', '.gggggggggggggggggg.'], { k: '#55514C', w: '#F8F6F1', g: '#F5C542' })
    f(7, 11, 11, 1, INK); f(18, 11, 4, 3, INK)
    f(27, 6, 1, 9, '#C9CCD2', 'it'); f(26, 15, 3, 1, '#7A4A26', 'it')
  },
  other: f => crabBody(f),
}

const costumeOf = (type: string): string => (type === 'Explore' ? 'explore' : tierOf(type))

// The terminal's pixel crabs: the desktop's costumes as PNG frames, made once
// each (`still` for a crab at rest) and kept, so a blit only names one again.
const spriteCache = new Map<string, string>()
export const crabSprite = (costume: string, frame: number | null): string => {
  const k = `${costume}:${frame === null ? 'still' : frame % SPRITE_FRAMES}`
  let png = spriteCache.get(k)
  if (png === undefined) {
    const draw = COSTUMES[costume] ?? COSTUMES.other!
    const bytes = spritePng(spritePixels(costume, f => draw(f, colorOf(costume)), frame))
    png = (bytes as Uint8Array & { toBase64(): string }).toBase64()
    spriteCache.set(k, png)
  }
  return png
}

// How the terminal draws crabs: `pixels` (sprites, where the terminal shows
// images) or `cells` (Clawd in quadrant blocks). `auto` picks pixels in kitty
// and Ghostty, or where Claude Code is told to send images, and falls back to
// cells for the session if the terminal turns a sprite away.
type CrabStyle = 'auto' | 'pixels' | 'cells'
let crabStyle: CrabStyle = 'auto'
let canDrawPixels = false
let isPixelsRefused = false
const usesPixels = (): boolean => crabStyle === 'pixels' || (crabStyle === 'auto' && canDrawPixels && !isPixelsRefused)

// A run the spawn answered without an agentId (a named teammate's, which comes
// back with its team address) is matched to its loop's agentId through the
// engine's list the first time that id is seen. Ids of agents that are no
// teammate are remembered, so each such agent is looked up once; a teammate's
// is not, as its first steps can come before its spawn has written the row.
const unknownIds = new Set<string>()
// A loop seen with an agentId the panel has no row for. A named teammate is
// matched to the row its spawn left; any other agent the engine lists gets a row
// of its own: a forked skill (`/code-review`, say) raises no `agent.spawn`.
// Answers whether it added a row.
async function adopt($: EngineInterface, agentId: string): Promise<boolean> {
  if (unknownIds.has(agentId)) return false
  const list = await read($, agents)
  if (list.some(a => a.agentId === agentId)) return false
  const info = await $.agent
    .list()
    .then(xs => xs.find(x => x.id === agentId))
    .catch(() => undefined)
  if (!info) return false
  const teammateId = info.teammateId
  if (teammateId && list.some(a => a.agentId === undefined && a.teammateId === teammateId)) {
    await update($, agents, l => l.map(a => (a.agentId === undefined && a.teammateId === teammateId ? { ...a, agentId } : a)))
    return false
  }
  unknownIds.add(agentId)
  const model = info.model ?? ''
  const description = info.description || info.label.split('\n')[0] || info.type
  await update($, agents, l => {
    if (l.some(a => a.agentId === agentId)) return l
    const run: AgentRun = {
      id: agentId,
      agentId,
      ...(teammateId ? { teammateId } : {}),
      type: info.type,
      description,
      model,
      ...(typeof info.effort === 'string' ? { effort: info.effort } : {}),
      status: 'running',
      startedAt: info.startTime || 0,
      contextTokens: 0,
      contextMax: info.contextWindowSize ?? windowOf(model),
      tokens: 0,
      costUsd: 0,
      steps: 0,
      round: 1 + l.filter(a => norm(a.description) === norm(description) && description).length,
    }
    return [...l, run].slice(-200)
  })
  return true
}

// The engine's reading of one agent, as Claude Code's own agent rows show it;
// undefined once the engine has dropped it, or where it lists none.
const engineReading = ($: EngineInterface, agentId: string) =>
  $.agent
    .list()
    .then(xs => xs.find(x => x.id === agentId))
    .catch(() => undefined)

const detectPixels = async ($: EngineInterface): Promise<boolean> => {
  if ((await $.env.get('CLAUDE_CODE_FORCE_TERMINAL_IMAGES')) === '1') return true
  if (await $.env.get('KITTY_WINDOW_ID')) return true
  const term = (await $.env.get('TERM')) ?? ''
  const program = ((await $.env.get('TERM_PROGRAM')) ?? '').toLowerCase()
  return /kitty|ghostty/.test(term) || program === 'ghostty'
}

const CRAB_SCALE = 1.1

// Body and props nest inside `bd` so a prop rides the bob and adds its own motion;
// legs stay outside it and step on their own. `mirror` flips the crab inside its
// own box (x .. x + CRAB_BOX * scale) so it faces left.
const crab = (x: number, y: number, costume: string, dim = false, isWalking = false, scale = CRAB_SCALE, mirror = false): string => {
  const groups = new Map<string, string[]>([['bd', []]])
  const f: Fill = (cx, cy, w, h, c, cls = 'bd') => {
    if (!groups.has(cls)) groups.set(cls, [])
    groups.get(cls)?.push(`<rect x="${cx}" y="${cy}" width="${w}" height="${h}" fill="${c}"/>`)
  }
  const draw = COSTUMES[costume] ?? ((g: Fill) => crabBody(g))
  draw(f, colorOf(costume))
  const group = (cls: string) => `<g class="${cls}">${(groups.get(cls) ?? []).join('')}</g>`
  const props = [...groups.keys()].filter(k => k !== 'bd' && k !== 'la' && k !== 'lb')
  const body = `<g class="bd">${(groups.get('bd') ?? []).join('')}${props.map(group).join('')}</g>`
  const place = mirror ? `translate(${x + CRAB_BOX * scale},${y}) scale(${-scale},${scale})` : `translate(${x},${y}) scale(${scale})`
  return `<g transform="${place}" opacity="${dim ? 0.45 : 1}" shape-rendering="crispEdges"><g class="c-${costume}${isWalking ? ' run' : ''}">${body}${group('la')}${group('lb')}</g></g>`
}

const statusMark = (x: number, y: number, status: string, color: string): string => {
  if (status === 'running') return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
  if (status === 'done') return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#3B9C5F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  if (status === 'failed') return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#D0453F" stroke-width="1.8" stroke-linecap="round"/>`
  return `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="#9a9a96" stroke-width="1.4"/><path d="M${x} ${y - 2.5}v2.8l1.8 1.2" fill="none" stroke="#9a9a96" stroke-width="1.4" stroke-linecap="round"/>`
}

// Panel rows are laid out left to right; in Hebrew each box mirrors across the
// row (`mx`) and text hugs the mirrored side. `words` text may hold Hebrew and
// takes `direction="rtl"` (whose `start` is the right edge); numbers stay
// left to right so "≈$0.25" keeps its order.
const mx = (W: number, x: number, w = 0): number => (isRtl() ? W - x - w : x)

// Text that starts at x: left-aligned, or right-aligned at the mirrored x.
const startText = (W: number, x: number, y: number, words = true): string =>
  !isRtl()
    ? `x="${x}" y="${y}"`
    : `x="${W - x}" y="${y}"${words ? ' direction="rtl" text-anchor="start"' : ' text-anchor="end"'}`

// Text that ends at x: right-aligned, or left-aligned at the mirrored x.
const endText = (W: number, x: number, y: number, words = false): string =>
  !isRtl() ? `x="${x}" y="${y}" text-anchor="end"` : `x="${W - x}" y="${y}"${words ? ' direction="rtl" text-anchor="end"' : ''}`

const crabWidth = (scale: number): number => Math.round(CRAB_BOX * scale * 100) / 100

// A panel crab at x in a row of width W: on the mirrored side and facing left in Hebrew.
const rowCrab = (W: number, x: number, y: number, costume: string, dim = false, isWalking = false): string =>
  crab(mx(W, x, crabWidth(CRAB_SCALE)), y, costume, dim, isWalking, CRAB_SCALE, isRtl())

const svg = (W: number, H: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${PANE_CSS}${CRAB_CSS}${body}</svg>`

// The pane's own title already says "Agents": the header names the flow, if any.
const headerSvg = (W: number, title: string, t: ReturnType<typeof totals>): string => {
  const s = tr()
  const gap = 6
  const tw = (W - gap * 2) / 3
  const top = title ? 30 : 0
  const tile = (i: number, k: string, v: string) =>
    `<rect class="tile" x="${mx(W, i * (tw + gap), tw)}" y="${top}" width="${tw}" height="46" rx="8"/>
<text class="s" ${startText(W, i * (tw + gap) + 9, top + 18)} font-family="${FONT}" font-size="13">${k}</text>
<text class="t" ${startText(W, i * (tw + gap) + 9, top + 38, false)} font-family="${FONT}" font-size="16.5" font-weight="600" font-variant-numeric="tabular-nums">${v}</text>`
  return svg(
    W,
    headerHeight(title),
    `${title ? `<text class="t" ${startText(W, 0, 16)} font-family="${FONT}" font-size="15" font-weight="600">${xml(fitText(title, 15, W))}</text>` : ''}
${tile(0, s.cost, '≈' + fmtCost(t.cost))}${tile(1, s.tokens, fmtTokens(t.tokens))}${tile(2, s.time, fmtTime(t.time))}`,
  )
}

const headerHeight = (title: string): number => (title ? 80 : 50)

// The task's own progress when the worker reports steps; a finished run is full.
const ctxOf = (a: AgentRun): number => (a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)

// The worker's own step report, `3/5 · writing tests`; '' when it reports none.
const stepsOf = (a: AgentRun): string => (a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' · ' + a.stepNote : ''}` : '')

// A desktop card: name, tier and model, then the step report on a line of its
// own when the worker sends one (beside the stats it had no room and was
// dropped), then the stats.
const agentHeight = (a: AgentRun): number => (stepsOf(a) ? 90 : 74)

// `reserve` leaves that many pixels blank at the row's end, under the Open button.
const agentSvg = (W: number, a: AgentRun, at: number, reserve = 0): string => {
  const s = tr()
  const tier = tierOf(a.type)
  const color = colorOf(tier)
  const ctx = ctxOf(a)
  const textW = W - 42 - 22 - reserve
  const meta = [runModel(a)]
  if (a.round > 1) meta.push(`${s.round} ${a.round}`)
  if (a.status === 'failed') meta.push(s.failed)
  const stats = `${s.ctx} ${ctx}% · ${fmtTokens(a.contextTokens)}  ≈${fmtCost(a.costUsd)}  ${fmtTime(elapsed(a, at))}`
  const steps = stepsOf(a)
  const H = agentHeight(a)
  return svg(
    W,
    H,
    `${rowCrab(W, 0, 16, costumeOf(a.type), false, a.status === 'running')}
<text class="t" ${startText(W, 42, 19)} font-family="${FONT}" font-size="14.5" font-weight="600">${xml(fitText(a.description || a.type, 14.5, textW))}</text>
<text ${startText(W, 42, 38)} font-family="${FONT}" font-size="13"><tspan fill="${color}">${xml(tier === 'other' ? a.type : tierWord(tier))}</tspan><tspan class="s">  ${xml(meta.join('  ·  '))}</tspan></text>
${steps ? `<text ${startText(W, 42, 56)} font-family="${FONT}" font-size="13" font-variant-numeric="tabular-nums" fill="${color}">${xml(fitText(steps, 13, textW))}</text>` : ''}
<text class="s" ${endText(W, 42 + textW, steps ? 73 : 56, true)} font-family="${FONT}" font-size="13" font-variant-numeric="tabular-nums">${stats}</text>
${statusMark(mx(W, W - 8 - reserve), 17, a.status, color)}
<line class="ln" x1="0" y1="${H - 0.5}" x2="${W}" y2="${H - 0.5}"/>`,
  )
}

const PLANNED_H = 52

const plannedSvg = (W: number, p: Planned): string => {
  const tier = p.tier in TIER_COLOR ? p.tier : 'other'
  const color = colorOf(tier)
  const textW = W - 42 - 22
  const meta = [tierModel(tier)]
  if (p.after.length) meta.push(`${tr().after} ${p.after.join(', ')}`)
  return svg(
    W,
    PLANNED_H,
    `${rowCrab(W, 0, 8, tier, true)}
<text class="s" ${startText(W, 42, 19)} font-family="${FONT}" font-size="14.5" font-weight="600">${xml(fitText(`${p.n}. ${p.title}`, 14.5, textW))}</text>
<text ${startText(W, 42, 38)} font-family="${FONT}" font-size="13"><tspan fill="${color}">${xml(tierWord(tier))}</tspan><tspan class="m">  ${xml(meta.filter(Boolean).join('  ·  '))}</tspan></text>
${statusMark(mx(W, W - 8), 17, 'planned', color)}
<line class="ln" x1="0" y1="${PLANNED_H - 0.5}" x2="${W}" y2="${PLANNED_H - 0.5}"/>`,
  )
}

const compactSvg = (W: number, list: AgentRun[], planned: Planned[], t: ReturnType<typeof totals>): string => {
  const icons = [
    ...list.filter(a => a.status === 'running').map(a => ({ k: costumeOf(a.type), c: colorOf(tierOf(a.type)), s: 'running', dim: false })),
    ...list.filter(a => a.status !== 'running').map(a => ({ k: costumeOf(a.type), c: colorOf(tierOf(a.type)), s: a.status, dim: false })),
    ...planned.map(p => ({ k: p.tier in TIER_COLOR ? p.tier : 'other', c: colorOf(p.tier), s: 'planned', dim: true })),
  ]
  const fit = Math.max(1, Math.floor((W - 150) / 36))
  const shown = icons.slice(0, fit)
  const more = icons.length - shown.length
  const body = shown
    .map((ic, i) => rowCrab(W, i * 36, 0, ic.k, ic.dim, ic.s === 'running') + (ic.s === 'running' ? `<circle class="live" cx="${mx(W, i * 36 + 32)}" cy="4" r="3" fill="${ic.c}"/>` : ''))
    .join('')
  const x = shown.length * 36 + (more ? 4 : 0)
  return svg(
    W,
    32,
    `${body}${more ? `<text class="s" ${startText(W, x, 21, false)} font-family="${FONT}" font-size="12">+${more}</text>` : ''}
<text class="s" ${endText(W, W, 21)} font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">≈${fmtCost(t.cost)} · ${fmtTokens(t.tokens)} · ${fmtTime(t.time)}</text>`,
  )
}

// --- terminal drawing: the same rows in text.

const STATUS_GLYPH: Record<string, string> = { running: '●', done: '✓', failed: '✗', planned: '◷' }

// Opens the agents pane, or closes it when it is up; true when it ends up open.
// `/agents-info demo`: made-up agents in every state and tier, and a flow with
// planned tasks when none runs, to see the panel and band without real work.
// Their ids start with `demo-`. No engine agent backs them, but all but one get an
// Open button, as real agents do, so the demo shows the real layout; pressing one
// says it is a demo. Agent 5 stands for one the engine has dropped: no button.
const DEMO = 'demo-'
const DEMO_FLOW = 'Demo: ship the search page'

const demoRuns = (at: number): AgentRun[] => {
  const run = (n: number, type: string, description: string, model: string, status: AgentRun['status'], agoS: number, tookS: number, ctx: number, cost: number, step?: [number, number, string]): AgentRun => ({
    id: DEMO + n,
    ...(n === 5 ? {} : { agentId: DEMO + n }),
    type,
    description,
    model,
    effort: 'medium',
    status,
    startedAt: at - agoS * 1000,
    ...(status === 'running' ? {} : { endedAt: at - (agoS - tookS) * 1000 }),
    contextTokens: ctx,
    contextMax: 200_000,
    tokens: ctx * 3,
    costUsd: cost,
    steps: 12,
    round: n === 4 ? 2 : 1,
    ...(step ? { stepDone: step[0], stepTotal: step[1], stepNote: step[2] } : {}),
  })
  return [
    run(1, 'savvy-fable', 'Design the ranking model', 'claude-fable-5-2', 'running', 340, 0, 92_000, 1.84, [3, 6, 'scoring recency']),
    run(2, 'savvy-medium', 'Build the search endpoint', 'claude-sonnet-5-5', 'running', 190, 0, 48_000, 0.41, [2, 5, 'writing tests']),
    run(3, 'Explore', 'Find the old query parser', 'claude-haiku-5-5', 'running', 45, 0, 21_000, 0.04),
    run(4, 'savvy-heavy', 'Migrate the index schema', 'claude-opus-5-5', 'done', 900, 610, 131_000, 2.37, [4, 4, 'done']),
    run(5, 'savvy-light', 'Rename the search flags', 'claude-sonnet-5-5', 'done', 700, 95, 15_000, 0.03, [2, 2, 'done']),
    run(6, 'savvy-careful', 'Audit the query escaping', 'claude-opus-5-5', 'failed', 500, 260, 64_000, 0.88, [1, 3, 'stopped']),
  ]
}

const demoFlow = (): Flow => ({
  title: DEMO_FLOW,
  total: 8,
  done: 3,
  running: 3,
  phase: 'delegate',
  isFinished: false,
  tasks: [
    { title: 'Design the ranking model', tier: 'fable', after: [] },
    { title: 'Build the search endpoint', tier: 'medium', after: [1] },
    { title: 'Migrate the index schema', tier: 'heavy', after: [] },
    { title: 'Rename the search flags', tier: 'light', after: [] },
    { title: 'Audit the query escaping', tier: 'careful', after: [2] },
    { title: 'Wire the search box', tier: 'medium', after: [2] },
    { title: 'Write the release notes', tier: 'light', after: [6] },
  ],
})

async function demo($: EngineInterface, isOn: boolean): Promise<string> {
  const at = await $.clock.now()
  await update($, agents, list => [...list.filter(a => !a.id.startsWith(DEMO)), ...(isOn ? demoRuns(at) : [])])
  const f = await read($, flow)
  if (isOn && f === null) await update($, flow, () => demoFlow())
  if (!isOn && f?.title === DEMO_FLOW) await update($, flow, () => null)
  if (!isOn) return 'Demo agents removed.'
  await update($, now, () => at)
  await $.ui.open({ id: PANE, title: tr().pane })
  await update($, paneOpen, () => true)
  return 'Demo agents added. `/agents-info demo off` removes them.'
}

async function togglePane($: EngineInterface): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    await update($, paneOpen, () => false)
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open({ id: PANE, title: tr().pane })
  await update($, paneOpen, () => true)
  return true
}

async function autoOpen($: EngineInterface, key: string): Promise<void> {
  const p = await read($, panel)
  if (p.autoOpenedFor === key) return
  await update($, panel, prev => ({ ...prev, autoOpenedFor: key }))
  void $.ui.open({ id: PANE, title: tr().pane })
}

export const register: Register = (on, options) => {
  // `terminalSteps: off`: the terminal draws no step or task counts, and a session
  // started there does not offer Claude the step tool or ask workers to use it.
  const hidesSteps = (surface: string | null | undefined): boolean => surface === 'terminal' && options.terminalSteps === 'off'
  let hasStepTool = true

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    hasStepTool = !hidesSteps(e.surface)
    lang = await detectLang($, options.language)
    const style = String(options.terminalCrabs ?? 'auto')
    crabStyle = style === 'pixels' || style === 'cells' ? style : 'auto'
    canDrawPixels = await detectPixels($)
    await $.tool.register({
      name: 'progress',
      description:
        'Report /savvy-flow progress to the progress bar above the prompt and the agents panel. ' +
        'Call it after presenting the plan (title, total, tasks, phase "delegate"), each time a task is accepted (done), ' +
        'when switching phase or re-planning (tasks), and once at the end with finished: true. Fields left out keep their previous value. ' +
        'For the main session only: a call from a subagent is ignored (workers report with `step`).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short name of the overall task, a few words.' },
          total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
          done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
          phase: { type: 'string', enum: [...PHASES] },
          finished: { type: 'boolean', description: 'True once the flow is closed.' },
          tasks: {
            type: 'array',
            description:
              'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the panel can match runs to tasks.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
                tier: { type: 'string', enum: [...TIERS] },
                after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
              },
              required: ['title', 'tier'],
            },
          },
        },
      },
    })
    if (hasStepTool) await $.tool.register({
      name: 'step',
      description:
        'Report progress on your own task: a subagent\'s shows on its card in the agents panel, the main session\'s in the bar above the prompt ' +
        '(the main session: only when no task-list tool such as TodoWrite or TaskCreate is offered and no /savvy-flow runs; use those when they are). ' +
        'Right after reading the brief, call it with `total` (your plan in 3-8 steps) and `done: 0`; ' +
        'call it again as each step finishes, and once more right before your final report with `done` equal to `total` when the task is done. ' +
        'Cheap and silent: it only draws a bar.',
      inputSchema: {
        type: 'object',
        properties: {
          done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
          total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
          note: { type: 'string', description: 'The step in progress, a few words.' },
        },
        required: ['done'],
      },
      // In every agent's tool list, not behind ToolSearch: workers do not go looking for it.
      isDeferred: false,
    })
    await $.command.register({
      name: 'agents-info',
      description: 'Show or hide the panel of subagents: running, finished and planned, with model, context, cost and time',
      argumentHint: '[open | demo | demo off]',
    })
    // A pane kept up across a reload is still the engine's; match the button's label to it.
    const isUp = await $.ui
      .panes()
      .then(panes => panes.some(pane => pane.id === PANE))
      .catch(() => false)
    await update($, paneOpen, () => isUp)

    // Ticks the running agents' clocks; quiet when nothing runs.
    $.clock.every(1000, () => {
      void (async () => {
        const list = await read($, agents)
        if (!list.some(a => a.status === 'running')) return
        const at = await $.clock.now()
        await update($, now, () => at)
      })()
    })

    // Walks the running agents' crabs between those redraws: each frame repaints
    // only the crab's cells. Quiet while the panel is closed or nothing runs; a
    // panel drawing no crab (narrow, compact, not the terminal) refuses the blit.
    $.clock.every(CRAB_FRAME_MS, () => {
      void (async () => {
        if (!(await read($, paneOpen))) return
        const running = (await read($, agents)).filter(a => a.status === 'running')
        if (running.length === 0) return
        const t = await $.clock.now()
        const isPixels = usesPixels()
        for (const a of running) {
          const key = crabKey(a.id)
          if (!isPixels) {
            void $.ui.blit({ requestId: PANE, key, cells: rasterCells(termCrab(...crabPose(t, a.id))) }).catch(() => {})
            continue
          }
          void $.ui
            .blit({ requestId: PANE, key, source: { png: crabSprite(costumeOf(a.type), crabTick(t, a.id)) } })
            .then(r => {
              // The terminal draws the alt instead: switch this session to cells.
              if (crabStyle === 'auto' && r.deny && /alt/i.test(r.deny) && !isPixelsRefused) {
                isPixelsRefused = true
                $.ui.invalidate('ui.render')
              }
            })
            .catch(() => {})
        }
      })()
    })
    return started
  })

  // Keep the footer button's label in step however the pane opens or closes:
  // the command, the band's crew button, an auto-open, or the pane's own close mark.
  on('ui.open', { id: PANE }, async ($, e, next) => {
    const opened = await next(e)
    await update($, paneOpen, () => true)
    return opened
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    await update($, paneOpen, () => false)
    return closed
  })

  // A button at the right of the prompt footer that opens and closes the agents
  // pane, as /agents-info does. The footer takes no keyboard focus: it is pressed
  // with the mouse.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const { Box, Button } = $.ui.resolve(e)
    const isUp = await read($, paneOpen)
    return (
      <Box flexDirection="row" gap={1}>
        {await next(e)}
        <Button key="savvy-agents-toggle" label={isUp ? tr().hide : tr().show} onPress={() => togglePane($)} />
      </Box>
    )
  })

  on('command.run', { command: 'agents-info' }, async ($, e) => {
    // `/agents-info open` opens the panel, or brings it forward from behind another tab, without toggling it.
    const args = (e.args ?? '').trim().split(/\s+/)
    if (args[0] === 'demo') return { text: await demo($, args[1] !== 'off') }
    if (args[0] === 'open') {
      const at = await $.clock.now()
      await update($, now, () => at)
      await $.ui.open({ id: PANE, title: tr().pane })
      return { text: tr().opened }
    }
    const isOpen = await togglePane($)
    return { text: isOpen ? tr().opened : tr().closed }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The flow is the main session's: a call from a worker's loop carries its agentId
    // and changes nothing, or any subagent could rename, finish or reset the flow.
    if (e.agentId) return { result: 'ignored: only the main session reports the flow' }
    const input = e as unknown as ProgressInput
    const prev = await read($, flow)
    if (isNewFlow(prev, input) && input.title !== undefined) {
      // A new flow starts with a clean list; agents still running stay.
      await update($, agents, list => list.filter(a => a.status === 'running'))
    }
    const next = await update($, flow, p => merge(p, input))
    if (next && input.tasks?.length) await autoOpen($, next.title)
    return { result: `ok: ${label(next ?? blank())}` }
  })

  // A worker's own progress: the call runs in the worker's loop, so agentId names it.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = e as unknown as { done?: number; total?: number; note?: string }
    const agentId = e.agentId
    // The main session's report draws the bar above the prompt, unless a flow or
    // Claude Code's own task list already holds it.
    if (!agentId) {
      if ((await read($, flow)) !== null) return { result: 'ignored: the /savvy-flow bar is showing; report with progress' }
      if (taskMode === 'off') return { result: 'ignored: the task bar is off (taskList: off)' }
      // Cast: TypeScript doesn't see the callback's assignment and narrows a plain `null` to never.
      let shown = null as TaskMirror | null
      await update($, taskList, m => (shown = applyStepCall(m, input)) ?? m)
      const f = shown && taskFlow(shown, '')
      return { result: f ? `ok: ${f.done}/${f.total}` : 'ignored: the task list is open; keep it up to date instead' }
    }
    await adopt($, agentId)
    let matched = false
    await update($, agents, list =>
      list.map(a => {
        if (a.agentId !== agentId) return a
        matched = true
        const total = Math.max(0, Math.round(input.total ?? a.stepTotal ?? 0))
        const done = Math.max(0, Math.round(input.done ?? a.stepDone ?? 0))
        return { ...a, stepTotal: total, stepDone: total ? Math.min(total, done) : done, stepNote: input.note?.trim() || undefined }
      }),
    )
    return { result: matched ? 'ok' : `ignored: no panel row for agent ${agentId}` }
  })

  // Safety net: a worker launch starts the flow even if the orchestrator forgets to
  // report. How many run is counted from the agent list as the band draws: the Agent
  // call returns as a background worker starts, so a count kept around the call fell
  // back to 0 while the worker still ran.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (!isWorker(String(e.subagent_type ?? ''))) return next(e)
    await update($, flow, prev => {
      const base = prev && !prev.isFinished ? { ...blank(), ...prev } : blank()
      return { ...base, phase: base.phase === 'plan' ? 'delegate' : base.phase }
    })
    return next(e)
  })

  // Claude Code's own task list, mirrored for the band; the main session's latest
  // tool call as its activity; and, when the list goes stale, one reminder riding
  // on a tool result. A subagent's task calls write the same list, so they count.
  const taskMode = String(options.taskList ?? 'nudge')
  on('tool.call', async ($, e, next) => {
    if (taskMode === 'off') return next(e)
    const call = e as unknown as Record<string, unknown> & { tool: string }
    const isMain = !e.agentId
    const isTaskTool = TASK_TOOLS.has(e.tool)
    // A step report is the bar's own input, not something Claude is doing.
    if (e.tool === STEP_TOOL) return next(e)
    if (isMain && !isTaskTool) await update($, activity, () => activityOf(call))

    const r = await next(e)
    if (r.deny !== undefined) return r
    if (isTaskTool) {
      if (!r.isError) await update($, taskList, m => applyTaskCall(m, call, r.result))
      return r
    }
    if (!isMain || taskMode !== 'nudge') return r

    let kind: 'task' | 'todo' | null = null
    await update($, taskList, m => {
      if (!isOpen(m) || m.kind === 'plan' || m.kind === 'step') return m.sinceUpdate ? { ...m, sinceUpdate: 0 } : m
      const count = m.sinceUpdate + 1
      if (count < NUDGE_AFTER) return { ...m, sinceUpdate: count }
      kind = m.kind
      return { ...m, sinceUpdate: 0 }
    })
    return kind ? { ...r, context: [...(r.context ?? []), nudgeText(kind)] } : r
  })

  // A list finished in the last turn has been seen: the next prompt clears it.
  on('prompt.submit', async ($, e, next) => {
    const m = await read($, taskList)
    if (m.items.length && !isOpen(m)) await update($, taskList, prev => ({ ...prev, items: [], sinceUpdate: 0 }))
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const isUnbriefed = hasStepTool && isWorker(e.subagentType) && !e.prompt.includes(STEP_TOOL)
    const started = await next(isUnbriefed ? { ...e, prompt: e.prompt + STEP_BRIEF } : e)
    if (started.deny !== undefined) return started

    const at = await $.clock.now()
    await update($, agents, list => {
      const round = 1 + list.filter(a => norm(a.description) === norm(e.description) && e.description).length
      const run: AgentRun = {
        id: started.agentId ?? started.teammateId ?? e.tool_use_id,
        agentId: started.agentId,
        ...(started.teammateId ? { teammateId: started.teammateId } : {}),
        type: e.subagentType,
        description: e.description,
        model: started.model,
        status: 'running',
        startedAt: at,
        contextTokens: 0,
        contextMax: windowOf(started.model),
        tokens: 0,
        costUsd: 0,
        steps: 0,
        round,
      }
      return [...list.filter(a => a.id !== run.id), run].slice(-200)
    })
    await update($, now, () => at)
    if (isWorker(e.subagentType)) {
      const f = await read($, flow)
      await autoOpen($, f && !f.isFinished ? f.title : 'savvy-flow')
    } else if (options.autoOpen === 'any') {
      await autoOpen($, 'any-agent')
    }
    return started
  })

  // Each model request of a subagent: live context, tokens and cost.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const agentId = e.agentId
    const usage = result.usage
    if (!agentId || !usage) return result

    if ((await adopt($, agentId)) && options.autoOpen === 'any') await autoOpen($, 'any-agent')
    const model = usage.model || e.model
    const info = await engineReading($, agentId)
    await update($, agents, list =>
      list.map((a): AgentRun =>
        a.agentId !== agentId
          ? a
          : {
              ...a,
              model,
              effort: typeof e.effort === 'string' ? e.effort : a.effort,
              status: 'running',
              endedAt: undefined,
              contextTokens:
                info?.tokenCount ||
                (usage.input_tokens || 0) +
                  (usage.cache_read_input_tokens || 0) +
                  (usage.cache_creation_input_tokens || 0) +
                  (usage.output_tokens || 0),
              contextMax: info?.contextWindowSize ?? windowOf(model),
              // Cache reads are the same context read again on every request: summed,
              // they ran the total far past what the run spent. Cost still prices them.
              tokens:
                a.tokens +
                (usage.input_tokens || 0) +
                (usage.output_tokens || 0) +
                (usage.cache_creation_input_tokens || 0),
              costUsd: info?.cost ? info.cost.usd : a.costUsd + costOf(model, usage, true),
              steps: a.steps + 1,
            },
      ),
    )
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId) {
      await adopt($, agentId)
      const at = await $.clock.now()
      const info = await engineReading($, agentId)
      await update($, agents, list =>
        list.map((a): AgentRun => {
          if (a.agentId !== agentId) return a
          // A run whose steps went unseen still gets the turn's own sum.
          const fallback = a.steps === 0 && e.usage
          return {
            ...a,
            status: e.reason === 'answer' ? 'done' : 'failed',
            endedAt: at,
            ...(fallback && e.usage
              ? {
                  model: e.usage.model || a.model,
                  tokens:
                    e.usage.input_tokens +
                    e.usage.output_tokens +
                    e.usage.cache_creation_input_tokens,
                  costUsd: costOf(e.usage.model || a.model, e.usage, false),
                }
              : {}),
            ...(info?.cost ? { costUsd: info.cost.usd } : {}),
            ...(info?.tokenCount ? { contextTokens: info.tokenCount } : {}),
            ...(info?.contextWindowSize ? { contextMax: info.contextWindowSize } : {}),
          }
        }),
      )
      await update($, now, () => at)
    } else {
      await update($, activity, () => '')
      if (e.reason === 'answer') await update($, taskList, finishPlan)
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = tr()
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    const f = await read($, flow)
    const p: Panel = await read($, panel)
    const at = Math.max(await read($, now), ...list.map(a => a.startedAt), 0)

    // The engine drops a finished agent's task a while after it ends; a row it
    // no longer holds gets no button. Where the list can't be read, every row
    // with an id keeps one, and a refused press says why.
    const held = await $.agent
      .list()
      .then(xs => new Set(xs.map(x => x.id)))
      .catch(() => null)
    const canView = (a: AgentRun): a is AgentRun & { agentId: string } =>
      a.agentId !== undefined && (a.agentId.startsWith(DEMO) || held === null || held.has(a.agentId))
    const viewButton = (a: AgentRun & { agentId: string }) => (
      <Button
        key={`view-${a.agentId}`}
        label={s.open}
        plain
        onPress={async () => {
          if (a.agentId.startsWith(DEMO)) {
            $.ui.toast(`${s.noTranscript}: demo`)
            return
          }
          const r = await $.ui.view({ agentId: a.agentId })
          if (r.deny) $.ui.toast(`${s.noTranscript}: ${r.deny}`)
        }}
      />
    )

    const running = list.filter(a => a.status === 'running').reverse()
    const finished = list.filter(a => a.status !== 'running').reverse()
    const planned = plannedOf(f, list)
    const t = totals(list, at)
    // The pane's title says "Agents"; inside, only the flow's own name.
    const title = f && !f.isFinished ? f.title : ''

    const toggleCompact = (
      <Button
        key="compact"
        label={p.isCompact ? s.expand : s.collapse}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isCompact: !prev.isCompact }))}
      />
    )
    const toggleDone = (
      <Button
        key="done"
        label={`${p.isDoneCollapsed ? (isRtl() ? '◂' : '▸') : '▾'} ${s.finished} · ${finished.length}`}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isDoneCollapsed: !prev.isDoneCollapsed }))}
      />
    )
    const isEmpty = list.length === 0 && planned.length === 0
    const summary = `≈${fmtCost(t.cost)}, ${fmtTokens(t.tokens)} ${s.tokensWord}, ${fmtTime(t.time)}`

    // VS Code draws Svg too; the terminal's table carries one that draws nothing.
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      // The desktop says how many cells of its code font fit across, not how many
      // pixels, and that font's advance varies (about 8.6px in the Code tab). Each
      // drawing is made a little wider than the pane can be and given no size of
      // its own, so the surface scales it down to the slot: it fills the width and
      // never runs past it.
      const W = Math.max(240, Math.min(1000, (e.props.bodyColumns || 40) * CELL_PX))
      const section = (key: string, text: string) => (
        <Text key={key} dimColor>
          {text}
        </Text>
      )

      // In Hebrew the column hugs the right edge: section heads and buttons right-aligned.
      const align = isRtl() ? 'flex-end' : undefined
      // Every card is the pane's width, as the header is: a drawing with no size of
      // its own gets no room in a row beside another box. While any shown card has
      // an Open button, every card leaves the end of its row blank, so they line
      // up, and the button is laid over that room. The desktop places an absolute
      // box by `left` alone, in the same cells `bodyColumns` counts, so the button
      // is set that many cells in. With no button the text runs to the end.
      const cols = e.props.bodyColumns || 40
      const shownCards = [...running, ...(p.isDoneCollapsed ? [] : finished)]
      const reserve = shownCards.some(canView) ? VIEW_CELLS * CELL_PX : 0
      const card = (a: AgentRun, state: string) => (
        <Box key={a.id} flexDirection="column">
          <Svg source={agentSvg(W, a, at, reserve)} alt={`${a.description}: ${modelName(a.model)}, ${state}${stepsOf(a) ? `, ${stepsOf(a)}` : ''}`} />
          {canView(a) && (
            <Box position="absolute" top={0} bottom={0} left={isRtl() ? 0 : Math.max(0, cols - VIEW_CELLS)} flexDirection="row" alignItems="center">
              {viewButton(a)}
            </Box>
          )}
        </Box>
      )
      if (p.isCompact) {
        return (
          <Box flexDirection="column" gap={1} alignItems={align}>
            <Svg source={compactSvg(W, list, planned, t)} alt={`${list.length} ${s.agentsCount}, ${summary}`} />
            {toggleCompact}
          </Box>
        )
      }
      const shownDone = p.isDoneCollapsed ? 0 : finished.length
      const lines = 1 + (isEmpty ? 1 : 0) + (running.length > 0 ? 1 : 0) + (finished.length > 0 ? 1 : 0) + (planned.length > 0 ? 1 : 0)
      const gridH = headerHeight(title) + lines * LINE_H + [...running, ...finished.slice(0, shownDone)].reduce((h, a) => h + agentHeight(a), 0) + planned.length * PLANNED_H
      return (
        <Box flexDirection="column">
          {/* The grid sizes the pane; the content is placed over it, as an
              absolute Box paints over the siblings before it. */}
          {gridTiles(gridH).map((tileH, i) => (
            <Svg key={`grid-${i}`} source={gridSvg(W, tileH)} alt="dotted grid" />
          ))}
          <Box flexDirection="column" position="absolute" top={0} left={0} right={0} alignItems={align}>
            <Svg source={headerSvg(W, title, t)} alt={title ? `${title}: ${summary}` : summary} />
            {toggleCompact}
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && section('h-run', `${s.running} · ${running.length}`)}
            {running.map(a => card(a, s.isRunning))}
            {finished.length > 0 && toggleDone}
            {!p.isDoneCollapsed &&
              finished.map(a => card(a, s.isFinished))}
            {planned.length > 0 && section('h-plan', `${s.planned} · ${planned.length}`)}
            {planned.map(pl => (
              <Svg key={`plan-${pl.n}`} source={plannedSvg(W, pl)} alt={`${pl.n}. ${pl.title}: ${s.isPlanned}`} />
            ))}
          </Box>
        </Box>
      )
    }

    // Terminal: the same content in text rows, each agent beside a crab when
    // there is room. A crab is a Raster: a running one is repainted in place by
    // the crab clock's blits, between the one-second redraws of the timers.
    // Only the terminal's table has Raster; other text surfaces keep the plain mark.
    const Raster = 'Raster' in ui ? ui.Raster : null
    const Image = 'Image' in ui ? ui.Image : null
    const isPixels = usesPixels() && Image !== null
    const cols = Math.max(24, e.props.bodyColumns || 40)
    const hasCrab = (isPixels || Raster !== null) && cols >= 40
    // Two columns of agents when each still fits a crab and a full stats line.
    const COLUMN_GAP = 2
    const isTwoColumns = cols >= 98
    const colW = isTwoColumns ? Math.floor((cols - COLUMN_GAP) / 2) : undefined
    // The crab's pose now, so a redraw lands where the blits had it.
    const clockAt = await $.clock.now().catch(() => at)
    const crab = (a: AgentRun) => isPixels && Image ? (
      <Box key="crab" flexShrink={0}>
        <Image
          key={crabKey(a.id)}
          source={{ png: crabSprite(costumeOf(a.type), a.status === 'running' ? crabTick(clockAt, a.id) : null) }}
          columns={SPRITE_COLS}
          rows={SPRITE_ROWS}
          alt="▣"
        />
      </Box>
    ) : Raster && (
      <Box key="crab" flexShrink={0}>
        <Raster
          key={crabKey(a.id)}
          columns={CRAB_COLS}
          rows={CRAB_ROWS}
          cells={rasterCells(a.status === 'running' ? termCrab(...crabPose(clockAt, a.id)) : termCrab(0))}
        />
      </Box>
    )
    const row = (a: AgentRun) => {
      const tier = tierOf(a.type)
      const color = colorOf(tier)
      const ctx = ctxOf(a)
      const model = runModel(a)
      // The worker's own step report, in its tier's color: `3/5 writing tests`.
      const steps = a.stepTotal && !hidesSteps(e.surface) ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''}` : ''
      const lines = (
        <Box key="lines" flexDirection="column" flexGrow={1} flexShrink={1}>
          <Box flexDirection="row" gap={1}>
            {hasCrab ? null : <Text color={color}>▣</Text>}
            <Text bold wrap="truncate-end">
              {a.description || a.type}
            </Text>
            <Text color={a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : color}>{STATUS_GLYPH[a.status]}</Text>
            {canView(a) ? viewButton(a) : null}
          </Box>
          <Text dimColor wrap="truncate-end">
            {'  '}
            {tier === 'other' ? a.type : tierWord(tier)} · {model}
            {a.round > 1 ? ` · ${s.round} ${a.round}` : ''}
          </Text>
          <Text wrap="truncate-end">
            {'  '}
            {steps !== '' ? <Text color={color}>{steps}</Text> : null}
            <Text dimColor>
              {steps !== '' ? ' · ' : ''}
              {s.ctx} {ctx}% · {fmtTokens(a.contextTokens)} ≈{fmtCost(a.costUsd)} {fmtTime(elapsed(a, at))}
            </Text>
          </Text>
        </Box>
      )
      return (
        <Box key={a.id} flexDirection="row" gap={1} marginBottom={hasCrab && isPixels ? 0 : 1} {...(colW !== undefined ? { width: colW, flexShrink: 0 } : {})}>
          {hasCrab ? crab(a) : null}
          {lines}
        </Box>
      )
    }

    // Agents in reading order, left to right, two to a row when the panel is wide.
    const grid = (list: AgentRun[]) => {
      if (!isTwoColumns) return list.map(row)
      const pairs: AgentRun[][] = []
      for (let i = 0; i < list.length; i += 2) pairs.push(list.slice(i, i + 2))
      return pairs.map(pair => (
        <Box key={`pair-${pair[0]!.id}`} flexDirection="row" gap={COLUMN_GAP}>
          {pair.map(row)}
        </Box>
      ))
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold wrap="truncate-end">
            {title}
          </Text>
          {toggleCompact}
        </Box>
        <Text dimColor>
          ≈{fmtCost(t.cost)} · {fmtTokens(t.tokens)} {s.tokensWord} · {fmtTime(t.time)}
        </Text>
        {p.isCompact ? (
          <Text wrap="truncate-end">
            {[...running, ...finished].map(a => (
              <Text key={a.id} color={colorOf(tierOf(a.type))}>
                {STATUS_GLYPH[a.status]}{' '}
              </Text>
            ))}
            {planned.map(pl => (
              <Text key={`plan-${pl.n}`} dimColor>
                ◷{' '}
              </Text>
            ))}
          </Text>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
            {grid(running)}
            {finished.length > 0 && toggleDone}
            {!p.isDoneCollapsed && grid(finished)}
            {planned.length > 0 && <Text dimColor>{s.planned} · {planned.length}</Text>}
            {planned.map(pl => {
              const tier = pl.tier in TIER_COLOR ? pl.tier : 'other'
              return (
                <Box key={`plan-${pl.n}`} flexDirection="column" marginBottom={1}>
                  <Text dimColor wrap="truncate-end">
                    <Text color={colorOf(tier)}>▢</Text> {pl.n}. {pl.title} ◷
                  </Text>
                  <Text dimColor wrap="truncate-end">
                    {'  '}
                    {tierWord(tier)} · {tierModel(tier)}
                    {pl.after.length ? ` · ${s.after} ${pl.after.join(', ')}` : ''}
                  </Text>
                </Box>
              )
            })}
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    // A reported flow wins; else Claude Code's own task list, when it has any.
    const reported = await read($, flow)
    const mirror = reported === null && taskMode !== 'off' ? await read($, taskList) : null
    const isTasks = mirror !== null && mirror.items.length > 0
    const shown = hidesSteps(e.surface) ? null : (reported ?? (isTasks ? taskFlow(mirror, tr().tasks) : null))
    // No flow and no list (the terminal offers Claude no task tools), or `terminalSteps: off`: the activity alone, while a turn runs.
    if (shown === null) {
      const doing = taskMode === 'off' ? '' : await read($, activity)
      if (!doing) return next(e)
      const drawn = await Promise.resolve(next(e)).catch(() => null)
      const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null
      const { Box, Text, Button } = $.ui.resolve(e)
      const members = await read($, agents)
      const crew = members.length + plannedOf(reported, members).length
      return (
        <Box flexDirection="column">
          <Box flexDirection={isRtl() ? 'row-reverse' : 'row'} gap={1}>
            <Box flexShrink={1} minWidth={0}>
              <Text dimColor wrap="truncate-end">{doing}</Text>
            </Box>
            {crew > 0 && e.surface === 'terminal' ? <Text color={CLAY}>▣</Text> : null}
            {crew > 0 ? <Button key="savvy-agents" label={`×${crew}`} plain onPress={() => void togglePane($)} /> : null}
          </Box>
          {below}
        </Box>
      )
    }
    const workers = reported ? (await read($, agents)).filter(a => a.status === 'running' && isWorker(a.type)).length : 0
    const f = reported ? { ...shown, running: workers } : shown
    const doing = f.isFinished ? '' : await read($, activity)
    // Draw this row with the other mods' bands beneath it. Claude Code's own placeholder ({ type: 'engine' }) is
    // never nested: the desktop drops a band that nests it.
    const drawn = await Promise.resolve(next(e)).catch(() => null)
    const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    const crew = list.length + plannedOf(f, list).length
    const isWorking = list.some(a => a.status === 'running')
    const crewButton = isTasks && crew === 0 ? null : (
      <Button key="savvy-agents" label={`×${crew}`} plain onPress={() => void togglePane($)} />
    )
    const percent = `${Math.round(ratio(f) * 100)}%`
    const dismiss = (
      <Button
        key="savvy-dismiss"
        label="✕"
        plain
        role="dismiss"
        onPress={() =>
          isTasks ? update($, taskList, m => ({ ...m, items: [], sinceUpdate: 0 })) : update($, flow, () => null)
        }
      />
    )

    // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      // About 8 CSS px per reported column; the rest is the count, the dismiss
      // and their gaps. No floor above the slot: a row wider than it would wrap.
      const width = Math.max(180, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 96))
      return (
        <Box flexDirection="column">
          {/* The columns only estimate the slot's width, and a wider font or a
              narrow window made the drawing push the count and the dismiss out of
              view. So it has no width of its own: in a box that shrinks (and does
              not grow, so the buttons stay beside the bar), it scales down by its
              viewBox to what the buttons, which never shrink, leave. */}
          <Box flexDirection={isRtl() ? 'row-reverse' : 'row'} alignItems="center" gap={1} flexWrap="nowrap">
            <Box flexShrink={1} minWidth={0} overflow="hidden">
              <Svg source={rowSvg(f, width, isWorking)} alt={`${f.title}: ${label(f)}, ${percent}`} />
            </Box>
            <Box flexDirection={isRtl() ? 'row-reverse' : 'row'} alignItems="center" gap={1} flexShrink={0}>
              {crewButton}
              {dismiss}
            </Box>
          </Box>
          {doing ? <Text dimColor wrap="truncate-end">{doing}</Text> : null}
          {below}
        </Box>
      )
    }

    const cols = e.props.bodyColumns
    const titleW = Math.max(8, Math.min(30, f.title.length + 2, Math.floor(cols / 3)))
    // An activity takes up to 20 columns from the bar; it truncates past what is left.
    const width = Math.max(6, Math.min(doing ? 28 : 40, cols - titleW - 32 - (doing ? 20 : 0)))
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={2}>
          <Box width={titleW} flexShrink={0}>
            <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
            <Text wrap="truncate-end">{f.title}</Text>
          </Box>
          <Text color={f.isFinished ? DONE : ACCENT}>{barText(f, width)}</Text>
          <Text bold>{label(f)}</Text>
          <Text dimColor>{percent}</Text>
          {doing ? (
            <Box flexShrink={1} minWidth={0}>
              <Text dimColor wrap="truncate-end">{`· ${doing}`}</Text>
            </Box>
          ) : null}
          {crewButton ? <Text color={CLAY}>▣</Text> : null}
          {crewButton}
          {dismiss}
        </Box>
        {below}
      </Box>
    )
  })
}
