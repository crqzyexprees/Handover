import { isAiTool } from './aiTools.js'

/**
 * The AI Tool (or, muted, the Model Server) running in an Instance, shown
 * beside its name in the tab bar and sidebar.
 */
export default function ToolTag({ tool }) {
  if (!tool) return null
  if (isAiTool(tool)) {
    return (
      <span
        title={`Running ${tool.name}`}
        className="shrink-0 rounded-sm bg-ui-accent-bg px-1 text-[10px] leading-4 font-medium text-ui-accent"
      >
        {tool.name}
      </span>
    )
  }
  return (
    <span
      title={`Running ${tool.name}, a model server (not an AI tool you can hand off to)`}
      className="shrink-0 text-[10px] leading-4 text-ui-faint"
    >
      ⛁ {tool.name}
    </span>
  )
}
