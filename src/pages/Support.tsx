import { useEffect, useState } from 'react'
import { api, type ContinueStatus, type Me } from '../account/api'
import { Link } from '../components/Link'
import { PageHead } from '../components/PageHead'
import { ContinueBeta, HelpForm } from '../components/Support'
import { queryParam } from '../router'

// /help: the help form, for anyone (the links in our emails come here). /beta/continue?key=: the
// "keep testing?" page, from the email a tester gets when their beta ends and from the plugin.

export function HelpPage() {
  const [me, setMe] = useState<Me | null>(null)
  useEffect(() => {
    void api.me().then((r) => r.ok && setMe(r.data))
  }, [])
  return (
    <>
      <PageHead label="Help" title="A problem or a question?">
        Tell us here: an error in our software, something about your account or an order, or anything you’d like to know. Our team reads every one and replies
        by email.
      </PageHead>
      <section className="section section--tight">
        <div className="wrap">
          <div className="help">
            <HelpForm me={me} page={queryParam('from') ? `/help (from ${queryParam('from')})` : '/help'} product={queryParam('about') ?? ''} />
            {me ? null : (
              <p className="muted help__aside">
                Have an account? <Link to="/account">Sign in</Link> first and we’ll know which licence it’s about.
              </p>
            )}
          </div>
        </div>
      </section>
    </>
  )
}

export function ContinueBetaPage() {
  const key = queryParam('key') ?? ''
  const [info, setInfo] = useState<{ product: string; expires: string | null; status: ContinueStatus } | null | 'missing'>(key ? null : 'missing')
  useEffect(() => {
    if (key) void api.continueInfo(key).then((r) => setInfo(r.ok ? r.data : 'missing'))
  }, [key])
  return (
    <>
      <PageHead label="Beta access" title="Keep testing?" />
      <section className="section section--tight">
        <div className="wrap">
          <div className="help">
            {info === null ? (
              <p className="muted">Loading…</p>
            ) : info === 'missing' ? (
              <p className="muted">
                We couldn’t find that beta key. Please open the link from your email again, or <Link to="/help?about=VANTA">tell us on the help form</Link>.
              </p>
            ) : info.status === 'revoked' ? (
              <p className="muted">
                This beta key has been turned off. If you think that’s a mistake, <Link to="/help?about=VANTA">tell us on the help form</Link>.
              </p>
            ) : info.status === 'active' ? (
              <p className="muted">
                Your {info.product} beta is still running
                {info.expires ? ` until ${info.expires}` : ''}: there’s nothing to do yet.
              </p>
            ) : (
              <ContinueBeta licenceKey={key} product={info.product} expires={info.expires} asked={info.status === 'asked'} />
            )}
          </div>
        </div>
      </section>
    </>
  )
}
