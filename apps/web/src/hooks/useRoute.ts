import { useEffect, useState } from 'react'
import { currentRoute, type Route } from '../router'

/** Re-renders on every hash change; the whole site routes through this. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => currentRoute())

  useEffect(() => {
    const onChange = () => setRoute(currentRoute())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  useEffect(() => {
    document.title = route.title
  }, [route.title])

  return route
}
