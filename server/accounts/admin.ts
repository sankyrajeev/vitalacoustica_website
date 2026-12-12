// The owner's admin page (/account/admin): beta keys, testers and their feedback. Only signed-in,
// verified accounts whose email is in ADMIN_EMAILS can use these routes; everyone else gets 404.
//
//   GET  /api/admin/beta              testers: keys, devices, terms, last seen, version, sessions
//   GET  /api/admin/feedback          reports, newest first (?crash=1 for crashes only), without logs
//   GET  /api/admin/feedback/item     one report with its logs (?id=)
//   POST /api/admin/beta/issue        { email, name?, expires, note?, send? } → a beta key (and the invitation)
//   POST /api/admin/beta/revoke       { key }
//   GET  /api/admin/beta/requests     people who asked to join the beta (?status=pending|approved|declined)
//   POST /api/admin/beta/approve      { id, expires } → a beta key and the invitation, to the person who asked
//   POST /api/admin/beta/decline      { id }
//   GET  /api/admin/launch            how many wait for each product ("Tell me when it's out")
//   POST /api/admin/launch/send       { product }: email them all that it's out
//   GET  /api/admin/help              the help form's requests (?status=open|done)
//   POST /api/admin/help/mark         { id, done }
//   GET  /api/admin/beta/extensions   testers whose beta ended and who'd like to keep testing
//   POST /api/admin/beta/extend       { id, expires, message? } → their key's new end date, and an email
//   POST /api/admin/beta/extend/decline   { id }
//   GET  /api/admin/newsletter        subscribers, editions, the invitation and the founder's letters
//   POST /api/admin/newsletter/invite        invites everyone who knows us to The Acoustica Edit
//   POST /api/admin/newsletter/letter        { audience, subject, body, buttonLabel?, buttonUrl? }
//   POST /api/admin/newsletter/{invite,letter}/test   the same, sent only to the signed-in admin
//   GET  /api/admin/keys              Pixel Forge keys given from here (not bought, not beta)
//   POST /api/admin/keys/issue        { email, name?, expires?, note?, send?, message? } → a Pixel Forge key (and its email)
//   POST /api/admin/keys/resend       { key, message? }: its email again

import { accountReset, accountVerify, betaEnded, betaExtended, betaInvite, betaRequestReceived, launchAlertOut, launchAlertSaved, leaseReminder, licenceDelivery, licenceGiven, licenceRevoked, type Mail } from '../emails.ts'
import type { User } from './auth.ts'
import { chatOverview, dismiss, forget, teach } from '../assistant/chat.ts'
import { newsletterOverview, sendTestEdition } from '../newsletter.ts'
import { lettersOverview, readLetter, sendTestInvite, sendTestLetter, startInvite, startLetter } from '../letters.ts'
import { json, now, readJson, siteUrl, type AccountsEnv, type D1Database } from './db.ts'
import { newLicenceKey, normaliseKey } from './licence.ts'
import { brand, sendMail } from './mail.ts'
import { launchAlertCounts, sendLaunch } from './launch.ts'
import { PRODUCTS } from './products.ts'
import { setupStatus } from './status.ts'
import { approveExtension, declineExtension, extensionRequests, helpRequests, markHelp } from './support.ts'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

export const isAdmin = (env: AccountsEnv, user: User | null) =>
  !!user?.email_verified &&
  (env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(user.email)

async function testers(db: D1Database) {
  const keys = (
    await db
      .prepare(
        `SELECT l.key, l.product, l.email, l.note, l.expires, l.revoked, l.created_at,
                COUNT(a.machine) AS devices, MAX(a.terms_accepted) AS terms_accepted, MAX(a.terms_version) AS terms_version
         FROM licences l LEFT JOIN activations a ON a.key = l.key
         WHERE l.edition = 'Beta' GROUP BY l.key ORDER BY l.created_at DESC`,
      )
      .all<{ key: string; product: string; email: string; note: string | null; expires: string | null; revoked: number; created_at: number; devices: number; terms_accepted: string | null; terms_version: string | null }>()
  ).results
  const seen = (
    await db
      .prepare(
        `SELECT p.key, MAX(p.last_seen) AS last_seen, SUM(p.sessions) AS sessions,
                (SELECT version FROM pings q WHERE q.key = p.key ORDER BY q.last_seen DESC LIMIT 1) AS version
         FROM pings p GROUP BY p.key`,
      )
      .all<{ key: string; last_seen: number; sessions: number; version: string | null }>()
  ).results
  const reports = (await db.prepare('SELECT key, COUNT(*) AS n, SUM(crash) AS crashes FROM feedback GROUP BY key').all<{ key: string | null; n: number; crashes: number }>()).results
  return keys.map((k) => {
    const s = seen.find((x) => x.key === k.key)
    const f = reports.find((x) => x.key === k.key)
    return {
      key: k.key,
      product: k.product,
      email: k.email,
      note: k.note,
      expires: k.expires,
      revoked: !!k.revoked,
      created: k.created_at,
      devices: k.devices,
      termsAccepted: k.terms_accepted,
      termsVersion: k.terms_version,
      lastSeen: s?.last_seen ?? null,
      version: s?.version ?? null,
      sessions: s?.sessions ?? 0,
      feedback: f?.n ?? 0,
      crashes: f?.crashes ?? 0,
    }
  })
}

/** Makes a beta key for a tester and, if asked, emails them the invitation. */
export async function issueBetaKey(
  env: AccountsEnv,
  db: D1Database,
  site: string,
  t: { email: string; name: string; expires: string; note: string; send: boolean; message?: Note },
) {
  const product = PRODUCTS.vanta
  const key = newLicenceKey(product.keyPrefix)
  const note = [t.name, t.note].filter(Boolean).join(' · ').slice(0, 300) || null
  // if the tester already has a verified account, the key goes straight into it; otherwise it joins
  // the account they make with this email
  const user = await db.prepare('SELECT id FROM users WHERE email = ? AND email_verified = 1').bind(t.email).first<{ id: string }>()
  await db
    .prepare('INSERT INTO licences (key, product, user_id, email, edition, max_devices, expires, note, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)')
    .bind(key, product.id, user?.id ?? null, t.email, 'Beta', t.expires, note, now())
    .run()
  const sent = t.send ? await sendBetaInvite(env, site, { email: t.email, name: t.name, key, expires: t.expires, message: t.message }) : false
  return { key, sent }
}

type Note = { text: string; from: string }

/**
 * The personal note typed on the admin page, if any, signed with the admin's name (their
 * account's first name, or the team's if their account has none).
 */
const noteFrom = (text: unknown, user: User): Note | undefined => {
  const t = typeof text === 'string' ? text.trim().slice(0, 1200) : ''
  return t ? { text: t, from: user.name?.trim().split(/\s+/)[0] || 'the Vital Acoustica team' } : undefined
}

/** Emails a tester their beta invitation: the key, its end date, the download link, and any personal note. */
async function sendBetaInvite(env: AccountsEnv, site: string, t: { email: string; name: string; key: string; expires: string | null; message?: Note }) {
  const until = t.expires
    ? new Date(`${t.expires}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    : 'the end of the beta'
  try {
    await sendMail(
      env,
      t.email,
      betaInvite(brand(site), {
        product: PRODUCTS.vanta.name,
        name: t.name,
        key: t.key,
        expires: until,
        // the account page welcomes them, with this address filled in
        download: `${site}/account?from=beta-invite&email=${encodeURIComponent(t.email)}`,
        guide: env.BETA_GUIDE_URL || undefined,
        note: t.message,
      }),
      env.BETA_REPLY_TO || 'beta@vitalacoustica.com',
    )
    return true
  } catch (e) {
    console.error('beta invite', e)
    return false
  }
}

/** POST /api/admin/beta/resend {key, message?}: the same invitation again, with the current download link. */
async function resendInvite(request: Request, env: AccountsEnv, db: D1Database, user: User) {
  const body = await readJson<{ key?: string; message?: string }>(request)
  const key = normaliseKey(String(body?.key ?? ''))
  const l = await db
    .prepare("SELECT l.key, l.email, l.expires, l.revoked, u.name AS account_name, r.name AS request_name FROM licences l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN beta_requests r ON r.licence_key = l.key WHERE l.key = ? AND l.edition = 'Beta'")
    .bind(key)
    .first<{ key: string; email: string; expires: string | null; revoked: number; account_name: string | null; request_name: string | null }>()
  if (!l) return json({ error: 'not_found' }, 404)
  if (l.revoked) return json({ error: 'revoked' }, 409)
  const sent = await sendBetaInvite(env, siteUrl(env, request), {
    email: l.email,
    name: l.account_name || l.request_name || '',
    key: l.key,
    expires: l.expires,
    message: noteFrom(body?.message, user),
  })
  return sent ? json({ sent: l.email }) : json({ error: 'unavailable' }, 503)
}

// ---- Licence keys given from the admin page (Pixel Forge) ----

/** Pixel Forge keys given from here: not bought (no order) and not beta keys. */
async function givenKeys(db: D1Database) {
  const rows = (
    await db
      .prepare(
        `SELECT l.key, l.email, l.note, l.expires, l.revoked, l.created_at, COUNT(a.machine) AS devices,
                (SELECT MAX(p.last_seen) FROM pings p WHERE p.key = l.key) AS last_seen
         FROM licences l LEFT JOIN activations a ON a.key = l.key
         WHERE l.product = 'pixel-forge' AND l.order_id IS NULL AND l.edition <> 'Beta'
         GROUP BY l.key ORDER BY l.created_at DESC`,
      )
      .all<{ key: string; email: string; note: string | null; expires: string | null; revoked: number; created_at: number; devices: number; last_seen: number | null }>()
  ).results
  return rows.map((r) => ({
    key: r.key,
    email: r.email,
    note: r.note,
    expires: r.expires,
    revoked: !!r.revoked,
    created: r.created_at,
    devices: r.devices,
    lastSeen: r.last_seen,
  }))
}

const longDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/** Emails someone the Pixel Forge key given to them. */
async function sendGivenKey(env: AccountsEnv, site: string, k: { email: string; name: string; key: string; expires: string | null; message?: Note }) {
  try {
    await sendMail(
      env,
      k.email,
      licenceGiven(brand(site), {
        product: PRODUCTS['pixel-forge'].name,
        name: k.name,
        key: k.key,
        until: k.expires ? longDate(k.expires) : undefined,
        download: `${site}/account`,
        note: k.message,
      }),
      'support@vitalacoustica.com',
    )
    return true
  } catch (e) {
    console.error('licence email', e)
    return false
  }
}

/** POST /api/admin/keys/issue: a full Pixel Forge licence, or one that ends on a date. */
async function giveKey(request: Request, env: AccountsEnv, db: D1Database, user: User) {
  const body = await readJson<{ email?: string; name?: string; expires?: string; note?: string; send?: boolean; message?: string }>(request)
  const email = (body?.email || '').trim().toLowerCase()
  const expires = (body?.expires || '').trim() || null
  if (!EMAIL.test(email)) return json({ error: 'invalid_email' }, 400)
  if (expires && !validExpiry(expires)) return json({ error: 'invalid_expiry' }, 400)
  const name = (body?.name || '').trim().slice(0, 80)
  const product = PRODUCTS['pixel-forge']
  const key = newLicenceKey(product.keyPrefix)
  const note = [name, (body?.note || '').trim()].filter(Boolean).join(' · ').slice(0, 300) || null
  // straight into their account if they have one; otherwise it joins the account they make with this email
  const owner = await db.prepare('SELECT id FROM users WHERE email = ? AND email_verified = 1').bind(email).first<{ id: string }>()
  await db
    .prepare('INSERT INTO licences (key, product, user_id, email, edition, max_devices, expires, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(key, product.id, owner?.id ?? null, email, 'Full', product.maxDevices, expires, note, now())
    .run()
  const sent = body?.send ? await sendGivenKey(env, siteUrl(env, request), { email, name, key, expires, message: noteFrom(body?.message, user) }) : false
  return json({ key, sent })
}

/** POST /api/admin/keys/resend { key, message? }: the key's email again. */
async function resendGivenKey(request: Request, env: AccountsEnv, db: D1Database, user: User) {
  const body = await readJson<{ key?: string; message?: string }>(request)
  const l = await db
    .prepare("SELECT l.key, l.email, l.expires, l.revoked, u.name FROM licences l LEFT JOIN users u ON u.id = l.user_id WHERE l.key = ? AND l.product = 'pixel-forge'")
    .bind(normaliseKey(String(body?.key ?? '')))
    .first<{ key: string; email: string; expires: string | null; revoked: number; name: string | null }>()
  if (!l) return json({ error: 'not_found' }, 404)
  if (l.revoked) return json({ error: 'revoked' }, 409)
  const sent = await sendGivenKey(env, siteUrl(env, request), { email: l.email, name: l.name ?? '', key: l.key, expires: l.expires, message: noteFrom(body?.message, user) })
  return sent ? json({ sent: l.email }) : json({ error: 'unavailable' }, 503)
}

const validExpiry = (d: string) => DATE.test(d) && d > new Date().toISOString().slice(0, 10)

async function issue(request: Request, env: AccountsEnv, db: D1Database, user: User) {
  const body = await readJson<{ email?: string; name?: string; expires?: string; note?: string; send?: boolean; message?: string }>(request)
  const email = (body?.email || '').trim().toLowerCase()
  const expires = (body?.expires || '').trim()
  if (!EMAIL.test(email)) return json({ error: 'invalid_email' }, 400)
  if (!validExpiry(expires)) return json({ error: 'invalid_expiry' }, 400)
  const t = { email, name: (body?.name || '').trim().slice(0, 80), expires, note: (body?.note || '').trim(), send: !!body?.send, message: noteFrom(body?.message, user) }
  return json(await issueBetaKey(env, db, siteUrl(env, request), t))
}

type BetaRequest = { id: number; product: string; email: string; name: string | null; about: string | null; system: string | null; daw: string | null; status: string; licence_key: string | null; created_at: number; decided_at: number | null }

async function approve(request: Request, env: AccountsEnv, db: D1Database, user: User) {
  const body = await readJson<{ id?: number; expires?: string; message?: string }>(request)
  const expires = (body?.expires || '').trim()
  if (!validExpiry(expires)) return json({ error: 'invalid_expiry' }, 400)
  const r = await db.prepare("SELECT * FROM beta_requests WHERE id = ? AND status = 'pending'").bind(Number(body?.id)).first<BetaRequest>()
  if (!r) return json({ error: 'not_found' }, 404)
  const result = await issueBetaKey(env, db, siteUrl(env, request), {
    email: r.email,
    name: r.name || '',
    expires,
    note: [r.system, r.daw].filter(Boolean).join(', '),
    send: true,
    message: noteFrom(body?.message, user),
  })
  await db.prepare("UPDATE beta_requests SET status = 'approved', licence_key = ?, decided_at = ? WHERE id = ?").bind(result.key, now(), r.id).run()
  return json(result)
}

async function decline(request: Request, db: D1Database) {
  const id = Number((await readJson<{ id?: number }>(request))?.id)
  const res = await db.prepare("UPDATE beta_requests SET status = 'declined', decided_at = ? WHERE id = ? AND status = 'pending'").bind(now(), id).run()
  return res.meta.changes ? json({ status: 'declined' }) : json({ error: 'not_found' }, 404)
}

/** Sample versions of the customer emails, sent only to the signed-in admin: no keys, accounts or lists change. */
const SAMPLES: Record<string, (site: string) => Mail> = {
  'beta-invite': (site) =>
    betaInvite(brand(site), {
      product: 'VANTA',
      name: 'Sample Tester',
      key: 'VNTA-SAMPL-EKEY2-NOTRE-AL234',
      expires: '31 January 2027',
      download: `${site}/account?from=beta-invite&email=sample%40example.com`,
      note: { text: 'Loved the tracks you sent over. I think the Sample Lab will be right up your street: try it on your own vocal chops first.\n\nCan’t wait to hear what you make with it.', from: 'Sankarsh' },
    }),
  'beta-request-received': (site) => betaRequestReceived(brand(site), { product: 'VANTA', name: 'Sample Tester' }),
  'licence-keys': (site) => licenceDelivery(brand(site), [{ product: 'VANTA', key: 'VNTA-SAMPL-EKEY2-NOTRE-AL234', devices: 2 }], `${site}/account`),
  'confirm-email': (site) => accountVerify(brand(site), `${site}/account`, 'Sample Tester'),
  'reset-password': (site) => accountReset(brand(site), `${site}/account`),
  'launch-signup': (site) => launchAlertSaved(brand(site), { product: 'ORBIT', detail: '', link: `${site}/software/orbit` }),
  'launch-out': (site) => launchAlertOut(brand(site), { product: 'ORBIT', detail: '', link: `${site}/software/orbit` }),
  'key-revoked': (site) => licenceRevoked(brand(site), { product: 'VANTA', name: 'Sample Tester', key: 'VNTA-SAMPL-EKEY2-NOTRE-AL234', beta: true }),
  'beta-ended': (site) => betaEnded(brand(site), { product: 'VANTA', name: 'Sample Tester', ended: '31 January 2027', continueUrl: `${site}/beta/continue?key=VNTA-SAMPL-EKEY2-NOTRE-AL234` }),
  'beta-extended': (site) =>
    betaExtended(brand(site), { product: 'VANTA', name: 'Sample Tester', until: '31 March 2027', download: `${site}/account`, note: { text: 'Glad you want to keep going. The new Evolve button is worth a try.', from: 'Sankarsh' } }),
  'licence-given': (site) =>
    licenceGiven(brand(site), {
      product: 'Pixel Forge',
      name: 'Sample Person',
      key: 'PXFG-SAMPL-EKEY2-NOTRE-AL234',
      until: '31 March 2027',
      download: `${site}/account`,
      note: { text: 'Thanks for lighting the show on Saturday. Here’s Pixel Forge for your own rig.', from: 'Sankarsh' },
    }),
  'offline-reminder': (site) => leaseReminder(brand(site), { product: 'Pixel Forge', computer: 'Studio Mac', until: '26 November 2026', daysLeft: 14 }, `${site}/account`),
}

async function testEmail(request: Request, env: AccountsEnv, user: User) {
  const which = String((await readJson<{ which?: string }>(request))?.which || '')
  const make = SAMPLES[which]
  if (!make) return json({ error: 'not_found' }, 404)
  const mail = make(siteUrl(env, request))
  try {
    await sendMail(env, user.email, { ...mail, subject: `[Test] ${mail.subject}` })
  } catch (e) {
    console.error('test email', e)
    return json({ error: 'unavailable' }, 503)
  }
  return json({ sent: user.email })
}

/** This week's newsletter as subscribers will get it, sent only to the signed-in admin. */
async function testEdition(request: Request, env: AccountsEnv, user: User) {
  try {
    const posts = await sendTestEdition(env, user.email, siteUrl(env, request))
    return json({ sent: user.email, posts })
  } catch (e) {
    console.error('test edition', e)
    return json({ error: 'unavailable' }, 503)
  }
}

/** The founder's letters and the invitation: a test to the admin, or the real thing. */
async function letters(request: Request, env: AccountsEnv, db: D1Database, user: User, pathname: string) {
  const site = siteUrl(env, request)
  try {
    if (pathname === '/api/admin/newsletter/invite/test') {
      await sendTestInvite(env, user.email, site)
      return json({ sent: user.email })
    }
    if (pathname === '/api/admin/newsletter/invite') {
      const r = await startInvite(env, db)
      return r ? json(r) : json({ error: 'nobody' }, 409)
    }
    const input = readLetter(await readJson(request))
    if ('error' in input) return json(input, 400)
    if (pathname === '/api/admin/newsletter/letter/test') {
      await sendTestLetter(env, user.email, site, input.audience, input.letter)
      return json({ sent: user.email })
    }
    return json(await startLetter(env, db, input.audience, input.letter))
  } catch (e) {
    console.error('letters', e)
    return json({ error: 'unavailable' }, 503)
  }
}

/** Turns a key off, and tells its owner by email (replies go to the beta address). */
async function revoke(request: Request, env: AccountsEnv, db: D1Database) {
  const key = normaliseKey(String((await readJson<{ key?: string }>(request))?.key ?? ''))
  const l = await db
    .prepare('SELECT l.product, l.email, l.edition, l.revoked, u.name FROM licences l LEFT JOIN users u ON u.id = l.user_id WHERE l.key = ?')
    .bind(key)
    .first<{ product: string; email: string; edition: string | null; revoked: number; name: string | null }>()
  if (!l) return json({ error: 'not_found' }, 404)
  await db.prepare('UPDATE licences SET revoked = 1 WHERE key = ?').bind(key).run()
  await db.prepare('DELETE FROM activations WHERE key = ?').bind(key).run()
  let emailed = false
  if (!l.revoked) {
    const product = PRODUCTS[l.product as keyof typeof PRODUCTS]?.name ?? l.product
    try {
      await sendMail(env, l.email, licenceRevoked(brand(siteUrl(env, request)), { product, name: l.name ?? '', key, beta: l.edition === 'Beta' }), l.edition === 'Beta' ? env.BETA_REPLY_TO || 'beta@vitalacoustica.com' : 'support@vitalacoustica.com')
      emailed = true
    } catch (e) {
      console.error('revoke email', e)
    }
  }
  return json({ status: 'revoked', emailed })
}

export async function handleAdmin(request: Request, env: AccountsEnv, db: D1Database, user: User | null, pathname: string) {
  if (!isAdmin(env, user)) return json({ error: 'not_found' }, 404)
  const url = new URL(request.url)
  if (request.method === 'GET') {
    if (pathname === '/api/admin/beta') return json({ testers: await testers(db) })
    if (pathname === '/api/admin/launch') return json({ alerts: await launchAlertCounts(db) })
    if (pathname === '/api/admin/status') return json(setupStatus(env))
    if (pathname === '/api/admin/newsletter') return json({ ...(await newsletterOverview(env, db)), ...(await lettersOverview(db)) })
    if (pathname === '/api/admin/chat') return json(await chatOverview(db))
    if (pathname === '/api/admin/help') return json({ requests: await helpRequests(db, url.searchParams.get('status') === 'done' ? 'done' : 'open') })
    if (pathname === '/api/admin/beta/extensions') return json({ extensions: await extensionRequests(db) })
    if (pathname === '/api/admin/keys') return json({ keys: await givenKeys(db) })
    if (pathname === '/api/admin/beta/requests') {
      const status = ['pending', 'approved', 'declined'].includes(url.searchParams.get('status') || '') ? url.searchParams.get('status') : 'pending'
      const rows = (await db.prepare('SELECT * FROM beta_requests WHERE status = ? ORDER BY created_at DESC LIMIT 300').bind(status).all<BetaRequest>()).results
      return json({ requests: rows })
    }
    if (pathname === '/api/admin/feedback') {
      const crash = url.searchParams.get('crash') === '1'
      const rows = (
        await db
          .prepare(
            `SELECT id, received_at, product, key, machine, type, email, crash, message, system, LENGTH(logs) AS log_size FROM feedback
             ${crash ? 'WHERE crash = 1' : ''} ORDER BY received_at DESC LIMIT 300`,
          )
          .all()
      ).results
      return json({ feedback: rows })
    }
    if (pathname === '/api/admin/feedback/item') {
      const row = await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(Number(url.searchParams.get('id'))).first()
      return row ? json({ item: row }) : json({ error: 'not_found' }, 404)
    }
  }
  if (request.method === 'POST') {
    if (pathname === '/api/admin/beta/issue') return issue(request, env, db, user!)
    if (pathname === '/api/admin/keys/issue') return giveKey(request, env, db, user!)
    if (pathname === '/api/admin/keys/resend') return resendGivenKey(request, env, db, user!)
    if (pathname === '/api/admin/beta/revoke') return revoke(request, env, db)
    if (pathname === '/api/admin/beta/resend') return resendInvite(request, env, db, user!)
    if (pathname === '/api/admin/beta/approve') return approve(request, env, db, user!)
    if (pathname === '/api/admin/beta/decline') return decline(request, db)
    if (pathname === '/api/admin/help/mark') {
      const b = await readJson<{ id?: number; done?: boolean }>(request)
      return markHelp(db, Number(b?.id), b?.done !== false)
    }
    if (pathname === '/api/admin/beta/extend') {
      const b = await readJson<{ id?: number; expires?: string; message?: string }>(request)
      const expires = (b?.expires || '').trim()
      if (!validExpiry(expires)) return json({ error: 'invalid_expiry' }, 400)
      return approveExtension(env, db, siteUrl(env, request), Number(b?.id), expires, noteFrom(b?.message, user!))
    }
    if (pathname === '/api/admin/beta/extend/decline') return declineExtension(db, Number((await readJson<{ id?: number }>(request))?.id))
    if (pathname === '/api/admin/launch/send') return sendLaunch(request, env, db)
    if (pathname === '/api/admin/test-email') return testEmail(request, env, user!)
    if (pathname === '/api/admin/newsletter/test') return testEdition(request, env, user!)
    if (/^\/api\/admin\/newsletter\/(invite|letter)(\/test)?$/.test(pathname)) return letters(request, env, db, user!, pathname)
    if (pathname === '/api/admin/chat/teach') return teach(db, await readJson(request))
    if (pathname === '/api/admin/chat/forget') return forget(db, await readJson(request))
    if (pathname === '/api/admin/chat/dismiss') return dismiss(db, await readJson(request))
  }
  return json({ error: 'not_found' }, 404)
}
