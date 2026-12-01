import { createClient } from '@supabase/supabase-js'
import { openDB, type DBSchema } from 'idb'
import type { BeanPackage, PackageAdjustment, Bean, Basket, Grinder, Invite, Member, Pending, Profile, Room, RoomData, Shot, UsageShot } from './model'
import { DiaryError } from './model'
import { dateBoundary, type HistoryFilter, type HistoryOptions } from './historyQuery'

export const configured = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY)
export const api = createClient(
  import.meta.env.VITE_SUPABASE_URL || 'https://example.invalid',
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'unconfigured',
  { auth: { flowType: 'pkce' } },
)

interface DiaryCache extends DBSchema {
  rooms: { key: string; value: Room[] }
  details: { key: [string, string]; value: RoomData }
  pending: { key: [string, string]; value: Pending }
}

interface DiaryViews extends DBSchema {
  shotViews: { key: [string, string, string]; value: { shots: UsageShot[]; more?: boolean } }
  beanPhotos: { key: [string, string, string]; value: Blob }
}

const database = () => openDB<DiaryCache>('espresso-diary', 1, {
  upgrade(db) {
    db.createObjectStore('rooms')
    db.createObjectStore('details')
    db.createObjectStore('pending')
  },
})

let viewDatabase: ReturnType<typeof openDB<DiaryViews>> | undefined
const viewsDatabase = () => viewDatabase ??= openDB<DiaryViews>('espresso-diary-views', 1, {
  upgrade(db) {
    db.createObjectStore('shotViews')
    db.createObjectStore('beanPhotos')
  },
}).catch(reason => {
  viewDatabase = undefined
  throw reason
})

async function clearRoomViews(user: string, remove: (room: string) => boolean) {
  const tx = (await viewsDatabase()).transaction(['shotViews', 'beanPhotos'], 'readwrite')
  for (const name of ['shotViews', 'beanPhotos'] as const) {
    const store = tx.objectStore(name)
    for (const key of await store.getAllKeys()) {
      if (key[0] === user && remove(key[1])) await store.delete(key)
    }
  }
  await tx.done
}

export async function cachedRooms(user: string) {
  return (await database()).get('rooms', user)
}

export async function cachedRoom(user: string, room: string) {
  return (await database()).get('details', [user, room])
}

export async function loadRooms(user: string) {
  const { data, error } = await api.from('rooms').select('*').order('name').returns<Room[]>()
  if (error) throw error
  const db = await database()
  await db.put('rooms', data, user)
  const allowed = new Set(data.map(room => room.id))
  const keys = await db.getAllKeys('details')
  await Promise.all(keys.filter(([owner, room]) => owner === user && !allowed.has(room)).map(key => db.delete('details', key)))
  await clearRoomViews(user, room => !allowed.has(room)).catch(() => {})
  return data
}

async function attachPhotos<T extends Grinder | Basket>(items: T[], previous: T[]) {
  const saved = new Map(previous.map(item => [item.photo_path, item.photo]))
  return Promise.all(items.map(async item => {
    if (!item.photo_path) return item
    const old = saved.get(item.photo_path)
    if (old) return { ...item, photo: old }
    const { data } = await api.storage.from('equipment').download(item.photo_path)
    return data ? { ...item, photo: data } : item
  }))
}

export type RoomPart = 'access' | 'invites' | 'grinders' | 'baskets' | 'profiles' | 'beans' | 'packages' | 'adjustments'
export const roomBasics: RoomPart[] = ['access', 'grinders', 'baskets', 'profiles', 'beans']
export const inventoryParts: RoomPart[] = ['packages', 'adjustments']

export async function loadRoomParts(user: string, roomId: string, parts: readonly RoomPart[]) {
  const db = await database()
  const previous = await db.get('details', [user, roomId])
  const wanted = new Set(previous ? parts : [...roomBasics, ...parts])
  const get = <T>(part: RoomPart, request: PromiseLike<{ data: T | null; error: { code: string } | null }>, optional = false) =>
    wanted.has(part) ? Promise.resolve(request).then(result => {
      if (result.error && !(optional && ['42P01', 'PGRST205'].includes(result.error.code))) throw result.error
      return result.data ?? undefined
    }) : Promise.resolve(undefined)
  const [room, members, invites, grinders, baskets, profiles, beans, packages, adjustments] = await Promise.all([
    get('access', api.from('rooms').select('*').eq('id', roomId).maybeSingle<Room>()),
    get('access', api.from('members').select('*').eq('room_id', roomId).order('name').returns<Member[]>()),
    get('invites', api.from('invites').select('*').eq('room_id', roomId).order('expires_at', { ascending: false }).returns<Invite[]>()),
    get('grinders', api.from('grinders').select('*').eq('room_id', roomId).order('brand').returns<Grinder[]>()),
    get('baskets', api.from('baskets').select('*').eq('room_id', roomId).order('name').returns<Basket[]>()),
    get('profiles', api.from('profiles').select('*').eq('room_id', roomId).order('sort_order').order('name').order('id').returns<Profile[]>()),
    get('beans', api.from('beans').select('*').eq('room_id', roomId).order('name').returns<Bean[]>(), true),
    get('packages', api.from('bean_packages').select('*').eq('room_id', roomId).order('opened_at', { ascending: false }).returns<BeanPackage[]>(), true),
    get('adjustments', api.from('package_adjustments').select('*').eq('room_id', roomId).order('created_at').returns<PackageAdjustment[]>(), true),
  ])
  const currentRoom = wanted.has('access') ? room : previous?.room
  const currentMembers = wanted.has('access') ? members : previous?.members
  if (!currentRoom || !currentMembers?.some(member => member.user_id === user)) {
    await db.delete('details', [user, roomId])
    await clearRoomViews(user, room => room === roomId).catch(() => {})
    throw new DiaryError('Du hast keinen Zugriff mehr auf diesen Raum.')
  }
  const [grindersWithPhotos, basketsWithPhotos] = await Promise.all([
    grinders && attachPhotos(grinders, previous?.grinders ?? []),
    baskets && attachPhotos(baskets, previous?.baskets ?? []),
  ])
  const savedBeanPhotos = new Map(previous?.beans?.map(bean => [bean.photo_path, bean.photo]))
  const beansWithPhotos = beans?.map(bean => {
    const photo = savedBeanPhotos.get(bean.photo_path)
    return photo ? { ...bean, photo } : bean
  })
  const data: RoomData = {
    room: currentRoom, members: currentMembers, invites: invites ?? previous?.invites ?? [],
    grinders: grindersWithPhotos ?? previous?.grinders ?? [], baskets: basketsWithPhotos ?? previous?.baskets ?? [],
    profiles: profiles ?? previous?.profiles ?? [], beans: beansWithPhotos ?? previous?.beans ?? [],
    packages: wanted.has('packages') ? packages : previous?.packages,
    packageAdjustments: adjustments ?? previous?.packageAdjustments ?? [],
    shots: [],
  }
  await db.put('details', data, [user, roomId])
  return data
}

const photoRequests = new Map<string, Promise<Blob | undefined>>()

export function loadBeanPhoto(user: string, room: string, path: string) {
  const key = JSON.stringify([user, room, path])
  const existing = photoRequests.get(key)
  if (existing) return existing
  const request = (async () => {
    const db = await viewsDatabase()
    const cached = await db.get('beanPhotos', [user, room, path])
    if (cached || !navigator.onLine) return cached
    const response = await api.storage.from('bean-photos').download(path)
    if (response.data) await db.put('beanPhotos', response.data, [user, room, path]).catch(() => {})
    return response.data ?? undefined
  })().finally(() => photoRequests.delete(key))
  photoRequests.set(key, request)
  return request
}

export const homeShotLimit = 10
export const historyPageSize = 20

export async function cachedShotView<T extends UsageShot>(user: string, room: string, view: string) {
  return (await viewsDatabase()).get('shotViews', [user, room, view]) as Promise<{ shots: T[]; more?: boolean } | undefined>
}

export async function cacheShotView(user: string, room: string, view: string, shots: UsageShot[], more?: boolean) {
  await (await viewsDatabase()).put('shotViews', { shots, more }, [user, room, view])
}

export async function cachedHistory(user: string, room: string) {
  const keys = IDBKeyRange.bound([user, room, 'history:'], [user, room, 'history;'], false, true)
  const pages = await (await viewsDatabase()).getAll('shotViews', keys)
  return pages.flatMap(page => page.shots as Shot[])
}

function roomShots(room: string) {
  return api.from('shots').select('*').eq('room_id', room).is('deleted_at', null)
    .order('brewed_at', { ascending: false }).order('id')
}

export async function loadRecentShots(room: string, previous?: Shot[]) {
  if (!previous) {
    const result = await roomShots(room).limit(homeShotLimit).returns<Shot[]>()
    if (result.error) throw result.error
    return result.data
  }
  const result = await api.from('shots').select('id,version').eq('room_id', room).is('deleted_at', null)
    .order('brewed_at', { ascending: false }).order('id').limit(homeShotLimit)
    .returns<Pick<Shot, 'id' | 'version'>[]>()
  if (result.error) throw result.error
  if (result.data.length === previous.length && result.data.every((shot, i) =>
    shot.id === previous[i].id && shot.version === previous[i].version)) return previous
  const known = new Map(previous.map(shot => [shot.id, shot]))
  const changed = result.data.filter(shot => known.get(shot.id)?.version !== shot.version)
  if (changed.length) {
    const fresh = await roomShots(room).in('id', changed.map(shot => shot.id)).returns<Shot[]>()
    if (fresh.error) throw fresh.error
    for (const shot of changed) known.delete(shot.id)
    for (const shot of fresh.data) known.set(shot.id, shot)
  }
  return result.data.flatMap(({ id }) => known.get(id) ?? [])
}

export async function loadHistoryPage(room: string, filter: HistoryFilter, page: number, signal: AbortSignal) {
  const start = page * historyPageSize
  const result = await api.rpc('diary_history', {
    target_room: room, search_text: filter.search, bean_filter: filter.bean || null,
    author_filter: filter.author || null, profile_filter: filter.profile || null,
    from_time: filter.from ? dateBoundary(filter.from).toISOString() : null,
    until_time: filter.to ? dateBoundary(filter.to, true).toISOString() : null,
    page_offset: start, page_limit: historyPageSize + 1,
  }).order('brewed_at', { ascending: false }).order('id').abortSignal(signal)
  if (result.error) throw result.error
  const rows = result.data as unknown as Shot[]
  const nextId = rows.at(historyPageSize)?.id
  return { shots: rows.slice(0, historyPageSize), more: Boolean(nextId), nextId }
}

export async function loadHistoryOptions(room: string, signal: AbortSignal) {
  const result = await api.rpc('diary_history_options', { target_room: room }).abortSignal(signal)
  if (result.error) throw result.error
  return result.data as unknown as HistoryOptions
}

export async function loadBrewContext(room: string, signal: AbortSignal) {
  const result = await api.rpc('diary_brew_context', { target_room: room })
    .select('id,room_id,author_id,author_name,version,import_key,brewed_at,bean_id,grinder_id,basket_id,profile,grind,grind_advice,grind_target,dose,output,duration,temperature')
    .order('brewed_at', { ascending: false }).order('id').abortSignal(signal)
  if (result.error) throw result.error
  return result.data as unknown as Shot[]
}

export async function loadUsageShots(room: string, signal: AbortSignal) {
  const shots: UsageShot[] = []
  const pageSize = 500
  for (let start = 0; ; start += pageSize) {
    const page = await api.from('shots').select('id,version,bean_id,package_id,author_id,author_name,brewed_at,dose')
      .eq('room_id', room).is('deleted_at', null).order('brewed_at', { ascending: false }).order('id')
      .range(start, start + pageSize - 1).abortSignal(signal).returns<UsageShot[]>()
    if (page.error) throw page.error
    shots.push(...page.data)
    if (page.data.length < pageSize) return shots
  }
}

export async function pendingShots(user: string) {
  const items = await (await database()).getAll('pending')
  return items.filter(item => item.user === user)
}

export async function savePending(item: Pending) {
  await (await database()).put('pending', item, [item.user, item.shot.id])
}

export async function removePending(user: string, shot: string) {
  await (await database()).delete('pending', [user, shot])
}

export async function syncPending(user: string) {
  const items = await pendingShots(user)
  const synced: Shot[] = []
  for (const item of items.filter(item => !item.error)) {
    const session = await api.auth.getSession()
    if (session.data.session?.user.id !== user || !navigator.onLine) break
    const result = await api.from('shots').insert(item.shot).select('*').maybeSingle<Shot>()
    if (!result.error) {
      if (result.data) synced.push(result.data)
      await removePending(user, item.shot.id)
      continue
    }
    const { code, message } = result.error
    if (/^(22|23|P0001|42501)/.test(code)) {
      const existing = await api.from('shots').select('*').eq('id', item.shot.id).maybeSingle<Shot>()
      if (existing.error) continue
      if (existing.data?.author_id === user) {
        synced.push(existing.data)
        await removePending(user, item.shot.id)
        continue
      }
      await savePending({
        ...item,
        error: code === '23505' ? 'Dieser GaggiMate-Bezug wurde bereits importiert.'
          : code === '42501' || message.includes('author_name') ? 'Der Raum ist für dich nicht mehr verfügbar.'
          : code === '23514' && !message.includes('constraint') ? message
          : 'Die Angaben passen nicht mehr zu den Einstellungen im Raum.',
      })
    }
  }
  return synced
}
