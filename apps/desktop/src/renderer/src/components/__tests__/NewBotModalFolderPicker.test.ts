import { describe, expect, it, vi } from 'vitest'
import type { DeviceNode } from '../../types/protocol'
import {
  isLoopbackServerUrl,
  resolveDefaultRepoForNode,
  shouldUseNativeDirectoryPicker
} from '../NewBotModal'

const hubNode: DeviceNode = {
  id: 'hub',
  name: 'Dev27 Hub',
  os: 'linux',
  arch: 'x86_64',
  online: true,
  is_local: true,
  runtimes: [],
  default_workdir: '/root/code',
  bot_count: 1,
  connected_at: '2026-12-29T10:00:00Z',
  last_seen_at: '2026-12-29T10:00:00Z'
}

const remoteMacNode: DeviceNode = {
  ...hubNode,
  id: 'macbook-pro',
  name: 'MacBook (hybrid)',
  os: 'macos',
  arch: 'arm64',
  is_local: false,
  default_workdir: '/Users/yilin/code'
}

describe('NewBotModal folder picker routing', () => {
  it('detects loopback vs remote server URLs accurately', () => {
    expect(isLoopbackServerUrl('http://127.0.0.1:17420')).toBe(true)
    expect(isLoopbackServerUrl('http://localhost:17420')).toBe(true)
    expect(isLoopbackServerUrl('https://dev27.example.com')).toBe(false)
    expect(isLoopbackServerUrl('http://10.0.0.8:17420')).toBe(false)
  })

  it('uses native picker only for local loopback Hub, never for remote Hub or remote nodes', () => {
    const prev = window.flockNative
    window.flockNative = {
      platform: 'darwin',
      setHudMode: vi.fn(),
      pickDirectory: vi.fn()
    }
    try {
      // Local daemon on loopback + hub node -> native Finder picker allowed
      expect(shouldUseNativeDirectoryPicker(hubNode, 'http://127.0.0.1:17420')).toBe(true)
      // Remote Hub server (e.g. Dev27 Hub) -> must use RemoteFolderBrowser
      expect(shouldUseNativeDirectoryPicker(hubNode, 'https://dev27.example.com')).toBe(false)
      // Remote node even when connected to local Hub -> must use RemoteFolderBrowser
      expect(shouldUseNativeDirectoryPicker(remoteMacNode, 'http://127.0.0.1:17420')).toBe(false)
    } finally {
      window.flockNative = prev
    }
  })

  it('scopes default repo path per node and rejects mismatched macOS paths on Linux Hub', () => {
    window.localStorage.clear()
    window.localStorage.setItem('flock:last_repo_path', '/Users/yilin/code/meeting-pa')
    expect(resolveDefaultRepoForNode(hubNode, 'hub', '/Users/yilin/code/meeting-pa')).toBe(
      '/root/code'
    )
    window.localStorage.setItem('flock:last_repo_path:hub', '/data/workspace/flock')
    expect(resolveDefaultRepoForNode(hubNode, 'hub', '/Users/yilin/code/meeting-pa')).toBe(
      '/data/workspace/flock'
    )
    expect(resolveDefaultRepoForNode(remoteMacNode, 'macbook-pro')).toBe('/Users/yilin/code')
    window.localStorage.clear()
  })
})
