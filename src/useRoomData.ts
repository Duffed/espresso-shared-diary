import { useCallback, useEffect, useRef, useState } from 'react'
import { cachedRoom, inventoryParts, loadRoomParts, roomBasics, type RoomPart } from './data'
import { DiaryError, type RoomData } from './model'
import { errorText } from './ui'

export function useRoomData(user: string, room: string, online: boolean, settings: boolean, inventory: boolean) {
  const [data, setData] = useState<RoomData>()
  const [error, setError] = useState('')
  const active = useRef(false)
  const loaded = useRef(new Set<RoomPart>())
  const queue = useRef(Promise.resolve())
  const scopes = useRef({ settings, inventory })
  useEffect(() => { scopes.current = { settings, inventory } }, [settings, inventory])

  const refresh = useCallback((parts: readonly RoomPart[], onlyMissing = false) => {
    if (!navigator.onLine) return Promise.resolve()
    // Merge related changes into the stored snapshot in request order.
    const task = queue.current.then(async () => {
      if (!active.current) return
      const requested = onlyMissing ? parts.filter(part => !loaded.current.has(part)) : parts
      if (!requested.length) return
      try {
        const next = await loadRoomParts(user, room, requested)
        requested.forEach(part => loaded.current.add(part))
        if (active.current) { setData(next); setError('') }
      } catch (reason) {
        if (!active.current) return
        if (reason instanceof DiaryError) { loaded.current.clear(); setData(undefined) }
        setError(errorText(reason, 'Der Raum konnte nicht aktualisiert werden.'))
      }
    })
    queue.current = task
    return task
  }, [room, user])

  useEffect(() => {
    active.current = true
    queue.current = cachedRoom(user, room).then(cache => {
      if (active.current && cache) setData(cache)
    }).catch(() => {
      if (active.current) setError('Die Daten auf diesem Gerät konnten nicht geladen werden.')
    })
    return () => { active.current = false }
  }, [room, user])

  useEffect(() => {
    if (!online) return
    void refresh(roomBasics)
  }, [online, refresh])

  useEffect(() => {
    if (!online || !settings) return
    // Membership may change while this device is away from the settings page.
    if (loaded.current.has('access')) void refresh(['access'])
    void refresh(['invites'], true)
  }, [online, refresh, settings])

  useEffect(() => {
    if (online && inventory) void refresh(inventoryParts, true)
  }, [online, refresh, inventory])

  const changed = useCallback((part: RoomPart) => {
    if (inventoryParts.includes(part) && !scopes.current.inventory) {
      loaded.current.delete(part)
    } else if (loaded.current.has(part)) {
      void refresh([part])
    }
  }, [refresh])
  const reconnect = useCallback(() => refresh([
    ...roomBasics, ...(scopes.current.settings ? ['invites' as const] : []),
    ...(scopes.current.inventory ? inventoryParts : []),
  ]), [refresh])
  const refreshSettings = useCallback(() => refresh(['access', 'invites', 'grinders', 'baskets', 'profiles']), [refresh])
  const refreshProfiles = useCallback(() => refresh(['profiles']), [refresh])
  const refreshBeans = useCallback(() => refresh(['beans', ...inventoryParts]), [refresh])
  const inventoryReady = !online || loaded.current.has('packages') || Boolean(error)
  return { data, error, changed, reconnect, refreshSettings, refreshProfiles, refreshBeans, inventoryReady }
}
