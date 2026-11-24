import { OPENSCAD_DOWNLOAD_PAGE, openscadStatusText } from '@shared/openscad'
import type { OpenscadStatus } from '@shared/openscad'

interface Props {
  status: OpenscadStatus | null
  onRetry(): void
}

export const openOpenscadDownloadPage = (): void => {
  window.open(OPENSCAD_DOWNLOAD_PAGE)
}

export function OpenscadNotice({ status, onRetry }: Props) {
  if (!status || status.state === 'ready') return null
  const working = status.state === 'downloading'
  return (
    <div className={`openscad-notice ${status.state}`} role="status">
      {working && <span className="render-dot" />}
      <span>{openscadStatusText(status)}</span>
      {status.state === 'failed' && <button onClick={onRetry}>Retry</button>}
      {!working && (
        <button className="link" onClick={openOpenscadDownloadPage}>
          Open the download page
        </button>
      )}
    </div>
  )
}
