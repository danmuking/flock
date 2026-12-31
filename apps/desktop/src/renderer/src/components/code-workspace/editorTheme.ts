import { EditorView } from '@uiw/react-codemirror'
import type { FileTreeNode } from '../../types/protocol'

export const MONO_FONT =
  '"Geist Mono", "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

export const flockLightEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#FFFFFF',
      color: '#171717',
      fontFamily: MONO_FONT,
      fontSize: '12.5px',
      height: '100%'
    },
    '&.cm-focused': {
      outline: 'none'
    },
    '.cm-scroller': {
      fontFamily: MONO_FONT,
      lineHeight: '1.65',
      paddingTop: '8px',
      paddingBottom: '16px',
      overflow: 'auto'
    },
    '.cm-content': {
      caretColor: '#0A0A0A',
      paddingLeft: '4px',
      paddingRight: '16px'
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#0A0A0A',
      borderLeftWidth: '1.5px'
    },
    '.cm-gutters': {
      backgroundColor: '#FAFAFA',
      color: '#A3A3A3',
      borderRight: '1px solid rgba(0, 0, 0, 0.06)',
      paddingLeft: '4px',
      paddingRight: '4px',
      userSelect: 'none'
    },
    '.cm-lineNumbers .cm-gutterElement': {
      minWidth: '28px',
      padding: '0 8px 0 4px',
      fontSize: '11px'
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(0, 0, 0, 0.028)'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(0, 0, 0, 0.04)',
      color: '#525252'
    },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection':
      {
        backgroundColor: 'rgba(0, 0, 0, 0.09) !important'
      },
    '.cm-foldGutter .cm-gutterElement': {
      color: '#A3A3A3',
      padding: '0 2px'
    },
    '.cm-matchingBracket': {
      backgroundColor: 'rgba(0, 0, 0, 0.08)',
      outline: '1px solid rgba(0, 0, 0, 0.16)',
      borderRadius: '2px'
    }
  },
  { dark: false }
)

export const flockDarkEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#09090B',
      color: '#E5E5E5',
      fontFamily: MONO_FONT,
      fontSize: '12.5px',
      height: '100%'
    },
    '&.cm-focused': {
      outline: 'none'
    },
    '.cm-scroller': {
      fontFamily: MONO_FONT,
      lineHeight: '1.65',
      paddingTop: '8px',
      paddingBottom: '16px',
      overflow: 'auto'
    },
    '.cm-content': {
      caretColor: '#FAFAFA',
      paddingLeft: '4px',
      paddingRight: '16px'
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#FAFAFA',
      borderLeftWidth: '1.5px'
    },
    '.cm-gutters': {
      backgroundColor: '#0F0F12',
      color: '#52525B',
      borderRight: '1px solid rgba(255, 255, 255, 0.06)',
      paddingLeft: '4px',
      paddingRight: '4px',
      userSelect: 'none'
    },
    '.cm-lineNumbers .cm-gutterElement': {
      minWidth: '28px',
      padding: '0 8px 0 4px',
      fontSize: '11px'
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.035)'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.05)',
      color: '#A1A1AA'
    },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection':
      {
        backgroundColor: 'rgba(255, 255, 255, 0.12) !important'
      },
    '.cm-foldGutter .cm-gutterElement': {
      color: '#52525B',
      padding: '0 2px'
    }
  },
  { dark: true }
)

export function flattenFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = []
  for (const n of nodes) {
    if (n.is_dir) {
      if (n.children) out.push(...flattenFiles(n.children))
    } else {
      out.push(n)
    }
  }
  return out
}

export function filterFileTree(
  nodes: FileTreeNode[],
  query: string
): FileTreeNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return nodes
  const out: FileTreeNode[] = []
  for (const n of nodes) {
    if (n.is_dir) {
      const filteredChildren = n.children ? filterFileTree(n.children, q) : []
      if (filteredChildren.length > 0 || n.name.toLowerCase().includes(q)) {
        out.push({ ...n, children: filteredChildren })
      }
    } else if (
      n.name.toLowerCase().includes(q) ||
      n.path.toLowerCase().includes(q)
    ) {
      out.push(n)
    }
  }
  return out
}

export function getAncestorDirs(path: string): string[] {
  const parts = path.split('/').filter(Boolean)
  const dirs: string[] = []
  for (let i = 0; i < parts.length - 1; i++) {
    dirs.push(parts.slice(0, i + 1).join('/'))
  }
  return dirs
}
