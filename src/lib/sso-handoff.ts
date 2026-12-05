export type SsoExchangeResult = {
  access_token: string
  refresh_token: string
  user: { id: string; email: string }
  appId: string
}

let inFlightExchange: Promise<SsoExchangeResult | null> | null = null

function extractAndStripSsoTicket(): string | null {
  if (typeof window === 'undefined') return null

  const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash
  if (rawHash) {
    const hashParams = new URLSearchParams(rawHash)
    const ticket = hashParams.get('sso_ticket')?.trim()
    if (ticket) {
      hashParams.delete('sso_ticket')
      const nextHash = hashParams.toString()
      const cleanUrl = `${window.location.pathname}${window.location.search}${nextHash ? `#${nextHash}` : ''}`
      window.history.replaceState(null, '', cleanUrl)
      return ticket
    }
  }

  const searchParams = new URLSearchParams(window.location.search)
  const queryTicket = searchParams.get('sso_ticket')?.trim()
  if (queryTicket) {
    searchParams.delete('sso_ticket')
    const nextSearch = searchParams.toString()
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`
    window.history.replaceState(null, '', cleanUrl)
    return queryTicket
  }

  return null
}

export function consumeSsoTicketFromUrl(hubUrl: string): Promise<SsoExchangeResult | null> {
  if (inFlightExchange) return inFlightExchange

  const ticket = extractAndStripSsoTicket()
  if (!ticket) return Promise.resolve(null)

  const base = hubUrl.trim().replace(/\/+$/, '')
  inFlightExchange = (async () => {
    const response = await fetch(`${base}/api/apps-storage/auth/exchange-sso`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload?.access_token || !payload?.refresh_token) {
      throw new Error(
        typeof payload?.error === 'string' ? payload.error : `SSO login failed (HTTP ${response.status}).`,
      )
    }
    return payload as SsoExchangeResult
  })()

  return inFlightExchange
}
