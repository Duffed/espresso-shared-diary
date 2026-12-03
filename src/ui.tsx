import { useEffect, useState, type ReactNode, type Ref } from 'react'
import { transparentBasket } from './basketAssets'
import { DiaryError } from './model'

export function errorText(error: unknown, fallback = 'Das hat nicht geklappt. Bitte versuche es erneut.') {
  if (error instanceof DiaryError) return error.message
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      && /^(Dieser Gastlink|Bitte öffne diesen Link|Diese Einladung|Dieses Profil|Die Empfehlung|Die Profilliste|Nur Raummitglieder|Nur Raum-Admins|Das Mitglied|Der Mahlgrad|GaggiMate ist|Der Öffnungszeitpunkt|Die Restübernahme|Die aktive Packung|Die neue Packung|Die Packung|Diese Packung|Bitte die Bohne|Prüfe Packungsmenge|Prüfe den gemessenen|Wähle den Umgang)/.test(error.message)) return error.message
  return fallback
}

export function Notice({ children }: { children: ReactNode }) {
  return children ? <p className="notice" role="status">{children}</p> : null
}

const photoUrls = new WeakMap<Blob, { url: string; references: number }>()

export function Photo({ photo, url, className = '', elementRef }: { photo?: Blob; url?: string | null; className?: string; elementRef?: Ref<HTMLSpanElement> }) {
  const [local, setLocal] = useState<string>()
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    if (!photo) { setLocal(undefined); return }
    const shared = photoUrls.get(photo) ?? { url: URL.createObjectURL(photo), references: 0 }
    photoUrls.set(photo, shared)
    shared.references++
    setLocal(shared.url)
    let active = true
    void transparentBasket(photo).then(url => { if (active && url) setLocal(url) }).catch(() => {})
    return () => {
      active = false
      shared.references--
      if (shared.references === 0) {
        URL.revokeObjectURL(shared.url)
        photoUrls.delete(photo)
      }
    }
  }, [photo])
  const src = local ?? url
  useEffect(() => setBroken(false), [src])
  return <span ref={elementRef} className={'photo ' + className} aria-hidden="true">
    {src && !broken ? <img src={src} alt="" decoding="async" loading={photo ? undefined : 'lazy'} referrerPolicy="no-referrer" onError={() => setBroken(true)} /> :
      <span className="photo-placeholder">◉</span>}
  </span>
}
