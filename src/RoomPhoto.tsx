import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { loadRoomPhoto, type RoomPhotoBucket } from './data'
import { Photo } from './ui'

export const RoomPhotoUser = createContext('')

type PhotoSource = { room_id: string; photo_path?: string | null; photo?: Blob }

export function useRoomPhoto(bucket: RoomPhotoBucket, source: PhotoSource | undefined, eager = false) {
  const user = useContext(RoomPhotoUser)
  const element = useRef<HTMLSpanElement>(null)
  const { photo_path: path, photo, room_id: room } = source ?? {}
  const key = JSON.stringify([user, room, bucket, path])
  const [loaded, setLoaded] = useState<{ key: string; photo: Blob }>()

  useEffect(() => {
    if (!user || !room || !path || photo) return
    let active = true
    let seen = false
    const fetchPhoto = () => {
      seen = true
      void loadRoomPhoto(user, room, bucket, path).then(result => {
        if (active && result) setLoaded({ key, photo: result })
      }).catch(() => {})
    }
    let observer: IntersectionObserver | undefined
    if (!eager && element.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer?.disconnect()
        fetchPhoto()
      }, { rootMargin: '120px' })
      observer.observe(element.current)
    } else fetchPhoto()
    const retry = () => { if (seen) fetchPhoto() }
    window.addEventListener('online', retry)
    return () => { active = false; observer?.disconnect(); window.removeEventListener('online', retry) }
  }, [bucket, eager, key, path, photo, room, user])

  return { element, photo: photo ?? (loaded?.key === key ? loaded.photo : undefined) }
}

export function EquipmentPhoto({ item, url }: { item: PhotoSource; url?: string | null }) {
  const { element, photo } = useRoomPhoto('equipment', item)
  return <Photo photo={photo} url={url} elementRef={element} />
}
