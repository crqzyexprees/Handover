/** Browser wiring for TerminalSession: real xterm, WebSocket and ResizeObserver. */
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { getBackendWsUrl, openExternalUrl } from './platform.js'
import { linkCallbacks } from './terminalLinks.js'
import { setDefaultTerminalDeps, TERMINAL_OPTIONS } from './terminalSession.js'

setDefaultTerminalDeps({
  createTerminal() {
    let term = null
    const links = linkCallbacks(() => term?.element, openExternalUrl)
    // OSC 8 hyperlinks go through `linkHandler`; plain URLs through the addon.
    term = new Terminal({ ...TERMINAL_OPTIONS, linkHandler: { ...links, allowNonHttpProtocols: false } })
    const fitAddon = new FitAddon()
    const searchAddon = new SearchAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(searchAddon)
    term.loadAddon(new WebLinksAddon(links.activate, { hover: links.hover, leave: links.leave }))
    return { term, fit: () => fitAddon.fit(), search: searchAddon }
  },
  WebSocket: globalThis.WebSocket,
  ResizeObserver: globalThis.ResizeObserver ?? null,
  wsUrl: getBackendWsUrl,
})
