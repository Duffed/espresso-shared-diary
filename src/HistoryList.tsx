import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import type { Shot } from './model'

// Keep native find, keyboard focus and the detail dialog available. The browser
// can skip layout and painting for whole blocks outside the scroll viewport.
export function HistoryCards({ shots, selected, renderCard }: {
  shots: Shot[]; selected: string | null; renderCard: (shot: Shot) => ReactNode
}) {
  const blockSize = 10
  const blocks = []
  for (let start = 0; start < shots.length; start += blockSize) {
    const block = shots.slice(start, start + blockSize)
    blocks.push(<div key={start} className="history-card-block" data-active={block.some(shot => shot.id === selected) || undefined}
      style={{ '--history-block-length': block.length } as CSSProperties}>{block.map(renderCard)}</div>)
  }
  return blocks
}

export function HistoryLoadMore({ more, loading, loadMore }: {
  more: boolean; loading: boolean; loadMore: () => void
}) {
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more || loading || typeof IntersectionObserver === 'undefined' || !sentinel.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect()
        loadMore()
      }
    }, { root: document.getElementById('root'), rootMargin: '0px 0px 180px' })
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [loadMore, loading, more])

  if (!more) return null
  return <div ref={sentinel} className="history-load-more actions">
    <button type="button" aria-disabled={loading} onClick={() => { if (!loading) loadMore() }}>Mehr laden</button>
    {loading && <span role="status">Weitere Bezüge werden geladen …</span>}
  </div>
}
