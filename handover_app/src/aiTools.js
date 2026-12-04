/**
 * AI Tools and Model Servers running in Instances (see GLOSSARY.md), as
 * the backend reports them: `{ name, kind }` with kind `ai_tool` or
 * `model_server`, or null for neither.
 */
import { instanceLabel } from './projectUtils.js'

/** Whether `tool` is something a Handoff's prompts can be typed into. */
export function isAiTool(tool) {
  return tool?.kind === 'ai_tool'
}

/**
 * The Instances known not to be running an AI Tool. Instances not checked
 * yet (`undefined`) aren't counted, so nothing warns before the first check.
 */
export function withoutAiTool(instances, tools) {
  return instances.filter((i) => tools[i.id] !== undefined && !isAiTool(tools[i.id]))
}

/**
 * The warning for Instances without an AI Tool, or '' if there are none:
 * the prompt would go to their shell (or a Model Server's log) instead.
 */
export function noAiToolWarning(instances) {
  if (instances.length === 0) return ''
  const names = instances.map((i) => instanceLabel(i))
  const list =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  const verb = names.length === 1 ? "isn't" : "aren't"
  const where = names.length === 1 ? 'its shell' : 'their shells'
  return `${list} ${verb} running an AI tool, so the prompt will be typed into ${where}.`
}
