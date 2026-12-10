import { useLocation } from 'react-router-dom'

/**
 * The router's address as text — path and query — so a test can assert where a click went and what
 * a view keeps in the URL. Assertions match a substring or an anchored pattern of it.
 */
export function Address() {
  const location = useLocation()
  return <output data-testid="address">{location.pathname + location.search}</output>
}
