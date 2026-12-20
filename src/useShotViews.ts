import { useCallback, useEffect, useRef, useState } from 'react'
import {
  cacheShotView, cachedHistory, cachedShotView, homeShotLimit, loadBrewContext, loadHistoryOptions,
  loadBeanShots, loadRecentShots, loadUsageShots,
} from './data'
import { useHistoryFeed } from './useHistoryFeed'
import type { HistoryFilter, HistoryOptions } from './historyQuery'
import type { Shot, UsageShot } from './model'
import { errorText } from './ui'

export function mergeShots(server: Shot[], local: Shot[]) {
  const shots = new Map(server.map(shot => [shot.id, shot]))
  for (const shot of local) {
    if ((shots.get(shot.id)?.version ?? -1) < shot.version) shots.set(shot.id, shot)
  }
  return [...shots.values()].sort((a, b) => Date.parse(b.brewed_at) - Date.parse(a.brewed_at) || a.id.localeCompare(b.id))
}

function useShotView<T extends UsageShot>(
  user: string, room: string, key: string, enabled: boolean, online: boolean, revision: number,
  load: (signal: AbortSignal) => Promise<{ shots: T[]; more?: boolean }>,
  { cache = true, delay = 0, session = '' } = {},
) {
  const [snapshot, setSnapshot] = useState<{ key: string; shots: T[]; more?: boolean }>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const fetched = useRef<{ key: string; revision: number; attempt: number; session: string } | null>(null)
  const fresh = fetched.current?.key === key && fetched.current.revision === revision
    && fetched.current.attempt === attempt && fetched.current.session === session
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    setLoading(online)
    setError('')
    if (cache) void cachedShotView<T>(user, room, key).then(previous => {
      if (!signal.aborted && previous) setSnapshot(current => current?.key === key ? current : { key, ...previous })
    }).catch(() => {})
    if (!online) {
      fetched.current = null
      return () => controller.abort()
    }
    if (fresh) {
      setLoading(false)
      return () => controller.abort()
    }
    const timer = window.setTimeout(async () => {
      try {
        const next = await load(signal)
        if (signal.aborted) return
        setSnapshot({ key, ...next })
        fetched.current = { key, revision, attempt, session }
        if (cache) void cacheShotView(user, room, key, next.shots, next.more).catch(() => {})
      } catch (reason) {
        if (!signal.aborted) setError(errorText(reason, 'Die Bezüge konnten nicht geladen werden.'))
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }, delay)
    return () => { controller.abort(); window.clearTimeout(timer) }
    // Re-evaluate the freshness of the snapshot when any request parameter changes.
  }, [attempt, cache, delay, enabled, key, load, online, revision, room, session, user])
  return {
    result: snapshot?.key === key ? snapshot : undefined, loading, error, fresh, retry: () => retry(value => value + 1),
    patch: useCallback((shot: Shot | undefined, id: string, removed: boolean) => {
      setSnapshot(current => {
        if (!current?.shots.some(item => item.id === id)) return current
        if (removed) return { ...current, shots: current.shots.filter(item => item.id !== id) }
        if (!shot) return current
        return { ...current, shots: current.shots.map(item => item.id === id && item.version < shot.version ? { ...item, ...shot } : item) }
      })
    }, []),
  }
}

export function useShotViews(user: string, room: string, online: boolean, filter: HistoryFilter,
  homeOpen: boolean, historyOpen: boolean, brewSession: string | undefined, beansOpen: boolean, optionsRequested: boolean,
  previewBean: string | null) {
  const [recent, setRecent] = useState<Shot[]>()
  const recentRef = useRef<Shot[] | undefined>(undefined)
  const recentRequest = useRef<Promise<void> | null>(null)
  const recentRevision = useRef(0)
  const active = useRef(false)
  const [revision, invalidate] = useState(0)
  const [recentError, setRecentError] = useState('')
  const needsRecent = useRef(homeOpen)
  useEffect(() => { needsRecent.current = homeOpen }, [homeOpen])

  const saveRecent = useCallback((shots: Shot[]) => {
    recentRef.current = shots
    setRecent(shots)
    void cacheShotView(user, room, 'recent', shots).catch(() => {})
  }, [room, user])

  const refreshRecent = useCallback(() => {
    if (!navigator.onLine) return Promise.resolve()
    if (!needsRecent.current) return Promise.resolve()
    if (recentRequest.current) return recentRequest.current
    const task = (async () => {
      try {
        let next: Shot[]
        let requestRevision: number
        do {
          requestRevision = recentRevision.current
          next = await loadRecentShots(room, recentRef.current)
        } while (active.current && requestRevision !== recentRevision.current)
        if (!active.current) return
        if (next !== recentRef.current) saveRecent(next)
        setRecentError('')
      } catch (reason) {
        if (active.current) setRecentError(errorText(reason, 'Die letzten Bezüge konnten nicht geladen werden.'))
      }
    })()
    recentRequest.current = task
    void task.finally(() => { recentRequest.current = null })
    return task
  }, [room, saveRecent])

  useEffect(() => {
    active.current = true
    void cachedShotView<Shot>(user, room, 'recent').then(cache => {
      if (active.current && cache && !recentRef.current) setRecent(cache.shots)
    }).catch(() => {})
    return () => { active.current = false }
  }, [room, user])

  useEffect(() => {
    if (online && homeOpen) void refreshRecent()
  }, [homeOpen, online, refreshRecent])

  const history = useHistoryFeed(user, room, filter, historyOpen, online, revision)
  const requestBrew = useCallback(async (signal: AbortSignal) => ({ shots: await loadBrewContext(room, signal) }), [room])
  const brew = useShotView(user, room, 'brew', Boolean(brewSession), online, revision, requestBrew, { session: brewSession })
  const requestUsage = useCallback(async (signal: AbortSignal) => ({ shots: await loadUsageShots(room, signal) }), [room])
  const usage = useShotView(user, room, 'usage', beansOpen, online, revision, requestUsage)
  const requestBean = useCallback(async (signal: AbortSignal) => ({
    shots: previewBean ? await loadBeanShots(room, previewBean, signal) : [],
  }), [room, previewBean])
  const beanRecent = useShotView(user, room, 'bean:' + previewBean, Boolean(previewBean), online, revision, requestBean)
  const { patch: patchHistory } = history
  const { patch: patchBrew } = brew
  const { patch: patchUsage } = usage
  const { patch: patchBeanRecent } = beanRecent
  const changed = useCallback((shot: Shot | undefined, id: string, removed = false) => {
    patchHistory(shot, id, removed)
    patchBrew(shot, id, removed)
    patchUsage(shot, id, removed)
    patchBeanRecent(shot, id, removed)
    recentRevision.current++
    invalidate(value => value + 1)
    const previous = recentRef.current
    if (!previous || !shot && !removed) { void refreshRecent(); return }
    const existing = previous.find(item => item.id === id)
    if (removed) {
      if (existing) { saveRecent(previous.filter(item => item.id !== id)); void refreshRecent() }
    } else if (shot) {
      const next = mergeShots(previous, [shot]).slice(0, homeShotLimit)
      if (next.some((item, index) => item !== previous[index])) saveRecent(next)
      if (existing && Date.parse(shot.brewed_at) < Date.parse(existing.brewed_at)) void refreshRecent()
    }
  }, [patchBeanRecent, patchBrew, patchHistory, patchUsage, refreshRecent, saveRecent])

  const [offlineHistory, setOfflineHistory] = useState<Shot[]>([])
  const useOfflineHistory = !online && (historyOpen || Boolean(previewBean))
  useEffect(() => {
    if (!useOfflineHistory) return
    let active = true
    void cachedHistory(user, room).then(shots => { if (active) setOfflineHistory(shots) }).catch(() => {})
    return () => { active = false }
  }, [room, useOfflineHistory, user])
  const [options, setOptions] = useState<HistoryOptions>()
  useEffect(() => {
    if (!historyOpen || !online || !optionsRequested) return
    const controller = new AbortController()
    void loadHistoryOptions(room, controller.signal).then(result => {
      if (!controller.signal.aborted) setOptions(result)
    }).catch(() => {})
    return () => controller.abort()
  }, [historyOpen, online, optionsRequested, room])
  const markStale = useCallback(() => invalidate(value => value + 1), [])
  return { recent, recentError, refreshRecent, changed, markStale, history, brew, usage, beanRecent, options, offlineHistory }
}
