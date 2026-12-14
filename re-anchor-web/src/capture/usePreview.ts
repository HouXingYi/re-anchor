import { useState, useRef, useLayoutEffect } from 'react'

import type { Fingerprint, Evidence } from '../contracts'
import { useStudio, useWire } from '../shared/hooks'
import { fault, invoke } from '../bridge'

import type { Draft } from './useIntent'

export type PageState = { url: string; loading?: boolean }
const PREVIEW_DELAY_MS = 320

export function usePreview(page: PageState, draft?: Draft, fingerprint?: Fingerprint) {
  const { workspace } = useStudio()
  const [report, setReport] = useState<Evidence>()
  const [problem, setProblem] = useState('')
  const [raw, setRaw] = useState(false)
  const [counts, setCounts] = useState<Record<number, number>>({})
  const requestId = useRef(0)
  function invalidate(message = '') {
    requestId.current++
    setReport(undefined)
    setProblem(message)
  }
  async function preview() {
    if (!fingerprint || !draft?.css.trim()) return
    const id = ++requestId.current
    try {
      const result = await invoke<Evidence>('matcher.preview', { fingerprint, cssOnly: raw })
      if (id !== requestId.current) return
      setReport(result)
      setProblem('')
      const original = draft.options[draft.selected].fingerprint.target.css[0]
      if (!raw && draft.css === original)
        setCounts((previous) => ({ ...previous, [draft.selected]: result.count }))
    } catch (error) {
      if (id === requestId.current) invalidate(fault(error))
    }
  }
  useWire('matcher.stale', () => {
    if (draft && workspace === 'browse') invalidate('页面内容已改变，请重新预览。')
  })
  useLayoutEffect(() => setRaw(false), [draft?.options])
  useLayoutEffect(() => {
    invalidate()
    setCounts({})
  }, [page.url, page.loading, workspace, draft?.options])
  useLayoutEffect(() => {
    invalidate()
    if (!draft || workspace !== 'browse') return
    void invoke('matcher.clear').catch(() => {})
    const timer = window.setTimeout(preview, PREVIEW_DELAY_MS)
    return () => {
      clearTimeout(timer)
      requestId.current++
    }
  }, [draft, workspace, raw])
  return { report, problem, raw, setRaw, counts, preview, invalidate }
}

export type PreviewState = ReturnType<typeof usePreview>
