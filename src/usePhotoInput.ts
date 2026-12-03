import { useCallback, useEffect, useRef, useState } from 'react'
import { preparePhoto } from './photoUpload'
import { errorText } from './ui'

export function usePhotoInput(busy: boolean, onPhoto: (file: File) => void, onError: (message: string) => void) {
  const [preparing, setPreparing] = useState(false)
  const pending = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const choosePhoto = useCallback((file: File) => {
    if (busy || pending.current) return
    pending.current = true
    setPreparing(true)
    onError('')
    void preparePhoto(file).then(photo => {
      if (active.current) onPhoto(photo)
    }).catch(reason => {
      if (active.current) onError(errorText(reason, 'Das Bild konnte nicht gelesen werden.'))
    }).finally(() => {
      pending.current = false
      if (active.current) setPreparing(false)
    })
  }, [busy, onError, onPhoto])

  useEffect(() => {
    function paste(event: ClipboardEvent) {
      const item = Array.from(event.clipboardData?.items ?? []).find(item => item.kind === 'file' && item.type.startsWith('image/'))
      if (!item) return
      event.preventDefault()
      const file = item.getAsFile()
      if (file) choosePhoto(file)
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [choosePhoto])
  return { choosePhoto, preparing }
}
