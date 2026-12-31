import type { Extension } from '@uiw/react-codemirror'

const langCache = new Map<string, Extension[]>()

function getExtKey(path: string): string {
  const baseName = path.split('/').pop()?.toLowerCase() ?? ''
  if (baseName === 'dockerfile' || baseName.startsWith('dockerfile.')) {
    return 'dockerfile'
  }
  return baseName.includes('.') ? (baseName.split('.').pop() ?? '') : ''
}

/**
 * Lazily imports only the CodeMirror language grammar needed for the open file,
 * keeping initial code-workspace bundle size small.
 */
export async function loadLanguageExtension(path: string): Promise<Extension[]> {
  const ext = getExtKey(path)
  if (!ext) return []
  const cached = langCache.get(ext)
  if (cached) return cached

  let loaded: Extension[] = []
  switch (ext) {
    case 'dockerfile': {
      const [{ StreamLanguage }, { dockerFile }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/legacy-modes/mode/dockerfile')
      ])
      loaded = [StreamLanguage.define(dockerFile)]
      break
    }
    case 'ts':
    case 'mts':
    case 'cts': {
      const { javascript } = await import('@codemirror/lang-javascript')
      loaded = [javascript({ typescript: true })]
      break
    }
    case 'tsx': {
      const { javascript } = await import('@codemirror/lang-javascript')
      loaded = [javascript({ typescript: true, jsx: true })]
      break
    }
    case 'js':
    case 'mjs':
    case 'cjs': {
      const { javascript } = await import('@codemirror/lang-javascript')
      loaded = [javascript()]
      break
    }
    case 'jsx': {
      const { javascript } = await import('@codemirror/lang-javascript')
      loaded = [javascript({ jsx: true })]
      break
    }
    case 'rs': {
      const { rust } = await import('@codemirror/lang-rust')
      loaded = [rust()]
      break
    }
    case 'json':
    case 'jsonc': {
      const { json } = await import('@codemirror/lang-json')
      loaded = [json()]
      break
    }
    case 'css':
    case 'scss': {
      const { css } = await import('@codemirror/lang-css')
      loaded = [css()]
      break
    }
    case 'html':
    case 'htm': {
      const { html } = await import('@codemirror/lang-html')
      loaded = [html()]
      break
    }
    case 'xml':
    case 'svg': {
      const { xml } = await import('@codemirror/lang-xml')
      loaded = [xml()]
      break
    }
    case 'md':
    case 'mdx': {
      const { markdown } = await import('@codemirror/lang-markdown')
      loaded = [markdown()]
      break
    }
    case 'py': {
      const { python } = await import('@codemirror/lang-python')
      loaded = [python()]
      break
    }
    case 'yml':
    case 'yaml': {
      const { yaml } = await import('@codemirror/lang-yaml')
      loaded = [yaml()]
      break
    }
    case 'sql': {
      const { sql } = await import('@codemirror/lang-sql')
      loaded = [sql()]
      break
    }
    case 'go': {
      const { go } = await import('@codemirror/lang-go')
      loaded = [go()]
      break
    }
    case 'java': {
      const { java } = await import('@codemirror/lang-java')
      loaded = [java()]
      break
    }
    case 'c':
    case 'h':
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp': {
      const { cpp } = await import('@codemirror/lang-cpp')
      loaded = [cpp()]
      break
    }
    case 'php': {
      const { php } = await import('@codemirror/lang-php')
      loaded = [php()]
      break
    }
    case 'toml': {
      const [{ StreamLanguage }, { toml }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/legacy-modes/mode/toml')
      ])
      loaded = [StreamLanguage.define(toml)]
      break
    }
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'env': {
      const [{ StreamLanguage }, { shell }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/legacy-modes/mode/shell')
      ])
      loaded = [StreamLanguage.define(shell)]
      break
    }
    default:
      loaded = []
  }

  langCache.set(ext, loaded)
  return loaded
}

export function getLanguageLabel(path: string): string {
  const ext = getExtKey(path)
  if (ext === 'dockerfile') return 'Dockerfile'
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'TypeScript'
    case 'tsx':
      return 'TSX'
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'JavaScript'
    case 'jsx':
      return 'JSX'
    case 'rs':
      return 'Rust'
    case 'json':
    case 'jsonc':
      return 'JSON'
    case 'css':
    case 'scss':
      return 'CSS'
    case 'html':
    case 'htm':
      return 'HTML'
    case 'xml':
      return 'XML'
    case 'svg':
      return 'SVG'
    case 'md':
    case 'mdx':
      return 'Markdown'
    case 'py':
      return 'Python'
    case 'toml':
      return 'TOML'
    case 'yml':
    case 'yaml':
      return 'YAML'
    case 'sql':
      return 'SQL'
    case 'go':
      return 'Go'
    case 'java':
      return 'Java'
    case 'c':
    case 'h':
      return 'C'
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
      return 'C++'
    case 'php':
      return 'PHP'
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'Shell'
    case 'csv':
      return 'CSV'
    case 'tsv':
      return 'TSV'
    case 'pdf':
      return 'PDF'
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'webp':
    case 'gif':
    case 'ico':
    case 'bmp':
    case 'avif':
      return 'Image'
    default:
      return ext ? ext.toUpperCase() : 'Plain Text'
  }
}
