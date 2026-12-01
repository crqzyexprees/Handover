/**
 * Offers a newer Handover: install it (download, verify, swap the AppImage,
 * restart) or put it off until the next start.
 */
export default function UpdateBanner({ update, status, progress, errorText, onInstall, onLater }) {
  const installing = status === 'installing'
  const percent = progress == null ? null : Math.round(progress * 100)
  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-40 w-[340px] rounded-md border border-ui-accent/60 bg-ui-panel p-3 text-xs text-ui-fg shadow-2xl"
    >
      <div className="mb-1 text-sm font-semibold text-ui-strong">
        Handover {update.version} is available
      </div>
      <p className="mb-2 text-ui-muted">
        You have {update.currentVersion}. Installing restarts the app; your terminals keep running.
      </p>
      {installing ? (
        <div className="mb-1">
          <div className="mb-1 text-ui-muted">
            {percent === 100 ? 'Installing…' : percent == null ? 'Downloading…' : `Downloading… ${percent}%`}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded bg-ui-active">
            <div
              className="h-full bg-ui-accent transition-[width]"
              style={{ width: `${percent ?? 15}%` }}
            />
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onInstall}
            className="rounded border border-ui-accent bg-ui-accent-bg px-3 py-1 font-medium text-ui-strong hover:bg-ui-hover"
          >
            {status === 'error' ? 'Try again' : 'Install and restart'}
          </button>
          <button
            type="button"
            onClick={onLater}
            className="rounded border border-ui-border px-3 py-1 text-ui-fg hover:bg-ui-hover"
          >
            Later
          </button>
        </div>
      )}
      {errorText ? <p className="mt-2 text-ui-error">{errorText}</p> : null}
    </div>
  )
}
