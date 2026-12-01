import type { Bean, Shot } from './model'

export type HistoryFilter = { search: string; bean: string; author: string; profile: string; from: string; to: string }
export type HistoryOptions = { beans: string[]; authors: [string, string][]; profiles: string[] }
export const emptyHistoryFilter: HistoryFilter = { search: '', bean: '', author: '', profile: '', from: '', to: '' }
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('de')

export function dateBoundary(value: string, nextDay = false) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day + (nextDay ? 1 : 0))
}

export function historyOptions(shots: Shot[]): HistoryOptions {
  return {
    beans: [...new Set(shots.map(shot => shot.bean_id || 'none'))],
    authors: [...new Map(shots.map(shot => [shot.author_id, shot.author_name])).entries()],
    profiles: [...new Set(shots.map(shot => shot.profile || ''))],
  }
}

export function filterHistory(shots: Shot[], beans: Bean[], filter: HistoryFilter): Shot[] {
  const words = normalize(filter.search).trim().split(/\s+/).filter(Boolean)
  const from = filter.from ? dateBoundary(filter.from).getTime() : -Infinity
  const until = filter.to ? dateBoundary(filter.to, true).getTime() : Infinity
  const byId = new Map(beans.map(bean => [bean.id, bean]))
  return shots.filter(shot => {
    if (filter.bean && (shot.bean_id || 'none') !== filter.bean) return false
    if (filter.author && shot.author_id !== filter.author) return false
    if (filter.profile && (shot.profile ? 'profile:' + shot.profile : 'none') !== filter.profile) return false
    const time = Date.parse(shot.brewed_at)
    if (time < from || time >= until) return false
    if (!words.length) return true
    const bean = shot.bean_id ? byId.get(shot.bean_id) : undefined
    const text = normalize([bean?.name, bean?.roaster, shot.author_name, shot.profile].filter(Boolean).join(' '))
    return words.every(word => text.includes(word))
  })
}
