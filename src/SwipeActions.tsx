import { useRef, useState, type ReactNode } from 'react'
import { TrashIcon } from './Icons'

export function SwipeActions({ onDelete, onRight, children, className = '', label }: {
  onDelete?: () => void
  onRight?: { label: string; icon: ReactNode; run: () => void }
  children: ReactNode; className?: string; label?: string
}) {
  const gesture = useRef<{ id: number; x: number; y: number; horizontal: boolean } | null>(null)
  const suppressClick = useRef(false)
  const [offset, setOffset] = useState(0)
  const enabled = Boolean(onDelete || onRight)
  return <div className={className ? 'swipe-entry ' + className : 'swipe-entry'} data-enabled={enabled || undefined}
    tabIndex={label && (onDelete || onRight) ? 0 : undefined} aria-label={label}
    title={[onDelete && 'Links wischen: Löschen', onRight && ('Rechts wischen: ' + onRight.label)].filter(Boolean).join(' · ') || undefined}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return
      if (event.key === 'Delete' && onDelete) { event.preventDefault(); onDelete() }
      if (event.key === 'ArrowRight' && onRight) { event.preventDefault(); onRight.run() }
    }}
    onClickCapture={event => { if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false } }}
    onPointerDown={event => {
      suppressClick.current = false
      const control = (event.target as Element).closest('button, a, input, select, textarea, summary')
      if (!enabled || !event.isPrimary || event.button !== 0 || !event.currentTarget.contains(event.target as Node)
        || (control && !control.hasAttribute('data-swipe-trigger'))) return
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false }
    }}
    onPointerMove={event => {
      const start = gesture.current
      if (!start || start.id !== event.pointerId) return
      const dx = event.clientX - start.x, dy = event.clientY - start.y
      if (!start.horizontal) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { gesture.current = null; return }
        if (Math.abs(dx) < 12 || Math.abs(dx) <= Math.abs(dy)) return
        start.horizontal = true
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      suppressClick.current = true
      setOffset(Math.max(onDelete ? -140 : 0, Math.min(onRight ? 160 : 0, dx)))
    }}
    onPointerUp={event => {
      const start = gesture.current
      if (!start || start.id !== event.pointerId) return
      gesture.current = null; setOffset(0)
      const dx = event.clientX - start.x
      if (!start.horizontal || Math.abs(dx) <= Math.abs(event.clientY - start.y)) return
      if (dx <= -90) onDelete?.()
      if (dx >= 90) onRight?.run()
    }}
    onPointerCancel={() => { gesture.current = null; setOffset(0) }}
    onLostPointerCapture={event => {
      // Touch starts with implicit capture on a child. Ignore that child's loss
      // when capture is transferred to this wrapper for horizontal dragging.
      if (event.target === event.currentTarget) { gesture.current = null; setOffset(0) }
    }}>
    {onDelete && <div className="swipe-delete-hint" style={{ visibility: offset < 0 ? 'visible' : 'hidden' }} aria-hidden="true"><TrashIcon /></div>}
    {onRight && <div className="swipe-right-hint" style={{ visibility: offset > 0 ? 'visible' : 'hidden' }} aria-hidden="true">{onRight.icon}{onRight.label}</div>}
    <div className="swipe-entry-content" style={{ transform: `translateX(${offset}px)` }}>{children}</div>
  </div>
}
