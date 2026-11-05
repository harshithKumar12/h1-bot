import { useState } from 'react'
import { PageShell } from '../components/PageShell'
import { DownloadCard } from '../components/DownloadCard'
import { ArrowUpRight, DownloadIcon } from '../components/icons'
import { useDownloads } from '../hooks/useDownloads'
import { detectFromBrowser, type DetectedPlatform } from '../platform'
import { hrefFor } from '../router'

/**
 * W3: the download page. The detected OS is presented first, both installers stay
 * reachable, and every link comes from the control plane rather than being typed
 * into the page.
 */
export function DownloadPage() {
  const [detected] = useState<DetectedPlatform>(() => detectFromBrowser())
  const { downloads, loading, error } = useDownloads()

  return (
    <PageShell active={null}>
      <div className="page__head">
        <h1 className="page__title">
          {detected.platform === 'windows'
            ? 'Download H1Bot for Windows.'
            : detected.platform === 'macos'
              ? 'Download H1Bot for macOS.'
              : 'Download H1Bot.'}
        </h1>
        <p className="page__lede">
          {detected.platform === 'unknown'
            ? 'Pick the installer that fits this computer. They are the same app, built for Windows and for macOS.'
            : `This computer looks like ${detected.label}, so that installer is first. The other platform is still here if you need it.`}
        </p>
      </div>

      <div className="download-grid">
        <DownloadCard
          platform="windows"
          link={downloads?.windows}
          detected={detected.platform === 'windows'}
          loading={loading}
        />
        <DownloadCard
          platform="macos"
          link={downloads?.macos}
          detected={detected.platform === 'macos'}
          loading={loading}
        />
      </div>

      {error ? (
        <p className="notice notice--error" style={{ marginTop: '18px' }} role="status">
          {error}
        </p>
      ) : null}

      <section className="panel glass glass--text" style={{ marginTop: '24px' }}>
        <h2 className="panel__title">The installer appears here when the release is live</h2>
        <p className="panel__text">
          This page asks the account server for signed download links. Until the first release is
          published there is no file to link, so the buttons stay disabled rather than pointing at
          something that does not exist.
        </p>
        <p className="panel__text">
          After downloading, the app opens with a sign-in screen. It sends you back to this site to
          authorize the computer, and then you add your model key inside the app.
        </p>
        <div className="inline-actions" style={{ marginTop: '18px' }}>
          <a className="button button--primary" href={hrefFor('downloaded')}>
            <DownloadIcon size={18} />
            What happens after downloading
            <ArrowUpRight size={16} />
          </a>
          <a className="button button--quiet" href={hrefFor('docs')}>
            Read the setup docs
          </a>
        </div>
      </section>
    </PageShell>
  )
}
