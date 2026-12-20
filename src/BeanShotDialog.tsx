import { BeanPhoto } from './Beans'
import { ReloadIcon } from './Icons'
import { ShotDialog } from './ShotDialog'
import { SwipeActions } from './SwipeActions'
import { formatNumber, type Basket, type Bean, type Shot } from './model'
import { Notice } from './ui'

const shotTime = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const grams = (value: number | null) => value == null ? '–' : formatNumber(value) + ' g'

export function BeanShotDialog({ bean, baskets, shots, loading, error, online, onClose, onShot, onRepeat, onHistory, onRetry }: {
  bean: Bean; baskets: Basket[]; shots: Shot[]; loading: boolean; error: string; online: boolean
  onClose: () => void; onShot: (shot: Shot) => void; onRepeat?: (shot: Shot) => void; onHistory: () => void; onRetry: () => void
}) {
  return <ShotDialog className="bean-shot-dialog" title={bean.name} subtitle="Letzte Bezüge" image={<BeanPhoto bean={bean} />} onClose={onClose}>
    {error && <div className="bean-shot-message"><Notice>{error}</Notice><button type="button" onClick={onRetry}>Erneut versuchen</button></div>}
    {!online && <p className="meta">Offline sind nur gespeicherte Bezüge sichtbar.</p>}
    {shots.length === 0 && !error && <p role="status" className="empty">
      {loading ? 'Bezüge werden geladen …' : online ? 'Für diese Bohne gibt es noch keine Bezüge.' : 'Auf diesem Gerät sind keine Bezüge dieser Bohne gespeichert.'}
    </p>}
    {onRepeat && shots.length > 0 && <p className="meta">Zum Wiederholen nach rechts wischen.</p>}
    {shots.length > 0 && <ul className="bean-shot-list">{shots.map(shot => {
      const basket = shot.basket_id ? baskets.find(value => value.id === shot.basket_id)?.name ?? 'Unbekanntes Sieb' : 'Ohne Sieb'
      const time = shotTime.format(new Date(shot.brewed_at))
      return <li key={shot.id}><SwipeActions
        onRight={onRepeat ? { label: 'Wiederholen', icon: <ReloadIcon />, run: () => onRepeat(shot) } : undefined}>
        <button type="button" className="bean-shot-row" data-swipe-trigger aria-haspopup="dialog"
          aria-keyshortcuts={onRepeat ? 'ArrowRight' : undefined}
          aria-description={onRepeat ? 'Pfeil rechts: Bezug wiederholen' : undefined}
          onKeyDown={event => {
            if (event.key === 'ArrowRight' && onRepeat) {
              event.preventDefault()
              onRepeat(shot)
            }
          }} onClick={() => onShot(shot)}>
          <strong className="bean-shot-amount">{grams(shot.dose)} → {grams(shot.output)}</strong>
          <span className="bean-shot-settings">
            <span>{basket}</span><span>{shot.profile || 'Ohne Profil'}</span><span>Mahlgrad {shot.grind == null ? '–' : formatNumber(shot.grind)}</span>
          </span>
          <span className="bean-shot-meta"><time dateTime={shot.brewed_at}>{time}</time><span>{shot.author_name}</span></span>
          <span className="bean-shot-chevron" aria-hidden="true">›</span>
        </button>
      </SwipeActions></li>
    })}</ul>}
    <div className="actions bean-shot-actions"><button type="button" onClick={onHistory}>Alle Bezüge</button></div>
  </ShotDialog>
}
