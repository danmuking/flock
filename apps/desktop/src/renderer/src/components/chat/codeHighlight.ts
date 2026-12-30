//! Lightweight, XSS-safe, zero-dependency syntax highlighter for chat Markdown code blocks.
//! Supports common ADE languages with calibrated Geist Light & Stealth Dark CSS token classes.

export interface HighlightResult {
  html: string
  highlighted: boolean
}

const MAX_HIGHLIGHT_CHARS = 60_000

const LANG_DISPLAY_NAMES: Record<string, string> = {
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  javascript: 'JavaScript',
  jsx: 'JSX',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  rs: 'Rust',
  rust: 'Rust',
  py: 'Python',
  python: 'Python',
  go: 'Go',
  golang: 'Go',
  java: 'Java',
  kt: 'Kotlin',
  kotlin: 'Kotlin',
  swift: 'Swift',
  c: 'C',
  cpp: 'C++',
  cc: 'C++',
  cxx: 'C++',
  h: 'C/C++',
  hpp: 'C++',
  cs: 'C#',
  csharp: 'C#',
  sh: 'Bash',
  bash: 'Bash',
  zsh: 'Zsh',
  shell: 'Shell',
  console: 'Shell',
  json: 'JSON',
  jsonc: 'JSONC',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  sql: 'SQL',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  html: 'HTML',
  xml: 'XML',
  svg: 'SVG',
  md: 'Markdown',
  markdown: 'Markdown',
  diff: 'Diff',
  patch: 'Patch',
  text: 'Text',
  txt: 'Text',
  plaintext: 'Text'
}

export function formatCodeLangLabel(lang?: string): string {
  const clean = (lang ?? '').trim().toLowerCase()
  if (!clean) return 'Code'
  return LANG_DISPLAY_NAMES[clean] ?? clean.toUpperCase()
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const wrap = (cls: string, text: string) =>
  `<span class="flock-tok-${cls}">${escapeHtml(text)}</span>`

const C_LIKE_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'crate', 'default', 'defer', 'delete', 'do', 'dyn', 'else', 'enum', 'export',
  'extends', 'extern', 'fallthrough', 'fn', 'for', 'from', 'func', 'function',
  'go', 'goto', 'if', 'impl', 'implements', 'import', 'in', 'instanceof', 'interface',
  'let', 'loop', 'map', 'match', 'mod', 'move', 'mut', 'namespace', 'new', 'of',
  'package', 'private', 'protected', 'pub', 'public', 'range', 'readonly', 'ref',
  'return', 'select', 'self', 'Self', 'static', 'struct', 'super', 'switch', 'throw',
  'trait', 'try', 'type', 'typeof', 'unsafe', 'use', 'var', 'void', 'where', 'while',
  'yield'
])

const PY_KEYWORDS = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def',
  'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if',
  'import', 'in', 'is', 'lambda', 'match', 'case', 'nonlocal', 'not', 'or', 'pass',
  'raise', 'return', 'try', 'while', 'with', 'yield'
])

const SH_KEYWORDS = new Set([
  'if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done',
  'case', 'esac', 'in', 'function', 'return', 'exit', 'export', 'local', 'readonly',
  'set', 'unset', 'shift', 'source', 'sudo', 'cd', 'echo', 'printf', 'grep', 'rg',
  'sed', 'awk', 'cat', 'ls', 'rm', 'cp', 'mv', 'mkdir', 'curl', 'git', 'cargo',
  'pnpm', 'npm', 'node', 'python3', 'pytest', 'vitest', 'docker'
])

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete',
  'create', 'table', 'index', 'alter', 'drop', 'join', 'left', 'right', 'inner',
  'outer', 'on', 'group', 'by', 'order', 'asc', 'desc', 'limit', 'offset', 'having',
  'as', 'and', 'or', 'not', 'null', 'is', 'in', 'exists', 'primary', 'key', 'foreign',
  'unique', 'default', 'conflict', 'distinct', 'union', 'all', 'case', 'when', 'then',
  'else', 'end', 'count', 'sum', 'avg', 'min', 'max'
])

const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'None', 'True', 'False', 'nil', 'Some', 'Ok', 'Err'])

type LangFamily = 'c_like' | 'python' | 'shell' | 'json' | 'yaml' | 'sql' | 'markup' | 'css' | 'diff' | 'plain'

function resolveLangFamily(lang?: string): LangFamily {
  const clean = (lang ?? '').trim().toLowerCase()
  if (clean === 'diff' || clean === 'patch') return 'diff'
  if (clean === 'json' || clean === 'jsonc') return 'json'
  if (clean === 'yaml' || clean === 'yml' || clean === 'toml') return 'yaml'
  if (clean === 'py' || clean === 'python') return 'python'
  if (clean === 'sh' || clean === 'bash' || clean === 'zsh' || clean === 'shell' || clean === 'console') return 'shell'
  if (clean === 'sql') return 'sql'
  if (clean === 'html' || clean === 'xml' || clean === 'svg') return 'markup'
  if (clean === 'css' || clean === 'scss' || clean === 'less') return 'css'
  if (
    clean === 'ts' || clean === 'typescript' || clean === 'tsx' ||
    clean === 'js' || clean === 'javascript' || clean === 'jsx' ||
    clean === 'mjs' || clean === 'cjs' ||
    clean === 'rs' || clean === 'rust' ||
    clean === 'go' || clean === 'golang' ||
    clean === 'java' || clean === 'kt' || clean === 'kotlin' ||
    clean === 'swift' || clean === 'c' || clean === 'cpp' ||
    clean === 'cc' || clean === 'cxx' || clean === 'h' || clean === 'hpp' ||
    clean === 'cs' || clean === 'csharp'
  ) {
    return 'c_like'
  }
  return 'plain'
}

function highlightDiff(code: string): string {
  return code
    .split('\n')
    .map((line) => {
      if (line.startsWith('@@')) {
        return `<span class="flock-tok-diff-hunk">${escapeHtml(line)}</span>`
      }
      if (line.startsWith('+') && !line.startsWith('+++')) {
        return `<span class="flock-tok-diff-add">${escapeHtml(line)}</span>`
      }
      if (line.startsWith('-') && !line.startsWith('---')) {
        return `<span class="flock-tok-diff-del">${escapeHtml(line)}</span>`
      }
      if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---')) {
        return wrap('cmt', line)
      }
      return escapeHtml(line)
    })
    .join('\n')
}

function highlightJson(code: string): string {
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
  let out = ''
  let last = 0
  for (const m of code.matchAll(re)) {
    const idx = m.index ?? 0
    out += escapeHtml(code.slice(last, idx))
    if (m[1]) {
      if (m[2]) {
        out += wrap('key', m[1]) + escapeHtml(m[2])
      } else {
        out += wrap('str', m[1])
      }
    } else if (m[3]) {
      out += wrap('num', m[3])
    } else {
      out += wrap('num', m[0])
    }
    last = idx + m[0].length
  }
  out += escapeHtml(code.slice(last))
  return out
}

function highlightYamlOrToml(code: string): string {
  return code
    .split('\n')
    .map((line) => {
      const commentIdx = line.match(/^\s*#/)
      if (commentIdx) return wrap('cmt', line)
      const section = line.match(/^(\s*\[[^\]]+\])(\s*#.*)?$/)
      if (section) {
        return wrap('type', section[1]) + (section[2] ? wrap('cmt', section[2]) : '')
      }
      const kv = line.match(/^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/)
      if (kv) {
        const [, indent, key, sep, val] = kv
        let renderedVal = escapeHtml(val)
        if (/^(true|false|null|~|-?\d+(?:\.\d+)?)\b/.test(val.trim())) {
          renderedVal = wrap('num', val)
        } else if (/^["']/.test(val.trim())) {
          renderedVal = wrap('str', val)
        } else if (val.trim().startsWith('#')) {
          renderedVal = wrap('cmt', val)
        }
        return escapeHtml(indent) + wrap('key', key) + escapeHtml(sep) + renderedVal
      }
      return escapeHtml(line)
    })
    .join('\n')
}

function highlightMarkup(code: string): string {
  const re = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][A-Za-z0-9-]*)|(\s+[A-Za-z_:][A-Za-z0-9_.:-]*)(=)("[^"]*"|'[^']*')|(\/?>)/g
  let out = ''
  let last = 0
  for (const m of code.matchAll(re)) {
    const idx = m.index ?? 0
    out += escapeHtml(code.slice(last, idx))
    if (m[1]) out += wrap('cmt', m[1])
    else if (m[2]) out += wrap('kw', m[2])
    else if (m[3]) out += wrap('key', m[3]) + escapeHtml(m[4]) + wrap('str', m[5])
    else if (m[6]) out += wrap('kw', m[6])
    last = idx + m[0].length
  }
  out += escapeHtml(code.slice(last))
  return out
}

function highlightGeneric(code: string, family: LangFamily): string {
  const keywords =
    family === 'python'
      ? PY_KEYWORDS
      : family === 'shell'
        ? SH_KEYWORDS
        : family === 'sql'
          ? SQL_KEYWORDS
          : C_LIKE_KEYWORDS

  const commentPart =
    family === 'python' || family === 'shell'
      ? '#[^\\n]*'
      : family === 'sql'
        ? '--[^\\n]*|/\\*[\\s\\S]*?\\*/'
        : '//[^\\n]*|/\\*[\\s\\S]*?\\*/'

  const re = new RegExp(
    `(${commentPart})` +
      `|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)` +
      `|(\\b\\d+(?:_\\d+)*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b|0x[0-9a-fA-F]+)` +
      `|(\\$[A-Za-z_][A-Za-z0-9_]*|--[A-Za-z][A-Za-z0-9-]*)` +
      `|(\\b[A-Za-z_][A-Za-z0-9_]*\\b)`,
    'g'
  )

  let out = ''
  let last = 0
  for (const m of code.matchAll(re)) {
    const idx = m.index ?? 0
    out += escapeHtml(code.slice(last, idx))
    if (m[1]) {
      out += wrap('cmt', m[1])
    } else if (m[2]) {
      out += wrap('str', m[2])
    } else if (m[3]) {
      out += wrap('num', m[3])
    } else if (m[4]) {
      out += family === 'shell' ? wrap('key', m[4]) : escapeHtml(m[4])
    } else if (m[5]) {
      const word = m[5]
      const cmp = family === 'sql' ? word.toLowerCase() : word
      if (keywords.has(cmp)) {
        out += wrap('kw', word)
      } else if (LITERALS.has(word)) {
        out += wrap('num', word)
      } else if (code[idx + word.length] === '(') {
        out += wrap('fn', word)
      } else if (
        family === 'c_like' &&
        word.length > 1 &&
        word[0] >= 'A' &&
        word[0] <= 'Z' &&
        /[a-z]/.test(word)
      ) {
        out += wrap('type', word)
      } else {
        out += escapeHtml(word)
      }
    }
    last = idx + m[0].length
  }
  out += escapeHtml(code.slice(last))
  return out
}

export function highlightCode(code: string, lang?: string): HighlightResult {
  if (!code || code.length > MAX_HIGHLIGHT_CHARS) {
    return { html: escapeHtml(code), highlighted: false }
  }
  const family = resolveLangFamily(lang)
  if (family === 'plain') {
    return { html: escapeHtml(code), highlighted: false }
  }
  let html: string
  switch (family) {
    case 'diff':
      html = highlightDiff(code)
      break
    case 'json':
      html = highlightJson(code)
      break
    case 'yaml':
      html = highlightYamlOrToml(code)
      break
    case 'markup':
      html = highlightMarkup(code)
      break
    case 'css':
    case 'c_like':
    case 'python':
    case 'shell':
    case 'sql':
      html = highlightGeneric(code, family)
      break
  }
  return { html, highlighted: true }
}
