import { describe, expect, it } from 'vitest'
import { isAiTool, noAiToolWarning, withoutAiTool } from './aiTools.js'

const inst = (id, number, name = null) => ({ id, number, name, sandbox_mode: 'native', shell: 'zsh' })

describe('AI tools', () => {
  it('counts only AI Tools, not Model Servers', () => {
    expect(isAiTool({ name: 'Codex', kind: 'ai_tool' })).toBe(true)
    expect(isAiTool({ name: 'Ollama', kind: 'model_server' })).toBe(false)
    expect(isAiTool(null)).toBe(false)
  })

  it('finds instances without an AI Tool, skipping unchecked ones', () => {
    const instances = [inst('a', 1), inst('b', 2), inst('c', 3), inst('d', 4)]
    const tools = {
      a: { name: 'Claude Code', kind: 'ai_tool' },
      b: null,
      c: { name: 'Lemonade', kind: 'model_server' },
    }
    expect(withoutAiTool(instances, tools).map((i) => i.id)).toEqual(['b', 'c'])
  })

  it('words the warning', () => {
    expect(noAiToolWarning([])).toBe('')
    expect(noAiToolWarning([inst('a', 2)])).toBe(
      "Terminal 2 isn't running an AI tool, so the prompt will be typed into its shell.",
    )
    expect(noAiToolWarning([inst('a', 1), inst('b', 2, 'api'), inst('c', 4)])).toBe(
      "Terminal 1, api and Terminal 4 aren't running an AI tool, so the prompt will be typed into their shells.",
    )
  })
})
