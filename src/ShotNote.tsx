import { BeforeShotClose } from './ShotDialog'
import { useContext, useEffect, useId, useRef, useState } from 'react'
import { Notice, errorText } from './ui'
export function ShotNote({ note, own, available, onSave }: { note: string | null | undefined; own: boolean; available: boolean; onSave: (note: string | null) => Promise<void> }) {
 const id = useId()
 const [draft, setDraft] = useState(note ?? '')
 const [status, setStatus] = useState('')
 const [error, setError] = useState('')
 const pending = useRef<string | null>(null)
 const registerClose = useContext(BeforeShotClose)
 const busy = useRef(false)
 const save = useRef(onSave); save.current = onSave
 const allowed = useRef(available); allowed.current = available
 async function flush() {
  if (busy.current || pending.current === null) return
  if (!allowed.current) { setError('Zum Speichern brauchst du eine Verbindung.'); throw new Error('offline') }
  const value = pending.current; pending.current = null; busy.current = true
  setStatus('Wird gespeichert …'); setError('')
  try { await save.current(value.trim() || null); setStatus('Automatisch gespeichert.') }
  catch (reason) { if (pending.current === null) pending.current = value; setError(errorText(reason, 'Notiz konnte nicht gespeichert werden.')); setStatus(''); busy.current = false; throw reason }
  busy.current = false

 }
 useEffect(() => registerClose(flush), [registerClose])

 if (!own && !note) return null
 return <section className="detail-note" aria-label="Notiz"><div className="section-heading"><h3 id={id + "-label"}>Notiz</h3></div>
 {own ? <><textarea id={id} aria-labelledby={id + "-label"} placeholder="Wie war dein Bezug? Schreib deine Notiz …" readOnly={!available || status === 'Wird gespeichert …'} rows={4} maxLength={2000} value={draft} onChange={event => { setDraft(event.target.value); pending.current = event.target.value; setStatus('Wird beim Schließen gespeichert.');  }} /><small role="status">{status}</small><Notice>{error}</Notice>{error && <button type="button" onClick={() => { void flush().catch(() => {}) }}>Erneut versuchen</button>}</> : note ? <p className="shot-note detail-note-text" tabIndex={0}>{note}</p> : null}
 {own && !available && <small>Speichern nach Synchronisierung und mit Internetverbindung möglich.</small>}</section>
}
