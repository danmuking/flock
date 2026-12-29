import React from 'react'
import type { AgentRuntime } from '../types/protocol'
import antigravityUrl from '../assets/runtime-icons/antigravity.svg'
import claudeCodeUrl from '../assets/runtime-icons/claude_code.svg'
import codebuddyUrl from '../assets/runtime-icons/codebuddy.svg'
import codexUrl from '../assets/runtime-icons/codex.svg'
import geminiCliUrl from '../assets/runtime-icons/gemini_cli.svg'

interface RuntimeIconProps {
  runtime: AgentRuntime
  className?: string
}

const COLOR_ICON_URLS: Partial<Record<AgentRuntime, string>> = {
  antigravity: antigravityUrl,
  claude_code: claudeCodeUrl,
  codebuddy: codebuddyUrl,
  codex: codexUrl,
  gemini_cli: geminiCliUrl
}

const ICON_LABELS: Record<AgentRuntime, string> = {
  antigravity: 'Antigravity',
  claude_code: 'Claude Code',
  codebuddy: 'CodeBuddy',
  codex: 'Codex',
  cursor_cli: 'Cursor CLI',
  gemini_cli: 'Gemini CLI',
  open_code: 'OpenCode',
  aider: 'Aider',
  shell: 'Shell',
  simulated: 'Agent'
}

/**
 * Renders each CLI's official brand icon.
 * Multi-color brand SVGs are loaded as bundled `<img>` assets (preventing duplicate
 * `<defs>` gradient ID collisions across 20+ sidebar rows), while monochrome brand
 * SVGs render inline with `currentColor` to follow Light/Dark themes seamlessly.
 */
export const RuntimeIcon: React.FC<RuntimeIconProps> = React.memo(
  ({
    runtime,
    className = 'h-3.5 w-3.5 shrink-0'
  }) => {
    const colorUrl = COLOR_ICON_URLS[runtime]
    if (colorUrl) {
      return (
        <img
          src={colorUrl}
          alt={ICON_LABELS[runtime]}
          draggable={false}
          decoding="async"
          className={`${className} rounded-[3px] object-contain`}
        />
      )
    }

    switch (runtime) {
      case 'cursor_cli':
        // Official Cursor mark (inline for Light/Dark currentColor contrast)
        return (
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            fillRule="evenodd"
            aria-label="Cursor CLI"
            className={`${className} text-neutral-900 dark:text-neutral-100`}
          >
            <path d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z" />
          </svg>
        )

      case 'open_code':
        // Official OpenCode mark (inline for Light/Dark currentColor contrast)
        return (
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            fillRule="evenodd"
            aria-label="OpenCode"
            className={`${className} text-neutral-900 dark:text-neutral-100`}
          >
            <path d="M16 6H8v12h8V6zm4 16H4V2h16v20z" />
          </svg>
        )

      case 'aider':
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-label="Aider"
            className={`${className} text-neutral-700 dark:text-neutral-300`}
          >
            <path d="M4.5 19 12 4.5 19.5 19" />
            <path d="M7.8 14.2h8.4" />
          </svg>
        )

      case 'shell':
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-label="Shell"
            className={`${className} text-neutral-600 dark:text-neutral-300`}
          >
            <path d="M5.5 7.5 10.5 12l-5 4.5" />
            <path d="M12.5 16.5h6" />
          </svg>
        )

      case 'simulated':
      default:
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            aria-label="Agent"
            className={`${className} text-neutral-500 dark:text-neutral-400`}
          >
            <circle cx="12" cy="12" r="7.5" />
            <circle cx="12" cy="12" r="2.2" fill="currentColor" />
          </svg>
        )
    }
  }
)
RuntimeIcon.displayName = 'RuntimeIcon'
