import { useState } from 'react'
import { ipc } from '../../services/ipc-client'

type OpenLinkChannel = 'official-homepage:open' | 'user-survey:open'

const opening = new Map<OpenLinkChannel, Promise<boolean>>()

function openOnce(channel: OpenLinkChannel): Promise<boolean> {
  const current = opening.get(channel)
  if (current) return current
  const request = ipc.invoke(channel).then(result => result.success, () => false).finally(() => opening.delete(channel))
  opening.set(channel, request)
  return request
}

export function useOpenLink(channel: OpenLinkChannel, onOpened: () => void) {
  const [failed, setFailed] = useState(false)
  const open = async () => {
    setFailed(false)
    if (await openOnce(channel)) onOpened()
    else setFailed(true)
  }
  return { failed, open: () => void open() }
}
