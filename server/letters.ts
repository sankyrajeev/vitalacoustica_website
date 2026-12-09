// Letters from the founder, written and sent from the admin page (migrations/0009_newsletter_letters.sql):
//
//   • a letter to The Acoustica Edit's subscribers (each with their unsubscribe link), or to the
//     VANTA beta testers (replies go to the beta address);
//   • the one-off invitation to join The Acoustica Edit, to everyone who already knows us: beta
//     testers, beta requests, account holders and launch sign-ups. Each gets a "Yes, add me" button;
//     only those who press it are added (it confirms them, as the sign-up form's email does). Anyone
//     already on the list, waiting to confirm, invited before, or unsubscribed is never asked.
//
// Everything signs off with the founder's name (server/emails.ts, FOUNDER). Letters share the
// newsletter's daily allowance (NEWSLETTER_DAILY_LIMIT, default 80) with the weekly edition, which
// goes first; whatever doesn't fit today is finished by the daily cron on the following days.

import type { D1Database } from './accounts/db.ts'
import { founderLetter, newsletterInvite, type Letter, type Mail } from './emails.ts'
import { brand, canSend, dailyLimit, newToken, seconds, send, sentToday, site, unsubscribeLink, type NewsletterEnv } from './newsletter.ts'

export type LettersEnv = NewsletterEnv & { BETA_REPLY_TO?: string }
export type Audience = 'subscribers' | 'beta'
type Kind = 'letter' | 'invite'
type Row = { id: number; kind: Kind; audience: Audience | 'known'; subject: string; body: string; button_label: string | null; button_url: string | null }

/** Everyone who already knows us, as lower-case addresses: the invitation's list before filtering. */
const GROUPS = {
  beta: "SELECT lower(trim(email)) AS email FROM licences WHERE edition = 'Beta'",
  requests: 'SELECT lower(trim(email)) AS email FROM beta_requests',
  accounts: 'SELECT lower(trim(email)) AS email FROM users',
  launch: 'SELECT lower(trim(email)) AS email FROM launch_alerts',
} as const
const NOT_ASKED = 'email NOT IN (SELECT email FROM newsletter_subscribers)'
const KNOWN = `SELECT email FROM (${Object.values(GROUPS).join(' UNION ')}) WHERE ${NOT_ASKED}`

const today = (now: number) => new Date(now).toISOString().slice(0, 10)
const BETA = "SELECT DISTINCT lower(trim(email)) AS email FROM licences WHERE edition = 'Beta' AND revoked = 0 AND (expires IS NULL OR expires >= ?)"

const betaReply = (env: LettersEnv) => env.BETA_REPLY_TO || 'beta@vitalacoustica.com'

/** The letter typed on the admin page, checked; or what's wrong with it. */
export function readLetter(raw: unknown): { audience: Audience; letter: Letter } | { error: string } {
  const r = (raw ?? {}) as Record<string, unknown>
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const audience = r.audience === 'beta' ? 'beta' : r.audience === 'subscribers' ? 'subscribers' : null
  const subject = str(r.subject, 150)
  const body = typeof r.body === 'string' ? r.body.replace(/\r\n/g, '\n').trim().slice(0, 8000) : ''
  const label = str(r.buttonLabel, 40)
  const url = str(r.buttonUrl, 500)
  if (!audience) return { error: 'invalid_audience' }
  if (!subject || !body) return { error: 'missing_text' }
  if ((label || url) && !(label && /^https?:\/\/\S+$/.test(url))) return { error: 'invalid_button' }
  return { audience, letter: { subject, body, ...(label ? { button: { label, url } } : {}) } }
}

const letterOf = (r: Row): Letter => ({ subject: r.subject, body: r.body, ...(r.button_label && r.button_url ? { button: { label: r.button_label, url: r.button_url } } : {}) })

/** The next people a letter is due to, at most `limit`. */
async function due(db: D1Database, r: Row, limit: number, now: number): Promise<{ email: string; token?: string }[]> {
  if (r.audience === 'known') return (await db.prepare(`${KNOWN} ORDER BY email LIMIT ?`).bind(limit).all<{ email: string }>()).results
  const done = 'email NOT IN (SELECT email FROM newsletter_letter_sends WHERE letter_id = ?)'
  if (r.audience === 'beta')
    return (await db.prepare(`SELECT email FROM (${BETA}) WHERE ${done} ORDER BY email LIMIT ?`).bind(today(now), r.id, limit).all<{ email: string }>()).results
  return (
    await db
      .prepare(`SELECT email, token FROM newsletter_subscribers WHERE status = 'active' AND ${done} ORDER BY confirmed_at LIMIT ?`)
      .bind(r.id, limit)
      .all<{ email: string; token: string }>()
  ).results
}

/** Sends one letter to as many of its people as the budget allows; returns how many it reached. */
async function deliver(env: LettersEnv, db: D1Database, r: Row, budget: number, now: number) {
  const base = site(env)
  const list = await due(db, r, budget, now)
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100)
    const t = seconds(now)
    if (r.kind === 'invite') {
      // each gets a waiting subscription of their own; the button confirms it
      const people = chunk.map((p) => ({ email: p.email, token: newToken() }))
      await send(env, people.map((p) => ({ to: p.email, mail: newsletterInvite(brand(base), `${base}/api/newsletter/confirm?t=${encodeURIComponent(p.token)}`) })))
      await db.batch([
        ...people.map((p) =>
          db
            .prepare("INSERT OR IGNORE INTO newsletter_subscribers (email, token, status, created_at, confirm_sent_at, source) VALUES (?, ?, 'pending', ?, ?, 'invite')")
            .bind(p.email, p.token, t, t),
        ),
        ...record(db, r.id, people, t),
      ])
    } else {
      const letter = letterOf(r)
      await send(
        env,
        chunk.map((p) =>
          r.audience === 'beta'
            ? { to: p.email, mail: founderLetter(brand(base), letter, { audience: 'beta' }), replyTo: betaReply(env) }
            : { to: p.email, mail: founderLetter(brand(base), letter, { audience: 'subscribers', unsubscribe: unsubscribeLink(base, p.token!) }), unsubscribe: unsubscribeLink(base, p.token!) },
        ),
      )
      await db.batch(record(db, r.id, chunk, t))
    }
  }
  if (!(await due(db, r, 1, now)).length) await db.prepare("UPDATE newsletter_letters SET status = 'sent', finished_at = ? WHERE id = ?").bind(seconds(now), r.id).run()
  return list.length
}

const record = (db: D1Database, id: number, people: { email: string }[], t: number) => [
  ...people.map((p) => db.prepare('INSERT OR IGNORE INTO newsletter_letter_sends (letter_id, email, sent_at) VALUES (?, ?, ?)').bind(id, p.email, t)),
  db.prepare('UPDATE newsletter_letters SET sent = sent + ? WHERE id = ?').bind(people.length, id),
]

/** Run by the daily cron after the weekly edition, and straight after a letter is started: sends what's waiting, oldest first. */
export async function runLetters(env: LettersEnv, db: D1Database, now = Date.now()) {
  let sent = 0
  if (!canSend(env)) return { sent }
  const rows = (await db.prepare("SELECT * FROM newsletter_letters WHERE status = 'sending' ORDER BY id").all<Row>()).results
  for (const r of rows) {
    const budget = dailyLimit(env) - (await sentToday(db, now))
    if (budget <= 0) break
    sent += await deliver(env, db, r, budget, now)
  }
  return { sent }
}

async function left(db: D1Database, id: number, now: number) {
  const r = await db.prepare('SELECT * FROM newsletter_letters WHERE id = ?').bind(id).first<Row>()
  return r ? (await due(db, r, 100000, now)).length : 0
}

/** Sends what fits today, then says how far this letter has got. */
async function progress(env: LettersEnv, db: D1Database, id: number, now: number) {
  await runLetters(env, db, now)
  const sent = (await db.prepare('SELECT sent FROM newsletter_letters WHERE id = ?').bind(id).first<{ sent: number }>())?.sent ?? 0
  return { id, sent, left: await left(db, id, now) }
}

async function start(env: LettersEnv, db: D1Database, kind: Kind, audience: Row['audience'], letter: Letter, now: number) {
  const row = await db
    .prepare("INSERT INTO newsletter_letters (kind, audience, subject, body, button_label, button_url, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'sending', ?) RETURNING id")
    .bind(kind, audience, letter.subject, letter.body, letter.button?.label ?? null, letter.button?.url ?? null, seconds(now))
    .first<{ id: number }>()
  return progress(env, db, row!.id, now)
}

/** POST /api/admin/newsletter/letter: starts sending a letter; what doesn't fit today goes on the following days. */
export async function startLetter(env: LettersEnv, db: D1Database, audience: Audience, letter: Letter, now = Date.now()) {
  return start(env, db, 'letter', audience, letter, now)
}

/**
 * POST /api/admin/newsletter/invite: invites everyone not yet asked (null if there's nobody). Only one
 * invitation runs at a time; pressing again while one is going sends what fits today.
 */
export async function startInvite(env: LettersEnv, db: D1Database, now = Date.now()) {
  const running = await db.prepare("SELECT id FROM newsletter_letters WHERE kind = 'invite' AND status = 'sending'").first<{ id: number }>()
  if (running) return progress(env, db, running.id, now)
  if (!(await count(db, KNOWN))) return null
  return start(env, db, 'invite', 'known', { subject: newsletterInvite(brand(site(env)), '').subject, body: '' }, now)
}

/** A sample sent only to the admin: nothing is saved and nobody else gets it. */
export async function sendTestLetter(env: LettersEnv, to: string, base: string, audience: Audience, letter: Letter) {
  const mail = founderLetter(brand(base), letter, audience === 'beta' ? { audience } : { audience, unsubscribe: unsubscribeLink(base, 'test-only') })
  await send(env, [{ to, mail: test(mail) }])
}

export async function sendTestInvite(env: LettersEnv, to: string, base: string) {
  await send(env, [{ to, mail: test(newsletterInvite(brand(base), `${base}/api/newsletter/confirm?t=test-only`)) }])
}

const test = (m: Mail): Mail => ({ ...m, subject: `[Test] ${m.subject}` })

const count = async (db: D1Database, sql: string, ...args: unknown[]) => (await db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).bind(...args).first<{ n: number }>())?.n ?? 0

/** For the admin page: who could be invited, how the invitation went, the audiences and recent letters. */
export async function lettersOverview(db: D1Database, now = Date.now()) {
  const groups = {
    beta: await count(db, `SELECT DISTINCT email FROM (${GROUPS.beta}) WHERE ${NOT_ASKED}`),
    requests: await count(db, `SELECT DISTINCT email FROM (${GROUPS.requests}) WHERE ${NOT_ASKED}`),
    accounts: await count(db, `SELECT DISTINCT email FROM (${GROUPS.accounts}) WHERE ${NOT_ASKED}`),
    launch: await count(db, `SELECT DISTINCT email FROM (${GROUPS.launch}) WHERE ${NOT_ASKED}`),
  }
  const letters = (
    await db
      .prepare('SELECT id, kind, audience, subject, status, sent, created_at, finished_at FROM newsletter_letters ORDER BY id DESC LIMIT 10')
      .all<{ id: number; kind: Kind; audience: string; subject: string; status: 'sending' | 'sent'; sent: number; created_at: number; finished_at: number | null }>()
  ).results
  return {
    invite: {
      toAsk: await count(db, KNOWN),
      groups,
      invited: await count(db, "SELECT 1 FROM newsletter_subscribers WHERE source = 'invite'"),
      joined: await count(db, "SELECT 1 FROM newsletter_subscribers WHERE source = 'invite' AND status = 'active'"),
      sending: letters.some((l) => l.kind === 'invite' && l.status === 'sending'),
    },
    audiences: {
      subscribers: await count(db, "SELECT 1 FROM newsletter_subscribers WHERE status = 'active'"),
      beta: await count(db, BETA, today(now)),
    },
    letters,
  }
}
