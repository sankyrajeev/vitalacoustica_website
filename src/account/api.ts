// The account pages' side of /api/account/ (server/accounts/).

/**
 * Passwords never leave the browser. We send a slow, salted hash instead: PBKDF2-SHA256 with
 * 600,000 rounds, salted with our name and the email address. The server then stores a salted
 * HMAC of that. Changing any of this would lock every account out, so it stays fixed.
 */
export async function passwordHash(email: string, password: string) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(`vitalacoustica-account:${email.trim().toLowerCase()}`), iterations: 600_000 },
    key,
    256,
  )
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export type Licence = {
  key: string
  product: string
  name: string
  edition: string
  maxDevices: number
  expires: string | null
  revoked: boolean
  /** a beta key whose tester has asked to keep testing */
  askedToContinue?: boolean
  orderId: string | null
  created: number
  download: boolean
  devices: { machine: string; name: string; activated: number }[]
}

export type Order = {
  id: string
  status: string
  currency: string | null
  total: number | null
  invoice: string | null
  created: number
  items: { product: string; name: string; quantity: number }[]
}

export type Me = {
  user: { id: string; admin?: boolean; email: string; name: string | null; hasPassword: boolean; google: boolean }
  licences: Licence[]
  orders: Order[]
}

export type Tester = {
  key: string
  product: string
  email: string
  note: string | null
  expires: string | null
  revoked: boolean
  created: number
  devices: number
  termsAccepted: string | null
  termsVersion: string | null
  lastSeen: number | null
  version: string | null
  sessions: number
  feedback: number
  crashes: number
}

/** A Pixel Forge key given from the admin page. */
export type GivenKey = { key: string; email: string; note: string | null; expires: string | null; revoked: boolean; created: number; devices: number; lastSeen: number | null }

export type Report = {
  id: number
  received_at: number
  product: string | null
  key: string | null
  machine: string
  type: string
  email: string
  crash: number
  message: string
  system: string
  log_size: number | null
  logs?: string
}

export type BetaRequest = {
  id: number
  product: string
  email: string
  name: string | null
  about: string | null
  system: string | null
  daw: string | null
  status: 'pending' | 'approved' | 'declined'
  licence_key: string | null
  created_at: number
  decided_at: number | null
}

export type Result<T = Record<string, unknown>> = { ok: boolean; status: number; data: T & { error?: string; status?: string } }

async function request<T>(path: string, body?: unknown): Promise<Result<T>> {
  try {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
    const data = await res.json().catch(() => ({ error: 'unreachable' }))
    return { ok: res.ok, status: res.status, data }
  } catch {
    return { ok: false, status: 0, data: { error: 'unreachable' } as T & { error: string } }
  }
}

export const api = {
  me: () => request<Me>('/api/account/me'),
  options: () => request<{ google: boolean }>('/api/account/options'),
  signup: async (email: string, name: string, password: string) => request('/api/account/signup', { email, name, password: await passwordHash(email, password) }),
  login: async (email: string, password: string) => request('/api/account/login', { email, password: await passwordHash(email, password) }),
  logout: () => request('/api/account/logout', {}),
  forgot: (email: string) => request('/api/account/forgot', { email }),
  resend: (email: string) => request('/api/account/resend', { email }),
  resetInfo: (token: string) => request<{ email: string }>(`/api/account/reset?token=${encodeURIComponent(token)}`),
  reset: async (token: string, email: string, password: string) => request('/api/account/reset', { token, password: await passwordHash(email, password) }),
  changePassword: async (email: string, current: string | null, next: string) =>
    request('/api/account/password', { current: current === null ? undefined : await passwordHash(email, current), next: await passwordHash(email, next) }),
  removeDevice: (key: string, machine: string) => request('/api/account/device/remove', { key, machine }),
  admin: {
    testers: () => request<{ testers: Tester[] }>('/api/admin/beta'),
    feedback: (crashOnly: boolean) => request<{ feedback: Report[] }>(`/api/admin/feedback${crashOnly ? '?crash=1' : ''}`),
    report: (id: number) => request<{ item: Report }>(`/api/admin/feedback/item?id=${id}`),
    issue: (b: { email: string; name: string; expires: string; note: string; send: boolean; message?: string }) => request<{ key: string; sent: boolean }>('/api/admin/beta/issue', b),
    keys: () => request<{ keys: GivenKey[] }>('/api/admin/keys'),
    giveKey: (b: { email: string; name: string; expires: string; note: string; send: boolean; message?: string }) => request<{ key: string; sent: boolean }>('/api/admin/keys/issue', b),
    resendKey: (key: string, message = '') => request<{ sent: string }>('/api/admin/keys/resend', { key, message }),
    revoke: (key: string) => request<{ status: string; emailed: boolean }>('/api/admin/beta/revoke', { key }),
    resendInvite: (key: string, message = '') => request<{ sent: string }>('/api/admin/beta/resend', { key, message }),
    requests: (status: BetaRequest['status']) => request<{ requests: BetaRequest[] }>(`/api/admin/beta/requests?status=${status}`),
    approve: (id: number, expires: string, message = '') => request<{ key: string; sent: boolean }>('/api/admin/beta/approve', { id, expires, message }),
    decline: (id: number) => request('/api/admin/beta/decline', { id }),
    testEmail: (which: string) => request<{ sent: string }>('/api/admin/test-email', { which }),
    status: () => request<Record<'database' | 'email' | 'admins' | 'vantaKey' | 'pixelForgeKey' | 'downloads' | 'paddle' | 'google', boolean>>('/api/admin/status'),
    launchAlerts: () => request<{ alerts: { product: string; name: string; waiting: number; told: number }[] }>('/api/admin/launch'),
    sendLaunch: (product: string) => request<{ sent: number; left: number }>('/api/admin/launch/send', { product }),
    newsletter: () => request<NewsletterOverview>('/api/admin/newsletter'),
    chat: () => request<ChatOverview>('/api/admin/chat'),
    teach: (b: { question: string; answer: string; id?: number; logId?: number }) => request('/api/admin/chat/teach', b),
    forget: (id: number) => request('/api/admin/chat/forget', { id }),
    dismiss: (id: number) => request('/api/admin/chat/dismiss', { id }),
    testEdition: () => request<{ sent: string; posts: number }>('/api/admin/newsletter/test', {}),
    help: (status: 'open' | 'done') => request<{ requests: HelpItem[] }>(`/api/admin/help?status=${status}`),
    markHelp: (id: number, done: boolean) => request('/api/admin/help/mark', { id, done }),
    extensions: () => request<{ extensions: Extension[] }>('/api/admin/beta/extensions'),
    extend: (id: number, expires: string, message = '') => request<{ status: string; sent: boolean }>('/api/admin/beta/extend', { id, expires, message }),
    declineExtension: (id: number) => request('/api/admin/beta/extend/decline', { id }),
    testInvite: () => request<{ sent: string }>('/api/admin/newsletter/invite/test', {}),
    invite: () => request<LetterProgress>('/api/admin/newsletter/invite', {}),
    testLetter: (l: LetterDraft) => request<{ sent: string }>('/api/admin/newsletter/letter/test', l),
    sendLetter: (l: LetterDraft) => request<LetterProgress>('/api/admin/newsletter/letter', l),
  },
  notifyMe: (b: { product: string; email: string; detail: string; _gotcha: string }) => request('/api/notify', b),
  help: (b: { name: string; email: string; topic: string; product: string; message: string; page: string; _gotcha: string }) => request('/api/help', b),
  continueInfo: (key: string) => request<{ product: string; expires: string | null; status: ContinueStatus }>(`/api/beta/continue?key=${encodeURIComponent(key)}`),
  askToContinue: (key: string, note = '') => request<{ status: 'asked' }>('/api/beta/continue', { key, note }),
  requestBeta: (b: { product: string; name: string; email: string; about: string; system: string; daw: string; _gotcha: string }) => request('/api/beta/request', b),
  downloads: (product: string) => request<{ version?: string; files: { id: number; name: string; size: number }[]; note?: string }>(`/api/account/downloads?product=${encodeURIComponent(product)}`),
}

/** Plain words for the server's error codes. */
export function explain(error: string | undefined) {
  switch (error) {
    case 'invalid_email':
      return 'Please enter a valid email address.'
    case 'invalid_credentials':
      return 'That email and password don’t match an account.'
    case 'unverified':
      return 'Please confirm your email address first, with the link we emailed you. It can take a minute, and may be in your spam folder.'
    case 'email_failed':
      return 'We couldn’t send the email just now. Please try again in a few minutes, or tell us on the help form at vitalacoustica.com/help.'
    case 'rate_limited':
      return 'Too many attempts. Please wait a little and try again.'
    case 'wrong_password':
      return 'Your current password isn’t right.'
    case 'missing_text':
      return 'Write a subject and a message.'
    case 'invalid_button':
      return 'A button needs both its words and a link starting with https://.'
    case 'nobody':
      return 'Everyone has been asked already.'
    case 'still_active':
      return 'Your beta is still running: there’s nothing to do yet.'
    case 'invalid_expiry':
      return 'Choose an end date in the future.'
    case 'link_expired':
      return 'This link has expired or has already been used. Please ask for a new one.'
    case 'not_configured':
    case 'unreachable':
      return 'Accounts aren’t available just now. Please try again later.'
    default:
      return 'Something went wrong. Please try again.'
  }
}

export const MIN_PASSWORD = 10

export type NewsletterOverview = {
  subscribers: { active: number; pending: number; unsubscribed: number }
  editions: { id: string; subject: string; status: 'sending' | 'sent' | 'empty'; sent: number; created_at: number; finished_at: number | null; posts: number }[]
  dailyLimit: number
  /** The founder's invitation to people who already know us. */
  invite: { toAsk: number; groups: { beta: number; requests: number; accounts: number; launch: number }; invited: number; joined: number; sending: boolean }
  audiences: { subscribers: number; beta: number }
  letters: { id: number; kind: 'letter' | 'invite'; audience: string; subject: string; status: 'sending' | 'sent'; sent: number; created_at: number; finished_at: number | null }[]
}

export type ContinueStatus = 'ended' | 'ending' | 'active' | 'asked' | 'revoked'
export type HelpItem = { id: number; created_at: number; email: string; name: string | null; account: number; topic: string; product: string | null; message: string; page: string | null; status: 'open' | 'done'; done_at: number | null }
export type Extension = { id: number; key: string; email: string; name: string | null; note: string | null; created_at: number; product: string; expires: string | null }

export type LetterDraft = { audience: 'subscribers' | 'beta'; subject: string; body: string; buttonLabel: string; buttonUrl: string }
export type LetterProgress = { id: number; sent: number; left: number }

export type ChatLogRow = { id: number; asked_at: number; question: string; answer: string; unsure?: number; page: string | null }
export type ChatOverview = {
  open: ChatLogRow[]
  recent: ChatLogRow[]
  taught: { id: number; question: string; answer: string; updated_at: number }[]
  week: { asked: number; unsure: number }
}
