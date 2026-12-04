/**
 * Links in terminal output: plain http(s) URLs and OSC 8 hyperlinks (which
 * AI tools print). They open in the user's browser on Ctrl+click only, so
 * an ordinary click still selects text, and only http(s), so output can't
 * make the app open a file or run a program.
 */

export const LINK_HINT = 'Ctrl+click to open'

/** Whether `text` is an http or https URL. */
export function isWebUrl(text) {
  try {
    const { protocol } = new URL(text)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** Whether a click on a link should open it (Ctrl+click on an http(s) URL). */
export function shouldOpenLink(event, url) {
  return Boolean(event.ctrlKey || event.metaKey) && isWebUrl(url)
}

/**
 * Callbacks for xterm's link handler and the web-links addon. `open` opens
 * a URL; the terminal's element gets the hint as a tooltip while hovered.
 */
export function linkCallbacks(getElement, open) {
  return {
    activate(event, url) {
      if (!shouldOpenLink(event, url)) return
      event.preventDefault?.()
      void open(url)
    },
    hover(_event, url) {
      const element = getElement()
      if (element && isWebUrl(url)) element.title = `${LINK_HINT}: ${url}`
    },
    leave() {
      getElement()?.removeAttribute('title')
    },
  }
}
