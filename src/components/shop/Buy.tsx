import { useEffect, useState, type FormEvent } from 'react'
import { api, explain } from '../../account/api'
import { price, priceNow, type Product } from '../../content/shop'
import { loadPaddle, PADDLE_TOKEN } from './paddle'
import { Arrow } from '../ui'

// Gumroad's checkout script, added once and only when a digital product is on sale.
// It turns links to Gumroad products into a checkout that opens over our page.
function useGumroad(on: boolean) {
  useEffect(() => {
    if (!on || document.querySelector('script[data-gumroad]')) return
    const s = document.createElement('script')
    s.src = 'https://gumroad.com/js/gumroad.js'
    s.async = true
    s.dataset.gumroad = ''
    document.body.appendChild(s)
  }, [on])
}

/** Software sold through Paddle: the licence key joins the buyer's account when they're signed in. */
function PaddleBuy({ p, priceId }: { p: Product; priceId: string }) {
  const early = p.kind === 'software' && !!p.earlyAccess
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function open() {
    setBusy(true)
    setFailed(false)
    try {
      const [P, me] = await Promise.all([loadPaddle(), api.me()])
      P.Checkout.open({
        items: [{ priceId, quantity: 1 }],
        ...(me.ok ? { customer: { email: me.data.user.email }, customData: { user_id: me.data.user.id } } : {}),
        settings: { displayMode: 'overlay', theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark' },
      })
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }

  return (
    <div className="buy">
      <button className="cta cta--primary" type="button" onClick={open} disabled={busy}>
        <span>{busy ? 'Opening checkout…' : `${early ? 'Get early access' : 'Buy'} · ${priceNow(p)}`}</span>
        <Arrow />
      </button>
      {failed && (
        <p className="form__error" role="alert">
          The checkout couldn’t open. Please check your connection and try again.
        </p>
      )}
      <p className="muted buy__note">
        {early
          ? `Early access: your licence key and the current beta build straight away, by email and in your account, and the full version when it’s released. ${price(p)} after launch. Payments by Paddle.`
          : 'Instant licence key by email and in your account. Payments by Paddle.'}
      </p>
    </div>
  )
}

/** Buy or Download, or "Coming soon" with a way to hear when it's out. `option` is e.g. "Black, M". */
export function Buy({ p, option }: { p: Product; option?: string }) {
  const digital = p.kind !== 'merch'
  const paddlePrice = p.kind === 'software' && PADDLE_TOKEN ? p.paddlePrice : undefined
  useGumroad(digital && !!p.checkout && !paddlePrice)

  if (p.kind === 'software' && p.download)
    return (
      <div className="buy">
        <a className="cta cta--primary" href={p.download} rel="noopener">
          <span>Download {p.name}</span>
          <Arrow />
        </a>
        {/* its licence terms, from the specs, under the button */}
        {p.specs.find(([k]) => k === 'Licence') && <p className="muted buy__note">{p.specs.find(([k]) => k === 'Licence')![1]}</p>}
      </div>
    )

  if (paddlePrice) return <PaddleBuy p={p} priceId={paddlePrice} />

  if (!p.checkout) return <NotifyMe p={p} option={option} />

  return (
    <div className="buy">
      <a
        className="cta cta--primary"
        href={p.checkout}
        target="_blank"
        rel="noopener noreferrer"
        {...(digital ? { 'data-gumroad-overlay-checkout': 'true' } : {})}
      >
        <span>
          {digital ? 'Buy' : 'Order'} · {price(p)}
        </span>
        <Arrow />
      </a>
    </div>
  )
}

/** Not on sale yet: "Coming soon", and an email sign-up for one message when it's out. */
function NotifyMe({ p, option }: { p: Product; option?: string }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    const r = await api.notifyMe({ product: p.id, email: String(f.get('email') || ''), detail: option ?? '', _gotcha: String(f.get('_gotcha') || '') })
    setBusy(false)
    if (r.ok) setDone(true)
    else setError(['unavailable', 'unreachable', 'not_configured'].includes(r.data.error ?? '') ? 'We couldn’t save that just now. Please try again later.' : explain(r.data.error))
  }

  return (
    <div className="buy buy--soon">
      <span className="cta cta--disabled" aria-disabled="true">
        <span>Coming soon</span>
      </span>
      {done ? (
        <p className="notify__done" role="status">
          You’re on the list. We’ll email you once, when it’s out.
        </p>
      ) : !open ? (
        <button className="text-link notify__open" type="button" onClick={() => setOpen(true)}>
          Tell me when it’s out <Arrow />
        </button>
      ) : (
        <form className="notify" onSubmit={submit} noValidate>
          <label className="field notify__field">
            <span>Your email{option ? ` · ${option}` : ''}</span>
            <input name="email" type="email" autoComplete="email" required autoFocus placeholder="you@example.com" />
          </label>
          <input className="hp" type="text" name="_gotcha" tabIndex={-1} autoComplete="off" aria-hidden />
          <button className="cta cta--primary" type="submit" disabled={busy}>
            <span>{busy ? 'Saving…' : 'Notify me'}</span>
          </button>
          <p className="notify__note muted">One email when it launches. Nothing else.</p>
          {error && (
            <p className="form__error notify__error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  )
}
