import { describe, expect, it } from 'vitest'
import {
  detectDefaultServerUrl,
  normalizeServerUrl,
  publicPathPrefix,
  toWebSocketUrl
} from '../serverUrl'

describe('publicPathPrefix', () => {
  it('returns empty for root hosting', () => {
    expect(publicPathPrefix('/')).toBe('')
    expect(publicPathPrefix('/index.html')).toBe('')
  })

  it('keeps a subdirectory prefix', () => {
    expect(publicPathPrefix('/flock')).toBe('/flock')
    expect(publicPathPrefix('/flock/')).toBe('/flock')
    expect(publicPathPrefix('/flock/index.html')).toBe('/flock')
  })
})

describe('detectDefaultServerUrl', () => {
  it('uses origin for root Hub pages', () => {
    expect(
      detectDefaultServerUrl({
        protocol: 'http:',
        hostname: 'ethanylin-any27.devcloud.woa.com',
        port: '',
        origin: 'http://ethanylin-any27.devcloud.woa.com',
        pathname: '/'
      })
    ).toBe('http://ethanylin-any27.devcloud.woa.com')
  })

  it('keeps the /flock prefix for subpath hosting', () => {
    expect(
      detectDefaultServerUrl({
        protocol: 'http:',
        hostname: 'ethanylin-any27.devcloud.woa.com',
        port: '',
        origin: 'http://ethanylin-any27.devcloud.woa.com',
        pathname: '/flock/'
      })
    ).toBe('http://ethanylin-any27.devcloud.woa.com/flock')
  })

  it('still defaults Vite dev pages to the local daemon', () => {
    expect(
      detectDefaultServerUrl({
        protocol: 'http:',
        hostname: 'localhost',
        port: '5173',
        origin: 'http://localhost:5173',
        pathname: '/'
      })
    ).toBe('http://127.0.0.1:17420')
  })
})

describe('normalizeServerUrl / toWebSocketUrl', () => {
  it('preserves an explicit subpath Hub URL', () => {
    expect(normalizeServerUrl('http://ethanylin-any27.devcloud.woa.com/flock/')).toBe(
      'http://ethanylin-any27.devcloud.woa.com/flock'
    )
  })

  it('builds a websocket URL under the same prefix', () => {
    expect(toWebSocketUrl('http://ethanylin-any27.devcloud.woa.com/flock', 'tok')).toBe(
      'ws://ethanylin-any27.devcloud.woa.com/flock/ws?token=tok'
    )
  })
})
