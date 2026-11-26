import { useEffect, useState } from 'react'
export function GuestQr({ url }: { url: string }) {
 const [image, setImage] = useState('')
 const [error, setError] = useState('')
 useEffect(() => { let active = true; setImage(''); setError(''); void import('qrcode').then(qr => qr.toDataURL(url, { width: 768, margin: 4, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } })).then(image => { if (active) setImage(image) }).catch(() => { if (active) setError('QR-Code konnte nicht erstellt werden.') }); return () => { active = false } }, [url])
 return <div className="guest-qr">{image ? <><img src={image} width="224" height="224" alt="QR-Code zum passwortfreien Gastzugang" /><a href={image} download="espresso-gastzugang.png">QR-Code herunterladen</a><small>Für einen Ausdruck neben der Maschine. Der Code gilt bis zum Widerrufen des Gastlinks.</small></> : <p role="status">{error || 'QR-Code wird erstellt …'}</p>}</div>
}
