import fs from 'node:fs/promises'
import type { PlayerConfig } from '@core/player'
import { clampVolume } from '@core/nowplaying'

// Pictures (art, a pixel waveform): asked of the terminal, or forced.
export type GraphicsSetting = 'auto' | 'on' | 'off'

// Clicks and the wheel; off leaves the terminal's own text selection as it is.
export type MouseSetting = 'on' | 'off'

// The controls' icons: Nerd Font ones, plain shapes, or picked by the terminal.
export type IconsSetting = 'auto' | 'nerd' | 'plain'

// A video's picture in the art panel, in place of its art (v switches it).
export type VideoSetting = 'on' | 'off'

export type TuiConfig = PlayerConfig & { defaultUrl: string; graphics: GraphicsSetting; mouse: MouseSetting; icons: IconsSetting; video: VideoSetting }

export const DEFAULT_CONFIG: TuiConfig = { volume: 60, player: 'mpv', androidClient: false, defaultUrl: '', graphics: 'auto', mouse: 'on', icons: 'auto', video: 'on' }

// ${XDG_CONFIG_HOME or HOME/.config}/stream-radio/config.json. A missing or
// unreadable file, or a field of the wrong type, gives that field's default.
export async function loadConfig(env: Record<string, string | undefined>): Promise<TuiConfig> {
  const base = env.XDG_CONFIG_HOME || (env.HOME ? `${env.HOME}/.config` : '')
  if (!base) return { ...DEFAULT_CONFIG }
  let raw: unknown
  try {
    raw = JSON.parse(await fs.readFile(`${base}/stream-radio/config.json`, 'utf8'))
  } catch {
    return { ...DEFAULT_CONFIG }
  }
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const d = DEFAULT_CONFIG
  return {
    volume: typeof o.volume === 'number' && Number.isFinite(o.volume) ? clampVolume(o.volume) : d.volume,
    player: typeof o.player === 'string' && o.player ? o.player : d.player,
    androidClient: typeof o.androidClient === 'boolean' ? o.androidClient : d.androidClient,
    defaultUrl: typeof o.defaultUrl === 'string' ? o.defaultUrl : d.defaultUrl,
    graphics: o.graphics === 'on' || o.graphics === 'off' ? o.graphics : d.graphics,
    mouse: o.mouse === 'off' ? 'off' : d.mouse,
    icons: o.icons === 'nerd' || o.icons === 'plain' ? o.icons : d.icons,
    video: o.video === 'off' ? 'off' : d.video,
  }
}
