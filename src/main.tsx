import { InstallHelp } from './InstallHelp'
import { BasketIcon, BeanIcon, CalendarIcon, EditIcon, GrindIcon, HistoryIcon, LogoutIcon, PressureIcon, ProfileIcon, ReloadIcon, SettingsIcon, TimerIcon, TrashIcon } from './Icons'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { BeanPhoto, Beans } from './Beans'
import { RoomPhotoUser } from './RoomPhoto'
import { Admin } from './Admin'
import { GlassEffects } from './GlassEffects'
import { Appearance } from './Appearance'
import { DialSettings } from './DialSettings'
import { SwipeActions } from './SwipeActions'
import { ShotNote } from './ShotNote'
import { ShotAdvice } from './ShotAdvice'
import { ShotRating, ShotRatingSummary } from './ShotRating'
import { packageForShot } from './packages'
import { ShotDialog } from './ShotDialog'
import { BeanShotDialog } from './BeanShotDialog'
import { ShotForm } from './ShotForm'
import { HistoryFilters } from './HistoryFilters'
import { HistoryCards, HistoryLoadMore } from './HistoryList'
import { useRoomNavigation } from './useRoomNavigation'
import { useScrollHeader } from './useScrollHeader'
import { emptyHistoryFilter, filterHistory, historyOptions } from './historyQuery'
import { useRoomData } from './useRoomData'
import { mergeShots, useShotViews } from './useShotViews'
import { api, beanShotLimit, cachedRooms, configured, homeShotLimit, loadRooms, type RoomPart,
  pendingShots, removePending, savePending, syncPending } from './data'
import { DiaryError, formatNumber, grinderName, validateRoomPassword, type Pending, type Room, type Shot, type ShotFields } from './model'
import { errorText, Notice } from './ui'
import '@fontsource-variable/dm-sans'
import '@fontsource/instrument-serif/400.css'
import './style.css'
import './glass.css'
import './material.css'
import './navigation.css'

const timestamp = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
const shortTimestamp = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function localMidnight(date: Date, offset = 0) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime()
}

function useLocalDay(enabled: boolean) {
  const [day, setDay] = useState(() => localMidnight(new Date()))
  useEffect(() => {
    if (!enabled) return
    let timer: number
    function updateDay() {
      window.clearTimeout(timer)
      const now = new Date()
      setDay(localMidnight(now))
      timer = window.setTimeout(updateDay, localMidnight(now, 1) - now.getTime())
    }
    updateDay()
    document.addEventListener('visibilitychange', updateDay)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', updateDay)
    }
  }, [enabled])
  return day
}

const inviteKey = 'espresso-diary-invitation'
type Invitation = { kind: 'room' | 'once' | 'guest'; id: string }
function getInvitation(): Invitation | null {
  const query = new URLSearchParams(location.search)
  const guest = query.get('gast')
  const room = query.get('raum')
  const token = query.get('einladung')
  const current = guest ? { kind: 'guest' as const, id: guest } : room ? { kind: 'room' as const, id: room } : token ? { kind: 'once' as const, id: token } : null
  if (current) return current
  const saved = sessionStorage.getItem(inviteKey)
  if (!saved) return null
  const [kind, id] = saved.split(':')
  return (kind === 'room' || kind === 'once' || kind === 'guest') && isUuid(id ?? '') ? { kind, id } : null
}
const isUuid = (value: string) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)

function clearInvitation() {
  const url = new URL(location.href)
  url.searchParams.delete('einladung')
  url.searchParams.delete('raum')
  url.searchParams.delete('gast')
  sessionStorage.removeItem(inviteKey)
  history.replaceState(null, '', url)
}

function Login() {
  const invitation = getInvitation()
  const [error, setError] = useState(() => new URLSearchParams(location.search).has('error') || /(?:^#|&)error=/.test(location.hash)
    ? 'Die Google-Anmeldung wurde abgebrochen oder ist fehlgeschlagen.' : '')
  const [busy, setBusy] = useState(false)
  async function signIn() {
    setBusy(true)
    setError('')
    try {
      if (invitation && isUuid(invitation.id)) sessionStorage.setItem(inviteKey, invitation.kind + ':' + invitation.id)
      const { data, error: problem } = await api.auth.signInWithOAuth({
        provider: 'google', options: { redirectTo: location.origin + '/', skipBrowserRedirect: true },
      })
      if (problem || !data.url) throw problem
      location.assign(data.url)
    } catch {
      setError('Die Google-Anmeldung konnte nicht gestartet werden. Bitte versuche es erneut.')
      setBusy(false)
    }
  }
  return <main className="welcome">
    <div className="welcome-copy"><span className="brand-mark" aria-hidden="true"><Cup /></span>
      <h1><span className="welcome-word">Espresso</span><span className="welcome-word">Diary<span className="welcome-dot">.</span></span></h1>
      <p>Halte deine Bezüge fest und teile sie mit den Menschen, mit denen du Kaffee machst.</p></div>
    <section className="panel login">
      <h2>{invitation?.kind === 'guest' ? 'Willkommen an der Maschine' : 'Dein Kaffee. Dein Tagebuch.'}</h2>
      {invitation ? <p>{invitation.kind === 'guest' ? 'Entdecke die letzten Bezüge und passenden Einstellungen. Ohne Konto und Passwort.' : 'Melde dich an, um dem Raum beizutreten.'}</p> : <p>Deine Rezepte, Bohnen und Lieblingsbezüge an einem Ort.</p>}
      {!configured && <Notice>Die Anmeldung ist noch nicht eingerichtet.</Notice>}
      <Notice>{error}</Notice>
      {invitation?.kind !== 'guest' && <button className="primary" disabled={!configured || busy} onClick={() => void signIn()}>
        {busy ? 'Anmeldung läuft …' : 'Mit Google anmelden'}
      </button>}
      {invitation ? <button className={invitation.kind === 'guest' ? 'primary' : 'guest-login'} disabled={!configured || busy} onClick={async () => { setBusy(true); setError(''); try { sessionStorage.setItem(inviteKey, invitation.kind + ':' + invitation.id); const result = await api.auth.signInAnonymously(); if (result.error) throw result.error } catch { setError('Gastanmeldung nicht möglich. Anonyme Anmeldungen müssen in Supabase aktiviert sein.'); setBusy(false) } }}>Als Gast fortfahren</button> : <p className="meta">Gastzugang: Öffne einen Raum- oder Einladungslink.</p>}
    </section>
  </main>
}

function Cup() {
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M6 12h17v5a8.5 8.5 0 0 1-17 0v-5Zm17 2h3a2.5 2.5 0 0 1 0 5h-3M5 27h21M12 5v3m6-5v5"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function RoomForm({ invitation, onDone, onCancel }: {
  invitation: Invitation | null; onDone: (room: string) => void; onCancel: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const display_name = String(form.get('display') ?? '').trim()
    const room_name = String(form.get('room') ?? '').trim()
    const room_password = String(form.get('password') ?? '')
    setBusy(true)
    setError('')
    try {
      if (!display_name || (!invitation && !room_name)) throw new DiaryError('Bitte fülle die Namensfelder aus.')
      if (invitation && !isUuid(invitation.id)) throw new DiaryError('Der Einladungslink ist ungültig.')
      if ((!invitation || invitation.kind === 'room')) validateRoomPassword(room_password)
      const { data, error: problem } = invitation?.kind === 'guest'
        ? await api.rpc('join_guest_link', { link_token: invitation.id, display_name })
        : invitation?.kind === 'once'
        ? await api.rpc('accept_invite', { token: invitation.id, display_name })
        : invitation
          ? await api.rpc('join_password_room', { target: invitation.id, display_name, room_password })
          : await api.rpc('create_password_room', { room_name, display_name, room_password })
      if (problem) throw problem
      if (invitation?.kind === 'room' && data !== 'joined') {
        throw new DiaryError(data === 'limited' ? 'Zu viele Versuche. Warte bis zu 15 Minuten und versuche es erneut.'
          : 'Der Raumlink oder das Raumpasswort ist ungültig.')
      }
      onDone(invitation?.kind === 'room' ? invitation.id : data as string)
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }
  return <section className="panel room-form">
    <h2>{invitation ? 'Raum beitreten' : 'Raum erstellen'}</h2>
    <form onSubmit={submit}>
      {!invitation && <label>Raumname<input name="room" required maxLength={100} /></label>}
      <label>Dein Name im Raum<input name="display" autoComplete="nickname" required maxLength={80} /></label>
      {(!invitation || invitation.kind === 'room') && <label>Raumpasswort<input name="password" type="password"
        autoComplete={invitation ? 'current-password' : 'new-password'} required minLength={8} maxLength={72} />
        {!invitation && <small>Mindestens 8 Zeichen. Teile das Passwort mit deinen Freunden.</small>}</label>}
      <Notice>{error}</Notice>
      <div className="actions"><button className="primary" disabled={busy}>{invitation ? 'Raum beitreten' : 'Raum erstellen'}</button>
        <button type="button" className="quiet" onClick={onCancel}>Abbrechen</button></div>
    </form>
  </section>
}

function RoomView({ room, user, online, pending, synced, synchronize }: {
  room: string; user: string; online: boolean; pending: Pending[]; synced: Shot[]; synchronize: () => Promise<Shot[]>
}) {
  const [guest, setGuest] = useState(true)
  useEffect(() => { void api.auth.getSession().then(({ data }) => setGuest(Boolean(data.session?.user.is_anonymous))) }, [user])
  const [error, setError] = useState('')
  const { page, setPage, form, setForm, repeat, stage, setStage, closeForm, formToken } = useRoomNavigation(user + ':' + room)
  const [selectedShot, setSelectedShot] = useState<string | null>(null)
  const [previewBeanId, setPreviewBeanId] = useState<string | null>(null)
  useEffect(() => {
    setSelectedShot(null)
    setPreviewBeanId(null)
    document.getElementById('root')?.scrollTo({ top: 0 })
  }, [page, form])
  const [historyFilter, setHistoryFilter] = useState({ ...emptyHistoryFilter })
  const [historyOptionsRequested, setHistoryOptionsRequested] = useState(false)
  const homeOpen = !form && page === 'home'
  const homeDay = useLocalDay(homeOpen)
  const historyOpen = !form && page === 'history'
  const beansOpen = !form && page === 'beans'
  const settingsOpen = !form && page === 'settings'
  const { data, error: roomError, changed: roomChanged, reconnect, refreshSettings, refreshProfiles, refreshBeans,
    refreshNeeded, inventoryReady, settingsReady, brewReady } = useRoomData(user, room, online, {
    settings: settingsOpen && !guest, inventory: Boolean(form || beansOpen), brew: Boolean(form), details: Boolean(selectedShot || previewBeanId),
  })
  const canWrite = !guest || data?.room.guests_can_write === true
  const brewSession = form ? formToken ?? 'open' : undefined
  const views = useShotViews(user, room, online, historyFilter, homeOpen,
    historyOpen, repeat && stage === 4 ? undefined : brewSession, beansOpen, historyOptionsRequested, previewBeanId)
  const [preparedForm, setPreparedForm] = useState<string>()
  useEffect(() => {
    if (brewSession && (!online || (brewReady && (repeat || views.brew.fresh)))) setPreparedForm(brewSession)
  }, [brewSession, brewReady, online, repeat, views.brew.fresh])
  const { changed: shotChanged, refreshRecent, markStale } = views
  const activeView = useRef({ historyOpen, beansOpen, settingsOpen })
  useEffect(() => { activeView.current = { historyOpen, beansOpen, settingsOpen } }, [historyOpen, beansOpen, settingsOpen])
  const active = useRef(false)
  const [deletions, setDeletions] = useState<{ shot: Shot; saving: boolean }[]>([])
  const deleteTimers = useRef(new Map<string, number>())
  useEffect(() => () => {
    for (const timer of deleteTimers.current.values()) window.clearTimeout(timer)
    deleteTimers.current.clear()
  }, [])

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const lastSynced = useRef(synced)
  useEffect(() => {
    if (lastSynced.current === synced) return
    lastSynced.current = synced
    for (const shot of synced) if (shot.room_id === room) shotChanged(shot, shot.id)
  }, [room, shotChanged, synced])

  useEffect(() => {
    if (!online) return
    const channel = api.channel('room-' + room)
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'shots', filter: 'room_id=eq.' + room }, event => {
      const row = event.new as Partial<Shot> & { deleted_at?: string | null }
      const id = row.id ?? (event.old as Partial<Shot>).id
      if (id) shotChanged(row.version == null ? undefined : row as Shot, id, event.eventType === 'DELETE' || Boolean(row.deleted_at))
    })
    const watched = {
      rooms: 'access', members: 'access', grinders: 'grinders', baskets: 'baskets', profiles: 'profiles',
      beans: 'beans', bean_packages: 'packages', package_adjustments: 'adjustments',
    } satisfies Record<string, RoomPart>
    for (const [table, part] of Object.entries(watched)) {
      channel.on('postgres_changes', {
        event: '*', schema: 'public', table, filter: (table === 'rooms' ? 'id' : 'room_id') + '=eq.' + room,
      }, () => {
        roomChanged(part)
        if (part === 'packages' || part === 'adjustments' || part === 'beans') markStale()
      })
    }
    let subscribed = false
    let connectedBefore = false
    channel.subscribe(status => {
      subscribed = status === 'SUBSCRIBED'
      if (!subscribed) return
      if (connectedBefore) { void reconnect(); void refreshRecent(); markStale() }
      connectedBefore = true
    })
    function resume() {
      if (document.hidden) return
      void refreshRecent()
      if (activeView.current.historyOpen || activeView.current.beansOpen) markStale()
      if (!subscribed && activeView.current.settingsOpen) roomChanged('access')
    }
    let ticks = 0
    const timer = window.setInterval(() => {
      ticks++
      // Small version check also catches soft deletes no longer visible to other members.
      if (!document.hidden && (!subscribed || ticks % 4 === 0)) resume()
    }, 15000)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      void api.removeChannel(channel)
    }
  }, [markStale, online, reconnect, refreshRecent, room, roomChanged, shotChanged])

  async function save(fields: ShotFields, importKey: string | null) {
    if (data?.packages) {
      const editing = form && form !== true ? form : undefined
      fields = { ...fields, package_id: editing && (fields.bean_id ?? null) === (editing.bean_id ?? null)
        ? editing.package_id ?? null : packageForShot(data.packages, fields.bean_id, fields.brewed_at)?.id ?? null }
    }
    if (form && form !== true) {
      if (!navigator.onLine) throw new DiaryError('Zum Bearbeiten brauchst du eine Internetverbindung.')
      const result = await api.from('shots').update(fields).eq('id', form.id).eq('version', form.version)
        .select('*').maybeSingle<Shot>()
      if (result.error) throw result.error
      if (!result.data) {
        await refreshRecent()
        markStale()
        throw new DiaryError('Der Bezug wurde inzwischen geändert. Schließe das Formular und öffne den aktuellen Eintrag.')
      }
      shotChanged(result.data, result.data.id)
    } else {
      if (importKey && !data?.room.gaggimate) throw new DiaryError('GaggiMate ist in diesem Raum ausgeschaltet.')
      const author = data?.members.find(member => member.user_id === user)?.name
      if (!author) throw new DiaryError('Du hast keinen Zugriff mehr auf diesen Raum.')
      await savePending({ user, author, shot: { ...fields, id: crypto.randomUUID(), room_id: room, import_key: importKey } })
    }
    closeForm('home')
    await synchronize()
  }

  async function updateFeedback(shot: Shot, fields: Partial<ShotFields>) {
    if (!canWrite) throw new DiaryError('Gäste dürfen in diesem Raum nur lesen.')
    if (shot.author_id !== user) throw new DiaryError('Du kannst nur eigene Bezüge ändern.')
    if (!navigator.onLine) throw new DiaryError('Zum Speichern brauchst du eine Internetverbindung.')
    const result = await api.from('shots').update(fields).eq('id', shot.id).eq('version', shot.version).select('*').maybeSingle<Shot>()
    if (result.error) {
      if (['42703', 'PGRST204'].includes(result.error.code)) throw new DiaryError('Die Bewertungsfunktion muss noch in der Datenbank eingerichtet werden.')
      throw result.error
    }
    if (!result.data) { await refreshRecent(); markStale(); throw new DiaryError('Der Bezug wurde inzwischen geändert. Bitte prüfe deine Angaben erneut.') }
    shotChanged(result.data, shot.id)
  }

  async function deleteShot(shot: Shot) {
    if (!navigator.onLine || shot.author_id !== user || deleteTimers.current.has(shot.id)) return
    setDeletions(previous => [...previous, { shot, saving: false }])
    const timer = window.setTimeout(async () => {
      deleteTimers.current.delete(shot.id)
      setDeletions(previous => previous.map(entry => entry.shot.id === shot.id ? { ...entry, saving: true } : entry))
      try {
        if (!navigator.onLine) throw new Error('offline')
        const result = await api.from('shots').update({ deleted_at: new Date().toISOString() })
          .eq('id', shot.id).eq('version', shot.version).select('id').maybeSingle()
        if (result.error || !result.data) throw new Error('delete failed')
        shotChanged(undefined, shot.id, true)
      } catch {
        await refreshRecent()
        markStale()
        if (active.current) setError('Der Bezug konnte nicht gelöscht werden. Prüfe den aktuellen Stand und versuche es erneut.')
      } finally {
        deleteTimers.current.delete(shot.id)
        if (active.current) setDeletions(previous => previous.filter(entry => entry.shot.id !== shot.id))
      }
    }, 8000)
    deleteTimers.current.set(shot.id, timer)
  }

  function undoDelete(id: string) {
    const entry = deletions.find(entry => entry.shot.id === id)
    if (!entry || entry.saving || !deleteTimers.current.has(id)) return
    window.clearTimeout(deleteTimers.current.get(id))
    deleteTimers.current.delete(id)
    setDeletions(previous => previous.filter(entry => entry.shot.id !== id))
  }

  async function discardPending(item: Pending) {
    if (!confirm('Den lokal gespeicherten Bezug verwerfen?')) return
    try {
      await removePending(user, item.shot.id)
      await synchronize()
    } catch { setError('Der lokale Bezug konnte nicht entfernt werden.') }
  }

  const queued = pending.filter(item => item.shot.room_id === room)
  if (!data) return <section className="panel"><Notice>{error || roomError || (online ? 'Raum wird geladen …' : 'Dieser Raum wurde auf diesem Gerät noch nicht geladen.')}</Notice>
    <ul className="admin-list">{queued.map(item => <li key={item.shot.id}>
      <span>{timestamp.format(new Date(item.shot.brewed_at))}<small>{item.error || 'Wartet auf Synchronisierung'}</small></span>
      {item.error && <button onClick={() => void discardPending(item)}>Verwerfen</button>}
    </li>)}</ul></section>
  const admin = !guest && data.members.some(member => member.user_id === user && member.admin)
  const localShots = queued.map(item => ({ ...item.shot, author_name: item.author, author_id: user, version: 0 }))
  const validLocalShots = localShots.filter(shot => !queued.some(item => item.shot.id === shot.id && item.error))
  const visible = <T extends { id: string },>(shots: T[]) => shots.filter(shot => !deletions.some(entry => entry.shot.id === shot.id))
  const recentShots = views.recent ?? data.shots.slice(0, homeShotLimit)
  const homeWaiting = homeOpen && online && !views.recent && !data.shots.length
  const homeShots = visible(mergeShots(recentShots, localShots)).slice(0, homeShotLimit)
  const yesterday = localMidnight(new Date(homeDay), -1)
  const tomorrow = localMidnight(new Date(homeDay), 1)
  const homeCards = homeShots.map(shot => {
    const time = Date.parse(shot.brewed_at)
    if (time >= tomorrow) return { shot, heading: 'Zukünftige Bezüge' }
    if (time >= homeDay) return { shot, heading: 'Heute' }
    return { shot, heading: time >= yesterday ? 'Gestern' : 'Letzte Bezüge' }
  })
  const offlineHistory = historyOpen && !online
    ? filterHistory(mergeShots(views.offlineHistory, mergeShots(data.shots, recentShots)), data.beans ?? [], historyFilter) : []
  const historyLocal = historyOpen ? filterHistory(localShots, data.beans ?? [], historyFilter) : []
  const historyShots = historyOpen ? visible(mergeShots(online
    ? views.history.result?.shots ?? [] : offlineHistory.slice(0, views.history.offlineLimit), historyLocal)) : []
  const moreHistory = online ? views.history.result?.more : offlineHistory.length > views.history.offlineLimit
  const previewBean = data.beans?.find(bean => bean.id === previewBeanId)
  const beanShots = previewBean ? visible(mergeShots(
    online ? views.beanRecent.result?.shots ?? recentShots
      : mergeShots(views.beanRecent.result?.shots ?? [], mergeShots(views.offlineHistory, mergeShots(data.shots, recentShots))),
    validLocalShots,
  )).filter(shot => shot.bean_id === previewBean.id).slice(0, beanShotLimit) : []
  const detailShot = (previewBean ? beanShots : historyOpen ? historyShots : homeShots).find(shot => shot.id === selectedShot)
  const brewContext = views.brew.result?.shots ?? []
  const brewShots = form ? visible(mergeShots(online ? brewContext : mergeShots(brewContext, recentShots), validLocalShots)) : []
  const storedUsage = beansOpen ? views.usage.result?.shots ?? (!online ? data.shots : []) : []
  const usageShots = visible([...storedUsage, ...validLocalShots.filter(shot => !storedUsage.some(item => item.id === shot.id))])
  function changeHistoryFilter(value: typeof historyFilter) {
    setSelectedShot(null)
    views.history.reset()
    setHistoryFilter(value)
    document.getElementById('root')?.scrollTo({ top: 0 })
  }
  const renderCard = (shot: Shot) => {
    const item = queued.find(entry => entry.shot.id === shot.id)
    const bean = data.beans?.find(bean => bean.id === shot.bean_id)
    const pressure = shot.pressure_text || (shot.max_pressure == null ? '' : formatNumber(shot.max_pressure) + ' bar')
    const repeatShot = canWrite ? () => setForm(true, shot) : undefined
    return <SwipeActions key={shot.id}
      onDelete={!item && shot.author_id === user && online ? () => void deleteShot(shot) : undefined}
      onRight={repeatShot ? { label: 'Wiederholen', icon: <ReloadIcon />, run: repeatShot } : undefined}>
      <article className="panel entry history-entry" tabIndex={0} aria-haspopup="dialog"
        aria-label={`Bezug von ${shot.author_name} öffnen`} aria-keyshortcuts={repeatShot ? 'ArrowRight' : undefined}
        aria-description={repeatShot ? 'Pfeil rechts: Bezug wiederholen' : undefined}
        onKeyDown={event => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedShot(shot.id) }
          if (event.key === 'ArrowRight' && repeatShot) { event.preventDefault(); repeatShot() }
        }} onClick={event => {
      if ((event.target as Element).closest('button, a, input, select, textarea, summary')) return
      setSelectedShot(shot.id)
    }}>
      <div className="entry-summary">
        <div className="entry-heading"><div className="entry-title"><h3>{bean?.name || shot.profile || 'Espresso'}</h3><span className="entry-author"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="12" cy="8" r="3" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></svg>{shot.author_name}</span></div><span className="entry-date" title={timestamp.format(new Date(shot.brewed_at))}><CalendarIcon /><time dateTime={shot.brewed_at}>{shortTimestamp.format(new Date(shot.brewed_at))}</time></span></div>
        {homeOpen && bean ? <button type="button" className="quiet entry-photo entry-bean-preview" data-swipe-trigger
          aria-label={`Letzte Bezüge für ${bean.name}`} aria-haspopup="dialog" onClick={() => setPreviewBeanId(bean.id)}>
          <BeanPhoto bean={bean} />
        </button> : <div className="entry-photo">{bean ? <BeanPhoto bean={bean} /> : <span className="bean-symbol" aria-hidden="true"><Cup /></span>}</div>}
        <div className="entry-copy">
          <p className="meta entry-byline entry-settings"><span title="Mahlgrad" aria-label={`Mahlgrad: ${shot.grind == null ? 'nicht angegeben' : formatNumber(shot.grind)}`}><GrindIcon />{shot.grind == null ? '–' : formatNumber(shot.grind)}</span><span title="Profil"><ProfileIcon />{shot.profile || 'Ohne Profil'}</span>{pressure && <span title="Druck" aria-label={`Druck: ${pressure}`}><PressureIcon />{pressure}</span>}</p>
          <p className="entry-recipe"><span aria-label="Dosis"><BasketIcon />{shot.dose == null ? '–' : formatNumber(shot.dose)} <small>g</small></span><span className="recipe-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h16m-6-6 6 6-6 6" /></svg></span><span aria-label="Output"><Cup />{shot.output == null ? '–' : formatNumber(shot.output)} <small>g</small></span><span className="recipe-divider" aria-hidden="true">·</span><span aria-label="Laufzeit"><TimerIcon />{shot.duration == null ? '–' : formatNumber(shot.duration)} <small>s</small></span></p>
        </div>
      {(shot.note || shot.grind_advice) && <div className="entry-feedback">
      {shot.note && <p className="shot-note">{shot.note}</p>}
      {shot.grind_advice && <p className="meta">Nächster Mahlgrad: {shot.grind_advice === 'coarser' ? 'Gröber' : shot.grind_advice === 'finer' ? 'Feiner' : shot.grind_target != null ? formatNumber(shot.grind_target) : ''}</p>}
      </div>}
      <ShotRatingSummary value={shot.rating ?? null} />
      </div>

      {item && <span className="status">{item.error || 'Wartet auf Synchronisierung'}</span>}
    </article></SwipeActions>
  }
  const renderShotDetails = (shot: Shot) => {
    const item = queued.find(entry => entry.shot.id === shot.id)
    const grinder = data.grinders.find(entry => entry.id === shot.grinder_id)
    const basket = data.baskets.find(entry => entry.id === shot.basket_id)
    const bean = data.beans?.find(bean => bean.id === shot.bean_id)
    const pressure = shot.pressure_text || (shot.max_pressure == null ? '' : formatNumber(shot.max_pressure) + ' bar')
    return <ShotDialog image={bean ? <BeanPhoto bean={bean} /> : <span className="bean-symbol"><BeanIcon /></span>} title={bean?.name || shot.profile || 'Espresso'} onClose={() => setSelectedShot(null)}>
        <p className="meta shot-dialog-line"><CalendarIcon /><span>{shot.author_name} · {timestamp.format(new Date(shot.brewed_at))}</span></p>
        <dl className="shot-dialog-values">{[
          ['Kaffeemenge', <BasketIcon />, shot.dose == null ? '–' : formatNumber(shot.dose) + ' g'],
          ['Output', <Cup />, shot.output == null ? '–' : formatNumber(shot.output) + ' g'],
          ['Laufzeit', <TimerIcon />, shot.duration == null ? '–' : formatNumber(shot.duration) + ' s'],
          ['Mahlgrad', <GrindIcon />, shot.grind == null ? '–' : formatNumber(shot.grind)],
          ['Profil', <ProfileIcon />, shot.profile || 'Ohne Profil'],
        ].map(([label, icon, value]) => <div key={String(label)}><dt>{icon}{label}</dt><dd>{value}</dd></div>)}</dl>
        {pressure && <p className="shot-dialog-line"><PressureIcon /><span>Druck: {pressure}</span></p>}
        <ShotNote key={"note-" + shot.id} note={shot.note} own={shot.author_id === user} available={canWrite && online && !item} onSave={note => updateFeedback(shot, { note })} />
        {shot.grind_advice && <p>Nächster Mahlgrad: {shot.grind_advice === 'coarser' ? 'Gröber' : shot.grind_advice === 'finer' ? 'Feiner' : shot.grind_target != null ? formatNumber(shot.grind_target) : ''}</p>}
        <ShotRating value={shot.rating ?? null} editable={shot.author_id === user && canWrite && online && !item} onChange={rating => updateFeedback(shot, { rating })} />
        {shot.bean_id && grinder && <ShotAdvice key={"advice-" + shot.id} shot={shot} grinder={grinder} editable={shot.author_id === user && online && !item} onSave={fields => updateFeedback(shot, fields)} />}
        {item && <p className="status">{item.error || 'Wartet auf Synchronisierung'}</p>}
        <div className="entry-detail-body">
        <div className="entry-detail-info">
        {shot.temperature != null && <p className="meta">Temperatur: {formatNumber(shot.temperature)} °C</p>}
        {(grinder || basket) && <p className="meta equipment-line">{[
          grinder && grinderName(grinder),
          basket && basket.name,
        ].filter(Boolean).join(' / ')}</p>}
        </div>
        {!item && shot.author_id === user && online && <div className="actions entry-detail-actions"><button className="quiet" aria-label="Bearbeiten" title="Bearbeiten" onClick={() => { setSelectedShot(null); setForm(shot) }}><EditIcon /></button><button className="quiet delete-shot" aria-label="Bezug löschen" title="Löschen" onClick={() => { setSelectedShot(null); void deleteShot(shot) }}><TrashIcon /></button></div>}
        {item?.error && <button className="quiet" onClick={() => void discardPending(item)}>Lokalen Eintrag verwerfen</button>}
      </div></ShotDialog>
  }
  return <div className="room-view">
    {!form && page !== 'home' && <h1 className="page-title">{({ history: 'Verlauf', beans: 'Bohnen', settings: 'Einstellungen' })[page]}</h1>}
    <Notice>{error || roomError || (!homeWaiting && views.recentError)}</Notice>
    {deletions.length > 0 && <div className="undo-deletions" role="region" aria-label="Löschungen rückgängig machen">
      {deletions.map(({ shot, saving }) => <div className="undo-deletion" key={shot.id}>
        <span role="status">{timestamp.format(new Date(shot.brewed_at))}: {saving ? 'Wird gelöscht …' : 'Bezug entfernt · 8 Sekunden zum Rückgängigmachen'}</span>
        <button type="button" disabled={saving} onClick={() => undoDelete(shot.id)}>Rückgängig</button>
      </div>)}
    </div>}
    <div className="room-content" key={form ? 'form' : page}>
    {form ? online && preparedForm !== brewSession ? <section className="panel">
      <Notice>{views.brew.error || roomError || 'Bezug wird vorbereitet …'}</Notice>
      {views.brew.error && <button onClick={views.brew.retry}>Erneut versuchen</button>}
      {roomError && !brewReady && <button onClick={() => void refreshNeeded()}>Raumdaten erneut laden</button>}
      <button onClick={() => setForm(undefined)}>Abbrechen</button>
    </section> : <ShotForm key={formToken} data={{ ...data, shots: brewShots }} user={user}
      refreshProfiles={refreshProfiles} refreshBeans={refreshBeans} repeat={repeat} onBrowseBean={bean => setPreviewBeanId(bean.id)}
      editing={form === true ? undefined : form} draftKey={`espresso-draft:${user}:${room}:${formToken}`} stage={stage} onStageChange={setStage} onSave={save} onClose={() => setForm(undefined)} /> : <>
    {guest && <p className="meta">Gastzugang · {canWrite ? 'Bezüge hinzufügen erlaubt' : 'Nur lesen'}</p>}
    {homeWaiting && <section className="panel">
      <Notice>{views.recentError || 'Bezüge werden geladen …'}</Notice>
      {views.recentError && <button type="button" onClick={() => void refreshRecent()}>Erneut versuchen</button>}
    </section>}
    {homeOpen && !homeWaiting && <section className="home-screen">
      <button className="brew-hero" disabled={!canWrite} onClick={() => { if (canWrite) setForm(true) }}><span className="hero-cup"><Cup /></span><span><small>Zeit für Espresso</small><strong>Neuer Bezug</strong><span>In fünf Schritten zu deinem Kaffee</span></span><b>＋</b></button>

      <div className="home-links"><button onClick={() => setPage('history')}><span><HistoryIcon /></span><strong>Verlauf</strong><small>Bezüge entdecken →</small></button><button onClick={() => setPage('beans')}><span><BeanIcon /></span><strong>Deine Bohnen</strong><small>{data.beans?.length ?? 0} Kaffeesorten →</small></button></div>
      {homeCards[0] && <div className="section-heading"><h2>{homeCards[0].heading}</h2>
        <button className="quiet" onClick={() => setPage('history')}>Alle ansehen →</button></div>}
    </section>}
    {beansOpen && (online && (!views.usage.result || !inventoryReady) ? <section className="panel">
      <Notice>{views.usage.error || 'Bohnenbestand wird geladen …'}</Notice>
      {views.usage.error && <button onClick={views.usage.retry}>Erneut versuchen</button>}
    </section> : <>
      {!online && !views.usage.result && <Notice>Die Verbrauchsdaten wurden auf diesem Gerät noch nicht geladen.</Notice>}
      <Beans data={{ ...data, shots: usageShots }} pendingIds={validLocalShots.map(shot => shot.id)} onBrowse={bean => setPreviewBeanId(bean.id)}
        refresh={async () => { await refreshBeans(); markStale() }} hideHeading />
    </>)}
    {settingsOpen && <><Appearance /><DialSettings user={user} />
      {online && !guest ? settingsReady ? <Admin data={data} refresh={refreshSettings} admin={admin} /> : <section className="panel">
        <Notice>{roomError || 'Raumeinstellungen werden geladen …'}</Notice>
        {roomError && <button type="button" onClick={() => void refreshNeeded()}>Erneut versuchen</button>}
      </section> : <p className="panel">Zum Ändern der Einstellungen brauchst du eine Internetverbindung.</p>}</>}
    {(historyOpen || (homeOpen && !homeWaiting)) && <>
      {historyOpen && <HistoryFilters value={historyFilter} onChange={changeHistoryFilter} onExpand={() => setHistoryOptionsRequested(true)}
        options={views.options ?? historyOptions(mergeShots(historyShots, recentShots))} beans={data.beans ?? []} count={historyShots.length} />}
      <section className="chronicle">
        {historyOpen && online && !views.history.result && !views.history.error && <p className="meta" role="status">Verlauf wird geladen …</p>}
        {historyOpen && !online && <p className="meta">Offline sind nur gespeicherte Bezüge verfügbar.</p>}
        {historyOpen && (views.history.result || !online) && historyShots.length === 0 && <p className="empty">Keine Bezüge gefunden.</p>}
        {page === 'home' && (views.recent || !online) && homeCards.length === 0 && <div className="panel empty"><Cup /><p>In diesem Raum gibt es noch keine Bezüge.</p>
          {canWrite && <button onClick={() => setForm(true)}>Ersten Bezug erfassen</button>}</div>}
        {historyOpen ? <HistoryCards shots={historyShots} selected={selectedShot} renderCard={renderCard} /> : homeCards.flatMap(({ shot, heading }, index) => {
          const card = renderCard(shot)
          if (index === 0 || heading === homeCards[index - 1].heading) return [card]
          return [<div className="section-heading" key={heading}><h2>{heading}</h2></div>, card]
        })}
      </section>
      {historyOpen && (views.history.error ? <div className="history-load-more">
        <Notice>{views.history.error}</Notice>
        <button type="button" onClick={views.history.retry}>Erneut versuchen</button>
      </div> : <HistoryLoadMore more={Boolean(moreHistory)} loading={views.history.loading} loadMore={views.history.loadMore} />)}
    </>}
    {!homeWaiting && <button type="button" className="primary quick-brew" disabled={!canWrite} onClick={() => { if (canWrite) setForm(true) }}><span aria-hidden="true">＋</span> Neuer Bezug</button>}

    </>}
    </div>
    {previewBean && <BeanShotDialog key={previewBean.id} bean={previewBean} baskets={data.baskets} shots={beanShots}
      online={online} loading={online && !views.beanRecent.fresh && !views.beanRecent.error} error={views.beanRecent.error}
      onRetry={views.beanRecent.retry} onShot={shot => setSelectedShot(shot.id)} onClose={() => setPreviewBeanId(null)}
      onRepeat={canWrite ? shot => {
        setPreviewBeanId(null)
        setForm(true, shot)
      } : undefined}
      onHistory={() => {
        setPreviewBeanId(null)
        changeHistoryFilter({ ...emptyHistoryFilter, bean: previewBean.id })
        setHistoryOptionsRequested(true)
        setPage('history')
      }} />}
    {detailShot && renderShotDetails(detailShot)}
    <nav className="bottom-nav" aria-label="Hauptnavigation">{([
      ['home', <Cup />, 'Start'], ['history', <HistoryIcon />, 'Verlauf'], ['beans', <BeanIcon />, 'Bohnen'], ['settings', <SettingsIcon />, 'Einstellungen'],
    ] as const).map(([id, icon, label]) => <button key={id} aria-current={!form && page === id ? 'page' : undefined} onClick={() => setPage(id)}><span aria-hidden="true">{icon}</span><div className="nav-label" title={label}>{label}</div></button>)}</nav>
  </div>
}

function Workspace({ user }: { user: string }) {
  const [rooms, setRooms] = useState<Room[]>([])
  const [current, setCurrent] = useState(() => localStorage.getItem('room-' + user) ?? '')
  const [invitation, setInvitation] = useState(getInvitation)
  const [accountOpen, setAccountOpen] = useState(false)
  const { headerRef, hidden: headerHidden, revealHeader } = useScrollHeader(accountOpen)
  const accountRef = useRef<HTMLDivElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!accountOpen) return
    function dismiss(event: PointerEvent) { if (!accountRef.current?.contains(event.target as Node)) setAccountOpen(false) }
    function escape(event: KeyboardEvent) { if (event.key === 'Escape') { setAccountOpen(false); menuButtonRef.current?.focus() } }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape) }
  }, [accountOpen])
  const [creating, setCreating] = useState(false)
  const [pending, setPending] = useState<Pending[]>([])
  const [online, setOnline] = useState(navigator.onLine)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const syncInProgress = useRef<Promise<Shot[]>>(Promise.resolve([]))
  const [synced, setSynced] = useState<Shot[]>([])

  const synchronize = useCallback(async () => {
    setPending(await pendingShots(user))
    if (!navigator.onLine) return []
    const task = syncInProgress.current.catch(() => {}).then(async () => {
      const shots = await syncPending(user)
      if (shots.length) setSynced(shots)
      setPending(await pendingShots(user))
      return shots
    })
    syncInProgress.current = task
    return task
  }, [user])

  const refreshRooms = useCallback(async () => {
    try {
      if (!navigator.onLine) return
      setRooms(await loadRooms(user))
      setError('')
    } catch { setError('Die Räume konnten nicht aktualisiert werden.') }
    finally { setLoading(false) }
  }, [user])

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const cache = await cachedRooms(user)
        if (active && cache) setRooms(cache)
      } catch {
        if (active) setError('Die Räume konnten auf diesem Gerät nicht geladen werden.')
      }
      if (active) await refreshRooms()
    })()
    function update() {
      setOnline(navigator.onLine)
      void synchronize().catch(() => setError('Die lokalen Bezüge konnten nicht synchronisiert werden.'))
      void refreshRooms()
    }
    void synchronize().catch(() => setError('Die lokalen Bezüge konnten nicht synchronisiert werden.'))
    const visible = () => { if (!document.hidden) update() }
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    document.addEventListener('visibilitychange', visible)
    const timer = window.setInterval(() => {
      if (!document.hidden) void synchronize().catch(() => setError('Die lokalen Bezüge konnten nicht synchronisiert werden.'))
    }, 30000)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [refreshRooms, synchronize, user])

  const selected = rooms.find(room => room.id === current)?.id ?? rooms[0]?.id
  function selectRoom(room: string) {
    setCurrent(room)
    localStorage.setItem('room-' + user, room)
  }

  return <>
    <header className="top" ref={headerRef} data-scroll-hidden={headerHidden} onFocusCapture={revealHeader}><div className="top-inner">
      {selected ? <a className="brand app-brand" href="/" title={rooms.find(room => room.id === selected)?.name}>{rooms.find(room => room.id === selected)?.name}</a> : <span />}
      <div className="actions">{!online && <span className="status">Offline</span>}
        <div className="account-menu-anchor" ref={accountRef} onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setAccountOpen(false)
        }}>
          <button ref={menuButtonRef} className="quiet menu-trigger" aria-label="Menü" aria-controls="account-menu" aria-expanded={accountOpen} onClick={() => setAccountOpen(!accountOpen)}>☰</button>
          {accountOpen && <nav id="account-menu" className="account-menu" aria-label="Konto und Räume">
            <span className="eyebrow">Dein Raum</span>
            {rooms.length > 0 && <label className="menu-room-label"><select aria-label="Raum wechseln" value={selected} onChange={e => { selectRoom(e.target.value); setAccountOpen(false) }}>
              {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
            </select></label>}
            <button disabled={!online} onClick={() => { setCreating(true); setAccountOpen(false) }}>＋ Raum erstellen</button>
            <div className="menu-divider" />
            <button onClick={() => window.location.reload()}>Neu laden <ReloadIcon /></button>
            <button disabled={!online} onClick={() => {
              setAccountOpen(false)
              void api.auth.signOut({ scope: 'local' }).then(({ error: problem }) => {
                if (problem) setError('Du konntest nicht abgemeldet werden.')
              })
            }}>Abmelden <LogoutIcon /></button>
            <div className="menu-divider" />
            <details className="menu-about"><summary>About Espresso Diary</summary><p>Ein gemeinsames Tagebuch für deine Espressobezüge, Bohnen und Rezepte.</p></details>
          </nav>}
        </div>
      </div>
    </div></header>
    <main className="workspace">
      <InstallHelp />
      {!rooms.length && online && <div className="room-bar"><button onClick={() => setCreating(true)}>＋ Raum erstellen</button></div>}
      <Notice>{error}</Notice>
      {online && (creating || invitation) && <RoomForm key={invitation?.id ?? 'create'} invitation={invitation}
        onDone={id => { selectRoom(id); clearInvitation(); setInvitation(null); setCreating(false); void refreshRooms() }}
        onCancel={() => { clearInvitation(); setInvitation(null); setCreating(false) }} />}
      {selected ? <RoomPhotoUser.Provider value={user}><RoomView key={selected} room={selected} user={user} online={online} pending={pending} synced={synced} synchronize={synchronize} /></RoomPhotoUser.Provider>
        : !creating && !invitation && <div className="panel empty"><Cup /><h1>Deine Räume</h1>
          <p>{loading ? 'Räume werden geladen …' : online ? 'Erstelle einen Raum oder öffne einen Einladungslink.' : 'Auf diesem Gerät ist noch kein Raum offline verfügbar.'}</p></div>}
      {pending.filter(item => !rooms.some(room => room.id === item.shot.room_id)).map(item =>
        <div className="panel orphan" key={item.shot.id}>
          <span>{timestamp.format(new Date(item.shot.brewed_at))} · {item.error || 'Wartet auf Synchronisierung'}</span>
          {item.error && <button className="quiet" onClick={() => {
            if (confirm('Den lokal gespeicherten Bezug verwerfen?')) {
              void removePending(user, item.shot.id).then(synchronize).catch(() => setError('Der lokale Bezug konnte nicht entfernt werden.'))
            }
          }}>Verwerfen</button>}
        </div>)}
    </main>
  </>
}

function App() {
  const [user, setUser] = useState<string | null | undefined>()
  useEffect(() => {
    const accountKey = 'last-signed-in-account'
    if (!navigator.onLine) setUser(localStorage.getItem(accountKey))
    const { data } = api.auth.onAuthStateChange((event, session) => {
      if (session) localStorage.setItem(accountKey, session.user.id)
      if (event === 'SIGNED_OUT') localStorage.removeItem(accountKey)
      setUser(session?.user.id ?? (navigator.onLine ? null : localStorage.getItem(accountKey)))
    })
    function reconnect() {
      void api.auth.getSession().then(({ data: current, error }) => {
        if (!error) setUser(current.session?.user.id ?? null)
      })
    }
    window.addEventListener('online', reconnect)
    return () => {
      data.subscription.unsubscribe()
      window.removeEventListener('online', reconnect)
    }
  }, [])
  if (user === undefined) return <main className="workspace"><p role="status">Espresso Diary wird geöffnet …</p></main>
  return user ? <Workspace key={user} user={user} /> : <Login />
}

createRoot(document.getElementById('root')!).render(<><GlassEffects /><App /></>)
