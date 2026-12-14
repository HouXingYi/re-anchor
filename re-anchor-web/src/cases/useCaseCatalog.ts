import { useState, useEffect, useMemo } from 'react'

import type { Sample, Fixture } from '../contracts'
import { api, fault, invoke } from '../bridge'

import type { CaseSource, CaseSummary } from './execution'

export function useCaseCatalog(onError: (message: string) => void) {
  const [fixtures, setFixtures] = useState<Fixture[]>([])
  const [samples, setSamples] = useState<Sample[]>([])
  const [source, setSource] = useState<CaseSource>('fixture')
  const [keyword, setKeyword] = useState('')
  const [selectedId, selectCase] = useState('')
  const [versions, setVersions] = useState<Sample[]>([])
  const [version, changeVersion] = useState(0)
  const builtin = source === 'fixture'
  const list = useMemo<CaseSummary[]>(() => {
    const options = builtin ? fixtures : samples.filter((sample) => sample.source === 'snapshot')
    return options.filter(
      (item) => item.name.includes(keyword) || item.description?.includes(keyword),
    )
  }, [fixtures, samples, builtin, keyword])
  const selected = list.find((item) => item.id === selectedId) || list[0]
  const current = versions.find((item) => item.version === version) || versions.at(-1)
  useEffect(() => {
    invoke<Fixture[]>('testing.list')
      .then(setFixtures)
      .catch((error) => onError(fault(error)))
    api<Sample[]>('/cases')
      .then(setSamples)
      .catch((error) => onError(fault(error)))
  }, [onError])
  useEffect(() => {
    setVersions([])
    changeVersion(0)
    if (builtin || !selected) return
    let active = true
    api<Sample>('/cases/' + selected.id)
      .then((data) => {
        if (active)
          setVersions((data.versions || [data]).slice().sort((a, b) => a.version - b.version))
      })
      .catch((error) => {
        if (active) onError(fault(error))
      })
    return () => {
      active = false
    }
  }, [selected?.id, builtin, onError])
  function changeSource(next: CaseSource) {
    setSource(next)
    selectCase('')
    setKeyword('')
  }
  function onRegistered(item: Sample) {
    setSamples((old) => [...old, item])
  }
  return {
    source,
    changeSource,
    builtin,
    keyword,
    setKeyword,
    selected,
    selectCase,
    list,
    versions,
    current,
    changeVersion,
    samples,
    onRegistered,
  }
}

export type CaseCatalog = ReturnType<typeof useCaseCatalog>
