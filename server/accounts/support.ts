// Help for customers and testers.
//
//   POST /api/help                    the help form (/help, and the account page): a problem or a
//                                     question, saved for the admin page and emailed to the team
//                                     (reply-to: the person). Works before the database too, by email.
//   GET  /api/beta/continue?key=      what the "keep testing?" page needs to know about a beta key
//   POST /api/beta/continue           { key, note? }: a tester whose beta ended (or is about to) asks
//                                     to keep testing; the owner approves it on the admin page
//
// The daily cron runs sendBetaEndedNotices: the day after a beta key ends, its tester gets one email
// asking whether they'd like to continue. The licence API (licences.ts) also hands the plugin the
// same "continue" link when it finds the key has ended.

import { betaEnded, betaExtended, betaExtensionAdmin, helpForTeam, type HelpRequest } from '../emails.ts'
import { teamInbox } from '../enquiry.ts'
import type { User } from './auth.ts'
import { clientIp, json, limited, now, readJson, siteUrl, type AccountsEnv, type D1Database } from './db.ts'
import { normaliseKey } from './licence.ts'
import { brand, sendMail } from './mail.ts'
import { PRODUCTS } from './products.ts'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const field = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
export const TOPICS = ['A problem', 'A question', 'Something else'] as const
const DAY = 86400

const today = (t = Date.now()) => new Date(t).toISOString().slice(0, 10)
const longDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
const productName = (id: string) => PRODUCTS[id as keyof typeof PRODUCTS]?.name ?? id
const team = (env: AccountsEnv) => {
  const admins = (env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)
  return admins.length ? admins : teamInbox(env)
}
/** A tester's name: their account's, or the one on their beta request (a key's note stays private). */
const NAME = 'COALESCE(u.name, (SELECT r.name FROM beta_requests r WHERE r.licence_key = l.key))'
const betaReply = (env: AccountsEnv) => env.BETA_REPLY_TO || 'beta@vitalacoustica.com'

/** Where a tester says they'd like to keep testing: from the email, the account page or the plugin. */
export const continueLink = (site: string, key: string) => `${site}/beta/continue?key=${encodeURIComponent(key)}`

/* ─────────────── The help form ─────────────── */

/** POST /api/help */
export async function help(request: Request, env: AccountsEnv, db: D1Database | undefined, user: User | null) {
  const body = await readJson<Record<string, unknown>>(request)
  if (!body) return json({ error: 'invalid' }, 400)
  if (field(body._gotcha, 100)) return json({ status: 'received' }) // a bot filled the hidden field
  const email = user?.email ?? field(body.email, 254).toLowerCase()
  const topic = TOPICS.find((t) => t === body.topic) ?? 'Something else'
  const r: HelpRequest = {
    name: field(body.name, 80) || user?.name || '',
    email,
    topic,
    product: field(body.product, 60),
    message: typeof body.message === 'string' ? body.message.replace(/\r\n/g, '\n').trim().slice(0, 5000) : '',
    page: field(body.page, 200),
    account: !!user,
  }
  if (!EMAIL.test(email)) return json({ error: 'invalid_email' }, 400)
  if (r.message.length < 5) return json({ error: 'missing_text' }, 400)
  const site = siteUrl(env, request)

  if (db) {
    if ((await limited(db, `help-ip:${clientIp(request)}`, 6, 3600)) || (await limited(db, `help:${email}`, 10, DAY)))
      return json({ error: 'rate_limited' }, 429)
    await db
      .prepare('INSERT INTO help_requests (created_at, email, name, user_id, topic, product, message, page) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(now(), email, r.name || null, user?.id ?? null, topic, r.product || null, r.message, r.page || null)
      .run()
  }
  try {
    await Promise.all(team(env).map((to) => sendMail(env, to, helpForTeam(brand(site), r, `${site}/account/admin#help`), email)))
  } catch (e) {
    console.error('help email', e)
    // saved on the admin page all the same; without a database, it would be lost
    if (!db) return json({ error: 'unavailable' }, 503)
  }
  return json({ status: 'received' })
}

/* ─────────────── When a beta ends ─────────────── */

type Ended = {
  key: string
  product: string
  email: string
  expires: string
  name: string | null
}

/**
 * Run daily by the cron: emails each tester whose beta key ended (in the last 30 days, so testers
 * whose beta ended long before this existed aren't written to out of the blue), once.
 */
export async function sendBetaEndedNotices(env: AccountsEnv, db: D1Database, site: string, t = Date.now()) {
  const rows = (
    await db
      .prepare(
        `SELECT l.key, l.product, l.email, l.expires, ${NAME} AS name
         FROM licences l LEFT JOIN users u ON u.id = l.user_id
         WHERE l.edition = 'Beta' AND l.revoked = 0 AND l.ended_notice_at IS NULL AND l.expires < ? AND l.expires >= ?
           AND NOT EXISTS (SELECT 1 FROM beta_extensions x WHERE x.key = l.key AND x.status = 'pending')
         LIMIT 50`,
      )
      .bind(today(t), today(t - 30 * DAY * 1000))
      .all<Ended>()
  ).results
  let sent = 0
  for (const l of rows) {
    try {
      await sendMail(
        env,
        l.email,
        betaEnded(brand(site), {
          product: productName(l.product),
          name: l.name ?? '',
          ended: longDate(l.expires),
          continueUrl: continueLink(site, l.key),
        }),
        betaReply(env),
      )
      await db
        .prepare('UPDATE licences SET ended_notice_at = ? WHERE key = ?')
        .bind(Math.floor(t / 1000), l.key)
        .run()
      sent++
    } catch (e) {
      console.error('beta ended email', l.key, e)
    }
  }
  return sent
}

type BetaKey = {
  key: string
  product: string
  email: string
  expires: string | null
  revoked: number
  name: string | null
}

const betaKey = (db: D1Database, key: string) =>
  db
    .prepare(
      `SELECT l.key, l.product, l.email, l.expires, l.revoked, ${NAME} AS name
       FROM licences l LEFT JOIN users u ON u.id = l.user_id WHERE l.key = ? AND l.edition = 'Beta'`,
    )
    .bind(key)
    .first<BetaKey>()

/** Where a key stands, for the "keep testing?" page: ended, ending (within a week), active, asked, revoked. */
async function standing(db: D1Database, k: BetaKey) {
  if (k.revoked) return 'revoked'
  if (await db.prepare("SELECT 1 FROM beta_extensions WHERE key = ? AND status = 'pending'").bind(k.key).first()) return 'asked'
  if (!k.expires) return 'active'
  if (k.expires < today()) return 'ended'
  return k.expires <= today(Date.now() + 7 * DAY * 1000) ? 'ending' : 'active'
}

/** GET /api/beta/continue?key= */
export async function continueInfo(request: Request, db: D1Database) {
  const key = normaliseKey(new URL(request.url).searchParams.get('key') ?? '')
  if (await limited(db, `continue-ip:${clientIp(request)}`, 60, 3600)) return json({ error: 'rate_limited' }, 429)
  const k = key ? await betaKey(db, key) : null
  if (!k) return json({ error: 'not_found' }, 404)
  return json({
    product: productName(k.product),
    expires: k.expires,
    status: await standing(db, k),
  })
}

/** POST /api/beta/continue {key, note?} */
export async function askToContinue(request: Request, env: AccountsEnv, db: D1Database) {
  const body = await readJson<{ key?: string; note?: string }>(request)
  const key = normaliseKey(String(body?.key ?? ''))
  if (await limited(db, `continue-ip:${clientIp(request)}`, 20, 3600)) return json({ error: 'rate_limited' }, 429)
  const k = key ? await betaKey(db, key) : null
  if (!k) return json({ error: 'not_found' }, 404)
  const status = await standing(db, k)
  if (status === 'revoked') return json({ error: 'revoked' }, 409)
  if (status === 'asked') return json({ status: 'asked' })
  if (status === 'active') return json({ error: 'still_active' }, 409)
  const note = field(body?.note, 1000)
  await db
    .prepare('INSERT INTO beta_extensions (key, email, note, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(k.key, k.email, note || null, now())
    .run()
  const site = siteUrl(env, request)
  const r = {
    product: productName(k.product),
    email: k.email,
    name: k.name ?? '',
    ended: k.expires ? longDate(k.expires) : '',
    note,
  }
  await Promise.all(
    team(env).map((to) =>
      sendMail(env, to, betaExtensionAdmin(brand(site), r, `${site}/account/admin`), k.email).catch((e) => console.error('extension admin email', e)),
    ),
  )
  return json({ status: 'asked' })
}

/* ─────────────── For the admin page ─────────────── */

export async function helpRequests(db: D1Database, status: 'open' | 'done') {
  return (
    await db
      .prepare(
        `SELECT id, created_at, email, name, user_id IS NOT NULL AS account, topic, product, message, page, status, done_at FROM help_requests WHERE status = ? ORDER BY created_at ${status === 'open' ? 'ASC' : 'DESC'} LIMIT 200`,
      )
      .bind(status)
      .all()
  ).results
}

export async function markHelp(db: D1Database, id: number, done: boolean) {
  const res = await db
    .prepare('UPDATE help_requests SET status = ?, done_at = ? WHERE id = ?')
    .bind(done ? 'done' : 'open', done ? now() : null, id)
    .run()
  return res.meta.changes ? json({ status: done ? 'done' : 'open' }) : json({ error: 'not_found' }, 404)
}

export async function extensionRequests(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT x.id, x.key, x.email, x.note, x.created_at, l.product, l.expires,
                ${NAME} AS name
         FROM beta_extensions x JOIN licences l ON l.key = x.key LEFT JOIN users u ON u.id = l.user_id
         WHERE x.status = 'pending' ORDER BY x.created_at`,
      )
      .all<{
        id: number
        key: string
        email: string
        note: string | null
        created_at: number
        product: string
        expires: string | null
        name: string | null
      }>()
  ).results.map((x) => ({ ...x, product: productName(x.product) }))
}

/** Approves a request to keep testing: the key's new end date, and an email saying so. */
export async function approveExtension(env: AccountsEnv, db: D1Database, site: string, id: number, expires: string, note?: { text: string; from: string }) {
  const x = await db.prepare("SELECT key FROM beta_extensions WHERE id = ? AND status = 'pending'").bind(id).first<{ key: string }>()
  const k = x ? await betaKey(db, x.key) : null
  if (!k) return json({ error: 'not_found' }, 404)
  await db.batch([
    db.prepare('UPDATE licences SET expires = ?, ended_notice_at = NULL WHERE key = ?').bind(expires, k.key),
    db.prepare("UPDATE beta_extensions SET status = 'approved', decided_at = ?, new_expires = ? WHERE id = ?").bind(now(), expires, id),
  ])
  let sent = true
  try {
    await sendMail(
      env,
      k.email,
      betaExtended(brand(site), {
        product: productName(k.product),
        name: k.name ?? '',
        until: longDate(expires),
        download: `${site}/account`,
        note,
      }),
      betaReply(env),
    )
  } catch (e) {
    console.error('beta extended email', e)
    sent = false
  }
  return json({ status: 'approved', sent })
}

export async function declineExtension(db: D1Database, id: number) {
  const res = await db.prepare("UPDATE beta_extensions SET status = 'declined', decided_at = ? WHERE id = ? AND status = 'pending'").bind(now(), id).run()
  return res.meta.changes ? json({ status: 'declined' }) : json({ error: 'not_found' }, 404)
}
