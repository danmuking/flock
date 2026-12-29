import React from 'react'
import type { AgentRuntime } from '../types/protocol'

interface RuntimeIconProps {
  runtime: AgentRuntime
  className?: string
}

/**
 * Native CLI brand marks rendered as crisp inline SVGs (currentColor, Geist Monochrome friendly,
 * zero external network fetches).
 */
export const RuntimeIcon: React.FC<RuntimeIconProps> = React.memo(
  ({ runtime, className = 'h-3.5 w-3.5 shrink-0 text-neutral-600 dark:text-neutral-300' }) => {
    switch (runtime) {
      case 'claude_code':
        // Anthropic Claude starburst mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-label="Claude Code"
            className={className}
          >
            <path d="M12 2.2c.6 0 1.1.4 1.2 1l.7 3.8 2.9-2.5c.5-.4 1.2-.4 1.6.1.4.5.4 1.2-.1 1.6l-2.9 2.6 3.7.8c.6.1 1 .7.9 1.3-.1.6-.7 1-1.3.9l-3.7-.7 1.8 3.4c.3.5.1 1.2-.5 1.5-.5.3-1.2.1-1.5-.5L13 12.1v3.8c0 .6-.5 1.1-1.1 1.1s-1.1-.5-1.1-1.1v-3.8l-1.9 3.4c-.3.5-1 .7-1.5.5-.5-.3-.7-1-.5-1.5l1.8-3.4-3.7.7c-.6.1-1.2-.3-1.3-.9-.1-.6.3-1.2.9-1.3l3.7-.8-2.9-2.6c-.5-.4-.5-1.1-.1-1.6.4-.5 1.1-.5 1.6-.1l2.9 2.5.7-3.8c.1-.6.6-1 1.2-1z" />
          </svg>
        )

      case 'codex':
        // OpenAI / Codex hexagonal knot mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-label="Codex"
            className={className}
          >
            <path d="M12 3.2c2.1 0 3.9 1.3 4.6 3.2 2 .2 3.7 1.6 4.1 3.6.4 2-.5 4-2.2 5.1.1 2-1 3.9-2.9 4.7-1.9.8-4 .3-5.4-1.1-1.9.6-4-.1-5.1-1.7-1.2-1.7-1.1-3.9.2-5.5-.7-1.9-.1-4.1 1.5-5.3 1.2-.9 2.7-1.2 4.1-.9" />
            <path d="M9.2 10.4 12 8.8l2.8 1.6v3.2L12 15.2l-2.8-1.6z" />
          </svg>
        )

      case 'cursor_cli':
        // Cursor 3D isometric cube mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            aria-label="Cursor"
            className={className}
          >
            <path
              d="M12 2.5 20.5 7.4v9.2L12 21.5 3.5 16.6V7.4L12 2.5Z"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path
              d="M12 12 20.5 7.4M12 12v9.5M12 12 3.5 7.4"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M12 12 20.5 7.4 12 2.5 3.5 7.4 12 12Z"
              fill="currentColor"
              fillOpacity="0.22"
            />
          </svg>
        )

      case 'codebuddy':
        // Tencent CodeBuddy rounded visor & chevron mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            aria-label="CodeBuddy"
            className={className}
          >
            <rect
              x="3.2"
              y="5.2"
              width="17.6"
              height="13.6"
              rx="4.6"
              stroke="currentColor"
              strokeWidth="1.9"
            />
            <path
              d="M9.8 9.6 7.4 12l2.4 2.4M14.2 9.6l2.4 2.4-2.4 2.4"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="12" cy="12" r="0.9" fill="currentColor" />
          </svg>
        )

      case 'gemini_cli':
        // Google Gemini 4-point sparkle mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-label="Gemini CLI"
            className={className}
          >
            <path d="M12 2c.4 5.3 4.7 9.6 10 10-5.3.4-9.6 4.7-10 10-.4-5.3-4.7-9.6-10-10 5.3-.4 9.6-4.7 10-10Z" />
          </svg>
        )

      case 'antigravity':
        // Antigravity sleek upward delta wing mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            aria-label="Antigravity"
            className={className}
          >
            <path
              d="M4.5 19.2c3.2-10.2 5.4-14.5 7.5-14.5s4.3 4.3 7.5 14.5"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M7.8 14.8c2.6-1.9 5.8-1.9 8.4 0"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        )

      case 'open_code':
        // OpenCode framed geometric block mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            aria-label="OpenCode"
            className={className}
          >
            <rect
              x="4"
              y="3.5"
              width="16"
              height="17"
              rx="2.5"
              stroke="currentColor"
              strokeWidth="2"
            />
            <rect
              x="8.5"
              y="8.2"
              width="7"
              height="7.6"
              rx="1"
              fill="currentColor"
            />
          </svg>
        )

      case 'aider':
        // Aider stylized angled 'A' mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-label="Aider"
            className={className}
          >
            <path d="M4.5 19 12 4.5 19.5 19" />
            <path d="M7.8 14.2h8.4" />
          </svg>
        )

      case 'shell':
        // Native terminal prompt >_ mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-label="Shell"
            className={className}
          >
            <path d="M5.5 7.5 10.5 12l-5 4.5" />
            <path d="M12.5 16.5h6" />
          </svg>
        )

      case 'simulated':
      default:
        // Minimal orbital node mark
        return (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            aria-label="Agent"
            className={className}
          >
            <circle cx="12" cy="12" r="7.5" />
            <circle cx="12" cy="12" r="2.2" fill="currentColor" />
          </svg>
        )
    }
  }
)
RuntimeIcon.displayName = 'RuntimeIcon'
