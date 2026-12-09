import { useState, type FormEvent } from 'react'
import { api, explain, type Me } from '../account/api'
import { Link } from './Link'
import { Arrow } from './ui'

// The help form (problems and questions, saved on the admin page and emailed to the team) and the
// "keep testing?" panel for a tester whose beta key has ended. Server side: server/accounts/support.ts.

const HELP_TOPICS = ['A problem', 'A question', 'Something else'] as const
const ABOUT = ['VANTA', 'Pixel Forge', 'My account or licence key', 'An order or payment', 'Something else']

/** "A problem or a question?": on /help and on the account page. Signed in, it's from the account's address. */
export function HelpForm({ me, page, product = '' }: { me?: Me | null; page: string; product?: string }) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const v = (k: string) => String(f.get(k) || '')
    if (v('message').trim().length < 5) return setError('Please tell us what happened, or what you’d like to know.')
    setBusy(true)
    setError('')
    const r = await api.help({
      name: v('name'),
      email: me?.user.email ?? v('email'),
      topic: v('topic'),
      product: v('product'),
      message: v('message'),
      page,
      _gotcha: v('_gotcha'),
    })
    setBusy(false)
    if (r.ok) setDone(true)
    else
      setError(
        ['unavailable', 'unreachable', 'not_configured'].includes(r.data.error ?? '')
          ? 'We couldn’t send it just now. Please try again in a few minutes.'
          : explain(r.data.error),
      )
  }

  if (done)
    return (
      <p className="notice account__notice" role="status">
        Thank you. It’s with our team, and we’ll reply by email
        {me ? ` to ${me.user.email}` : ''}, usually within a day or two.
      </p>
    )

  return (
    <form className="form account__form help-form" onSubmit={submit} noValidate>
      <div className="form__grid">
        {!me && (
          <>
            <label className="field">
              <span>Your name</span>
              <input name="name" autoComplete="name" maxLength={80} />
            </label>
            <label className="field">
              <span>Email</span>
              <input name="email" type="email" autoComplete="email" required />
            </label>
          </>
        )}
        <label className="field">
          <span>Is it…</span>
          <select name="topic" defaultValue={HELP_TOPICS[0]}>
            {HELP_TOPICS.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>About</span>
          <select name="product" defaultValue={ABOUT.includes(product) ? product : ABOUT[0]}>
            {ABOUT.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="field field--wide">
        <span>
          What happened, or what would you like to know? <em>for an error, what you did just before, and what it said</em>
        </span>
        <textarea name="message" rows={6} maxLength={5000} required />
      </label>
      <input className="hp" type="text" name="_gotcha" tabIndex={-1} autoComplete="off" aria-hidden />
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <div className="form__foot">
        <button className="cta cta--primary" type="submit" disabled={busy}>
          <span>{busy ? 'Sending…' : 'Send'}</span>
          <Arrow />
        </button>
        <p className="form__note muted">
          A crash or a bug in VANTA? The Send feedback button in its window attaches the logs we need. We use your details only to reply. See our{' '}
          <Link to="/privacy">privacy notice</Link>.
        </p>
      </div>
    </form>
  )
}

const today = () => new Date().toISOString().slice(0, 10)
const longDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

/**
 * "Your beta has ended. Keep testing?": on the account page, the product page and /beta/continue
 * (the link in the email and in the plugin). Asking makes a request the owner approves.
 */
export function ContinueBeta({
  licenceKey,
  product,
  expires,
  asked: askedBefore = false,
}: {
  licenceKey: string
  product: string
  expires: string | null
  asked?: boolean
}) {
  const [asked, setAsked] = useState(askedBefore)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const ended = !!expires && expires < today()

  async function ask() {
    setBusy(true)
    setError('')
    const r = await api.askToContinue(licenceKey, note)
    setBusy(false)
    if (r.ok) setAsked(true)
    else setError(r.data.error === 'revoked' ? 'This beta key has been turned off.' : explain(r.data.error))
  }

  if (asked)
    return (
      <div className="continue-beta" role="status">
        <p className="label">Keep testing</p>
        <p>Thank you: we’ve got your request. We’ll email you when your key is extended, usually within a day or two.</p>
      </div>
    )
  return (
    <div className="continue-beta">
      <p className="label">Keep testing</p>
      <p>
        {expires ? `Your ${product} beta ${ended ? 'ended' : 'ends'} on ${longDate(expires)}.` : `Your ${product} beta has ended.`} Would you like to keep
        testing? Tell us, and we’ll extend your key. You keep the same key, and there’s nothing to reinstall.
      </p>
      <label className="field field--wide">
        <span>
          Anything to tell us? <em>optional</em>
        </span>
        <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. what you’d like to try next" />
      </label>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <button className="cta cta--primary" type="button" onClick={ask} disabled={busy}>
        <span>{busy ? 'Sending…' : 'Yes, I’d like to continue'}</span>
        <Arrow />
      </button>
    </div>
  )
}
