import { api } from '../bridge'
import type { CaseInput, Snapshot, Sample } from '../contracts'

export type MarkRequest = {
  snapshot: Snapshot
  name: string
  finish: (expected?: string[]) => void
}
const requests = new EventTarget()

export function listenForMarks(show: (request: MarkRequest) => void) {
  const open = (event: Event) => show((event as CustomEvent<MarkRequest>).detail)
  requests.addEventListener('mark', open)
  return () => requests.removeEventListener('mark', open)
}

function markSnapshot({ snapshot, name }: Pick<CaseInput, 'name' | 'snapshot'>) {
  return new Promise<string[] | undefined>((finish) => {
    requests.dispatchEvent(
      new CustomEvent<MarkRequest>('mark', { detail: { snapshot, name, finish } }),
    )
  })
}

export async function saveCase(input: CaseInput, mark = false): Promise<boolean> {
  const expected = mark ? await markSnapshot(input) : input.snapshot.expected
  if (!expected) return false
  await api('/cases', 'POST', { ...input, snapshot: { ...input.snapshot, expected } })
  return true
}

export async function editExpected(id: string) {
  const sample = await api<Sample>('/cases/' + id)
  const expected = await markSnapshot(sample)
  if (!expected) return false
  await api('/cases/' + id, 'PATCH', { expected })
  return true
}
