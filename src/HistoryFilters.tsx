import type { Bean } from './model'
import { useRef, useState } from 'react'
import { BeanPhoto } from './Beans'
import { emptyHistoryFilter, type HistoryFilter, type HistoryOptions } from './historyQuery'

export function HistoryFilters({ value, onChange, onExpand, options, beans, count }: {
  value: HistoryFilter; onChange: (value: HistoryFilter) => void; onExpand: () => void
  options: HistoryOptions; beans: Bean[]; count: number
}) {
  const [open, setOpen] = useState(Boolean(value.bean))
  const beanPicker = useRef<HTMLDetailsElement>(null)
  const beanSummary = useRef<HTMLElement>(null)
  const update = (key: keyof HistoryFilter, next: string) => onChange({ ...value, [key]: next })
  const active = Object.values(value).filter(Boolean).length
  const beanIds = [...new Set([value.bean, ...options.beans].filter(Boolean))]
  const beanById = new Map(beans.map(bean => [bean.id, bean]))
  const beanLabel = (id: string) => id === 'none' ? 'Ohne Bohne' : id ? beanById.get(id)?.name ?? 'Unbekannte Bohne' : 'Alle Bohnen'
  const selectedBean = beanById.get(value.bean)
  function chooseBean(id: string) {
    if (beanPicker.current) beanPicker.current.open = false
    beanSummary.current?.focus({ preventScroll: true })
    update('bean', id)
  }
  const authors = options.authors
  const profiles = [...options.profiles].sort((a, b) => a.localeCompare(b, 'de'))
  return <section className="history-filters" aria-label="Verlauf filtern">
    <div className="history-search-row"><input type="search" aria-label="Bezüge durchsuchen" placeholder="Bohne, Person oder Profil suchen …" value={value.search} onChange={event => update('search', event.target.value)} /><button type="button" className="history-filter-toggle" aria-label="Filter" title="Filter" aria-expanded={open} aria-controls="history-filter-fields" onClick={() => { if (!open) onExpand(); setOpen(!open) }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 4h18l-7 8v7l-4 2v-9Z" /></svg>{active > 0 && <span className="filter-active-dot" />}</button></div>
    <div id="history-filter-fields" className="history-filter-fields" hidden={!open}>
      <details className="history-bean-filter" ref={beanPicker} onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault()
          event.currentTarget.open = false
          beanSummary.current?.focus({ preventScroll: true })
        }
      }}>
        <summary ref={beanSummary} aria-label={`Bohne: ${beanLabel(value.bean)}`}>
          {selectedBean && <BeanPhoto bean={selectedBean} />}
          <span><small>Bohne</small><strong>{beanLabel(value.bean)}</strong></span>
          <span className="history-bean-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div className="history-bean-options" role="group" aria-label="Bohnenfilter">
          {['', ...beanIds].map(id => {
            const bean = beanById.get(id)
            return <button key={id} type="button" aria-pressed={id === value.bean} onClick={() => chooseBean(id)}>
              {bean && <BeanPhoto bean={bean} />}<span>{beanLabel(id)}</span>
            </button>
          })}
        </div>
      </details>
      <label>Person<select aria-label="Person" value={value.author} onChange={event => update('author', event.target.value)}><option value="">Alle Personen</option>{authors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>Profil<select aria-label="Profil" value={value.profile} onChange={event => update('profile', event.target.value)}><option value="">Alle Profile</option>{profiles.map(name => <option key={name} value={name ? 'profile:' + name : 'none'}>{name || 'Ohne Profil'}</option>)}</select></label>
      <label>Von<input type="date" value={value.from} onChange={event => update('from', event.target.value)} /></label>
      <label>Bis<input type="date" value={value.to} onChange={event => update('to', event.target.value)} /></label>
    </div>
    <div className="history-filter-status"><small role="status">{count} {count === 1 ? 'Bezug' : 'Bezüge'} geladen</small>{active > 0 && <button type="button" className="quiet" onClick={() => onChange({ ...emptyHistoryFilter })}>Filter zurücksetzen</button>}</div>
  </section>
}
