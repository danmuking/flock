import { describe, expect, it } from 'vitest'
import { isGeneratingFileError } from '../fileSync'

describe('fileSync helpers', () => {
  it('detects missing or still-generating file errors accurately', () => {
    expect(
      isGeneratingFileError('File not found: .flock/report.html (it may still be generating)')
    ).toBe(true)
    expect(isGeneratingFileError('file not found: specs/a.md')).toBe(true)
    expect(isGeneratingFileError('Path is a directory, not a file: src')).toBe(false)
    expect(isGeneratingFileError('Permission denied')).toBe(false)
    expect(isGeneratingFileError(null)).toBe(false)
    expect(isGeneratingFileError(undefined)).toBe(false)
  })
})
