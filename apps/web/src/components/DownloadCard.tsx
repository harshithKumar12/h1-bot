import './DownloadCard.css'
import { AppleIcon, DownloadIcon, WindowsIcon } from './icons'
import type { DownloadLink } from '../api/generated/types'
import type { Platform } from '../platform'

export interface Props {
  readonly platform: Extract<Platform, 'windows' | 'macos'>
  readonly link: DownloadLink | undefined
  readonly detected: boolean
  readonly loading: boolean
}

const DETAILS = {
  windows: {
    label: 'Windows',
    file: 'h1bot-windows-x64.exe',
    requirement: 'Windows 10 or later, 64-bit.',
    Icon: WindowsIcon,
  },
  macos: {
    label: 'macOS',
    file: 'h1bot-macos.dmg',
    requirement: 'macOS 13 or later. The installer fits Apple Silicon and Intel Macs.',
    Icon: AppleIcon,
  },
} as const

/**
 * One installer card (CHECKLIST W3). The detected platform gets the primary
 * styling and the "Your computer" badge, but both stay available: a wrong guess
 * never hides a download.
 *
 * When the control plane has no signed URL yet (the installers ship with the
 * first release, S9), the button says so instead of linking a file that is not
 * there.
 */
export function DownloadCard({ platform, link, detected, loading }: Props) {
  const detail = DETAILS[platform]
  const url = link?.url
  const version = link?.version

  return (
    <article
      className={detected ? 'download-card download-card--detected glass glass--text' : 'download-card glass glass--text'}
      aria-labelledby={`download-${platform}`}
    >
      <div className="download-card__top">
        <detail.Icon size={22} />
        <h2 className="download-card__os" id={`download-${platform}`}>
          {detail.label}
        </h2>
        {detected ? <span className="download-card__badge">Your computer</span> : null}
      </div>

      <p className="download-card__meta">
        {detail.requirement}
        <br />
        {loading ? 'Checking for a published build…' : version ? `Version ${version}.` : 'First build not published yet.'}
      </p>

      <div className="download-card__actions">
        {url ? (
          <a className="button button--primary" href={url} download>
            <DownloadIcon size={18} />
            Download the .{platform === 'windows' ? 'exe' : 'dmg'}
          </a>
        ) : (
          <button className="button button--ghost" type="button" disabled>
            <DownloadIcon size={18} />
            {platform === 'windows' ? 'Windows .exe' : 'macOS .dmg'} not available yet
          </button>
        )}
        {link?.sha256 ? (
          <p className="download-card__hash">SHA-256 {link.sha256}</p>
        ) : (
          <p className="download-card__hash">{detail.file}</p>
        )}
      </div>
    </article>
  )
}
