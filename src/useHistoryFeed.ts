import { useCallback, useEffect, useRef, useState } from 'react'
import { cacheShotView, cachedShotView, historyPageSize, loadHistoryPage } from './data'
import type { HistoryFilter } from './historyQuery'
import type { Shot } from './model'
import { errorText } from './ui'

type Page = Awaited<ReturnType<typeof loadHistoryPage>>
type Feed = { key: string; pages: Page[]; revision: number; rebase: number }

function sameRows(first: Page, second: Page) {
  return first.nextId === second.nextId && first.shots.length === second.shots.length
    && first.shots.every((shot, i) => shot.id === second.shots[i].id)
}

export function useHistoryFeed(user: string, room: string, filter: HistoryFilter, open: boolean, online: boolean, revision: number) {
  const key = JSON.stringify(filter)
  const unfiltered = !Object.values(filter).some(value => value.trim())
  const [request, setRequest] = useState({ key, pages: 1 })
  const wanted = request.key === key ? request.pages : 1
  const [feed, setFeed] = useState<Feed>()
  const feedRef = useRef<Feed | undefined>(undefined)
  const rebase = useRef(0)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<{ key: string; message: string }>()
  const [attempt, retry] = useState(0)
  const publish = useCallback((next: Feed) => {
    feedRef.current = next
    setFeed(next)
  }, [])

  useEffect(() => {
    if (!open || !online) {
      if (!online) {
        if (feedRef.current) feedRef.current = { ...feedRef.current, revision: -1 }
        setFailure(undefined)
      }
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setFailure(undefined)
    const known = feedRef.current?.key === key ? feedRef.current : undefined
    if (unfiltered && !known) void cachedShotView<Shot>(user, room, 'history:0').then(cached => {
      if (!signal.aborted && cached && feedRef.current?.key !== key) {
        publish({ key, pages: [{ shots: cached.shots, more: Boolean(cached.more), nextId: undefined }], revision: -1, rebase: -1 })
      }
    }).catch(() => {})

    const timer = window.setTimeout(async () => {
      const currentRebase = rebase.current
      const fetchPage = (index: number) => loadHistoryPage(room, filter, index, signal)

      try {
        let pages = known?.pages.slice(0, wanted) ?? []
        if (!known || known.revision !== revision || known.rebase !== currentRebase) {
          const first = await fetchPage(0)
          // A different head shifts all offsets. Reload the loaded prefix only when
          // its ordering changed, rather than downloading it on every fallback check.
          const keepTail = first.more && known && known.rebase === currentRebase && sameRows(known.pages[0], first)
          pages = keepTail ? [first, ...pages.slice(1)] : [first]
        }
        let restarted = false
        while (pages.length < wanted && pages.at(-1)?.more && !signal.aborted) {
          const page = await fetchPage(pages.length)
          // The extra row from the previous request identifies the start of this
          // block. An intervening insert or delete can shift that offset.
          if (pages.at(-1)?.nextId !== page.shots[0]?.id) {
            if (signal.aborted) return
            if (restarted) throw new Error('Der Verlauf hat sich geändert. Bitte versuch es erneut.')
            restarted = true
            pages = [await fetchPage(0)]
            continue
          }
          pages = [...pages, page]
        }
        if (signal.aborted) return
        publish({ key, pages, revision, rebase: currentRebase })
        if (unfiltered) pages.forEach((page, index) => {
          if (page !== known?.pages[index]) {
            void cacheShotView(user, room, 'history:' + index, page.shots, page.more).catch(() => {})
          }
        })
      } catch (reason) {
        if (!signal.aborted) setFailure({ key, message: errorText(reason, 'Die Bezüge konnten nicht geladen werden.') })
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }, !known && filter.search ? 220 : 0)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [attempt, filter, key, online, open, publish, revision, room, unfiltered, user, wanted])

  const patch = useCallback((shot: Shot | undefined, id: string, removed: boolean) => {
    const current = feedRef.current
    if (!current) return
    const existing = current.pages.flatMap(page => page.shots).find(item => item.id === id)
    if (!existing) {
      const last = current.pages.at(-1)
      const boundary = last?.shots.at(-1)
      // Changes strictly older than the loaded prefix cannot shift its offsets.
      if (!removed && (!last?.more || !shot || !boundary || Date.parse(shot.brewed_at) >= Date.parse(boundary.brewed_at))) rebase.current++
      return
    }
    if (removed || !shot || shot.brewed_at !== existing.brewed_at || shot.bean_id !== existing.bean_id
      || shot.profile !== existing.profile || shot.author_name !== existing.author_name) rebase.current++
    if (removed || (shot && existing.version < shot.version)) {
      publish({ ...current, pages: current.pages.map(page => ({
        ...page, shots: removed ? page.shots.filter(item => item.id !== id) : page.shots.map(item => item.id === id && shot ? shot : item),
      })) })
    }
  }, [publish])

  const pages = feed?.key === key ? feed.pages.slice(0, wanted) : undefined
  return {
    result: pages && { shots: pages.flatMap(page => page.shots), more: pages.at(-1)?.more ?? false },
    offlineLimit: wanted * historyPageSize,
    loading,
    error: failure?.key === key ? failure.message : '',
    loadMore: () => setRequest(previous => {
      const previousPages = previous.key === key ? previous.pages : 1
      if (online && (previousPages > (pages?.length ?? 0) || !pages?.at(-1)?.more)) return previous
      return { key, pages: previousPages + 1 }
    }),
    retry: () => retry(value => value + 1),
    reset: () => setRequest({ key: '', pages: 1 }),
    patch,
  }
}
