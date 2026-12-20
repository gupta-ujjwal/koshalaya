import { useSyncExternalStore } from 'react'

const QUERY = '(hover: hover) and (pointer: fine)'

function subscribe(onChange: () => void): () => void {
  const mql = window.matchMedia(QUERY)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

/** True only for pointers that support real hover (mouse/trackpad) — avoids
 *  the well-known mobile quirk where a tap leaves an element "stuck" in a
 *  hover/spotlight state. Shared by HoverTile and CardSpotlight. */
export function useHasHover(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false,
  )
}
