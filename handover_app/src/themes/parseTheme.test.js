import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ThemeParseError, normalizeColor, parseTheme } from './parseTheme.js'

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

/** Dracula as iTerm2-Color-Schemes publishes it. */
const DRACULA = {
  background: '#282a36',
  foreground: '#f8f8f2',
  cursor: '#f8f8f2',
  black: '#21222c',
  red: '#ff5555',
  green: '#50fa7b',
  yellow: '#f1fa8c',
  blue: '#bd93f9',
  magenta: '#ff79c6',
  cyan: '#8be9fd',
  white: '#f8f8f2',
  brightBlack: '#6272a4',
  brightRed: '#ff6e6e',
  brightGreen: '#69ff94',
  brightYellow: '#ffffa5',
  brightBlue: '#d6acff',
  brightMagenta: '#ff92df',
  brightCyan: '#a4ffff',
  brightWhite: '#ffffff',
}

describe('parseTheme', () => {
  it.each([
    ['kitty', 'dracula.conf'],
    ['Ghostty', 'dracula-ghostty'],
    ['Alacritty TOML', 'dracula.toml'],
    ['WezTerm', 'dracula-wezterm.toml'],
    ['foot', 'dracula-foot.ini'],
    ['Windows Terminal', 'dracula.json'],
    ['Xresources', 'dracula.Xresources'],
  ])('reads a %s theme', (_format, file) => {
    const { colors } = parseTheme(fixture(file), file)
    expect(colors).toMatchObject(DRACULA)
  })

  it.each([
    ['dracula.conf', '#f8f8f2'],
    ['dracula-ghostty', '#44475a'],
    ['dracula.toml', '#44475a'],
    ['dracula-wezterm.toml', '#44475a'],
    ['dracula-foot.ini', '#44475a'],
    ['dracula.json', '#44475a'],
    ['dracula.Xresources', undefined],
  ])('takes the selection color from %s when it has one', (file, selection) => {
    expect(parseTheme(fixture(file), file).colors.selectionBackground).toBe(selection)
  })

  it('reads an iTerm2 .itermcolors file (colors rounded from floats)', () => {
    const { name, colors } = parseTheme(fixture('dracula.itermcolors'), 'Dracula.itermcolors')
    expect(name).toBe('Dracula')
    // The plist stores 4-decimal floats; each channel lands within 1 of the hex.
    for (const [key, hex] of Object.entries(DRACULA)) {
      const want = parseInt(hex.slice(1), 16)
      const got = parseInt(colors[key].slice(1), 16)
      for (const shift of [16, 8, 0]) {
        expect(Math.abs(((want >> shift) & 255) - ((got >> shift) & 255)), key).toBeLessThanOrEqual(1)
      }
    }
  })

  it('reads an old Alacritty YAML theme and skips its search colors', () => {
    const yaml = `colors:
  primary:
    background: '0x1d1f21'
    foreground: '0xc5c8c6'
  search:
    matches:
      background: '0xffffff'
  normal:
    black:   '0x1d1f21'
    red:     '0xcc6666'
    green:   '0xb5bd68'
    yellow:  '0xf0c674'
    blue:    '0x81a2be'
    magenta: '0xb294bb'
    cyan:    '0x8abeb7'
    white:   '0xc5c8c6'
`
    const { colors } = parseTheme(yaml, 'tomorrow-night.yml')
    expect(colors.background).toBe('#1d1f21')
    expect(colors.red).toBe('#cc6666')
    expect(colors.brightRed).toBe('#cc6666')
  })

  it('names a theme from the file, or from a kitty "## name:" line', () => {
    expect(parseTheme(fixture('dracula-ghostty'), '/x/Rosé Pine.conf').name).toBe('Rosé Pine')
    const kitty = `## name: Night Owl\n${fixture('dracula.conf')}`
    expect(parseTheme(kitty, 'whatever.conf').name).toBe('Night Owl')
    expect(parseTheme(fixture('dracula.json'), 'x.json').name).toBe('Dracula')
  })

  it('takes the first scheme from a Windows Terminal settings.json', () => {
    const settings = JSON.stringify({ profiles: {}, schemes: [JSON.parse(fixture('dracula.json'))] })
    expect(parseTheme(settings).colors.background).toBe('#282a36')
  })

  it('fills bright colors and the cursor a theme leaves out', () => {
    const minimal = [
      'background #000000',
      'foreground #dddddd',
      ...['000000', 'cc0403', '19cb00', 'cecb00', '0d73cc', 'cb1ed1', '0dcdcd', 'dddddd'].map(
        (c, i) => `color${i} #${c}`,
      ),
    ].join('\n')
    const { colors } = parseTheme(minimal, 'mine.conf')
    expect(colors.brightRed).toBe('#cc0403')
    expect(colors.cursor).toBe('#dddddd')
    expect(colors.cursorAccent).toBe('#000000')
  })

  it('refuses files that are not themes, saying why', () => {
    expect(() => parseTheme('', 'a')).toThrow(ThemeParseError)
    expect(() => parseTheme('font_size 12\nshell zsh\n', 'kitty.conf')).toThrow(/background and foreground/)
    expect(() => parseTheme('{ nope', 'x.json')).toThrow(/valid JSON/)
    expect(() => parseTheme('background #000000\nforeground #ffffff\ncolor1 #ff0000')).toThrow(
      /black, yellow|doesn't set/,
    )
  })
})

describe('normalizeColor', () => {
  it.each([
    ['#ABCDEF', '#abcdef'],
    ['0x282a36', '#282a36'],
    ["'#fff'", '#ffffff'],
    ['282a36', '#282a36'],
    ['#282a36ff', '#282a36'],
    ['rgb:28/2a/36', '#282a36'],
    ['rgb:ffff/0000/8080', '#ff0080'],
  ])('%s → %s', (input, out) => {
    expect(normalizeColor(input)).toBe(out)
  })

  it.each(['red', 'none', '#12', 'background', ''])('%s is not a color', (input) => {
    expect(normalizeColor(input)).toBeNull()
  })
})
