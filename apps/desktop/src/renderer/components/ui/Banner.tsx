import type { BannerModel } from '../../lib/plan'
import { Icon } from './Icon'

export interface Props {
  readonly banner: BannerModel
  readonly onManagePlan?: () => void
}

export function Banner({ banner, onManagePlan }: Props) {
  return (
    <div className={`banner banner--${banner.tone}`} role="status">
      <Icon name={banner.tone === 'danger' ? 'alert' : 'wifi-off'} size={18} />
      <div className="banner__body">
        <p className="banner__title">{banner.title}</p>
        {banner.body === undefined ? null : <p className="banner__text">{banner.body}</p>}
      </div>
      {banner.actionLabel === undefined || onManagePlan === undefined ? null : (
        <button type="button" className="btn btn--ghost btn--sm" onClick={onManagePlan}>
          {banner.actionLabel}
          <Icon name="external" size={14} />
        </button>
      )}
    </div>
  )
}
