// Accounts, orders and licences, end to end: sign-up and email verification, sign-in, password
// reset, a Paddle purchase, activating and deactivating computers, a refund, Google sign-in.
// The database is an in-memory SQLite standing in for D1, with the real migrations; Paddle,
// Google and email are stubbed. A throwaway signing key is made for the run. Run with `npm test`.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, verify as edVerify } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { handleAccounts } from '../server/accounts/index.ts'
import type { AccountsEnv, D1Database, D1PreparedStatement } from '../server/accounts/db.ts'
import { hmacHex } from '../server/accounts/crypto.ts'
import { verifyPaddleSignature } from '../server/accounts/paddle.ts'
import { MIGRATIONS } from '../server/accounts/schema.ts'
import { sendLeaseReminders } from '../server/accounts/reminders.ts'
import { sendBetaEndedNotices } from '../server/accounts/support.ts'
import { products } from '../src/content/shop.ts'

/* ── a D1 stand-in ── */
function d1(): D1Database {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  // starts empty: the Worker creates its own tables on first use (server/accounts/migrate.ts)
  const statement = (sql: string, args: unknown[] = []): D1PreparedStatement => ({
    bind: (...values) => statement(sql, values),
    first: async <T,>() => (db.prepare(sql).get(...(args as never[])) as T) ?? null,
    all: async <T,>() => ({ results: db.prepare(sql).all(...(args as never[])) as T[] }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  })
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => {
      db.exec('BEGIN')
      try {
        const out = []
        for (const s of statements) out.push(await s.run())
        db.exec('COMMIT')
        return out
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
  }
}

/* ── stubs: email, Paddle, Google ── */
const SITE = 'https://vitalacoustica.com'
const mail: { to: string; subject: string; text: string; html: string; replyTo?: string }[] = []
const lastLink = (to: string, path: string) => {
  const m = [...mail].reverse().find((x) => x.to === to)
  const link = m?.text.match(new RegExp(`${SITE}${path}\\S+`))?.[0]
  assert.ok(link, `no ${path} link emailed to ${to}`)
  return link
}
let mailDown = false
let googleClaims: Record<string, unknown> = {}
let paddleEmail = 'Buyer@Example.com'
const realFetch = globalThis.fetch
let workDir = ''
let env: AccountsEnv & Record<string, string | undefined>
let publicKey: { e: bigint; n: bigint }
const pixelForge = generateKeyPairSync('ed25519')

before(() => {
  // a throwaway signing key, made and converted by the real script
  workDir = mkdtempSync(join(tmpdir(), 'va-licence-'))
  execFileSync('node', ['scripts/licence-key.mjs', 'new', join(workDir, 'k')])
  const signing = execFileSync('node', ['scripts/licence-key.mjs', 'convert', join(workDir, 'k', 'private_key.json')], { encoding: 'utf8' }).trim()
  const [e, n] = readFileSync(join(workDir, 'k', 'public_key.txt'), 'utf8').trim().split(',')
  publicKey = { e: BigInt(`0x${e}`), n: BigInt(`0x${n}`) }
  env = {
    DB: d1(),
    SITE_URL: SITE,
    RESEND_API_KEY: 'test',
    ENQUIRY_FROM: 'Test <test@example.com>',
    PADDLE_WEBHOOK_SECRET: 'pdl_ntfset_test',
    PADDLE_API_KEY: 'test',
    PADDLE_ENV: 'sandbox',
    PADDLE_PRODUCTS: JSON.stringify({ pro_vanta: 'vanta', pro_orbit: 'orbit', pro_pf: 'pixel-forge' }),
    GOOGLE_CLIENT_ID: 'gid.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test',
    LICENCE_KEY_VANTA: signing,
    ADMIN_EMAILS: 'Owner@Example.com, buyer@example.com',
    LICENCE_KEY_PIXELFORGE: pixelForge.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === 'https://api.resend.com/emails') {
      if (mailDown) return new Response('{"message":"down"}', { status: 500 })
      const b = JSON.parse(String(init?.body))
      mail.push({ to: b.to[0], subject: b.subject, text: b.text, html: b.html, replyTo: b.reply_to })
      return Response.json({ id: 'email' })
    }
    if (url.startsWith('https://sandbox-api.paddle.com/customers/')) return Response.json({ data: { email: paddleEmail } })
    // before the move to the organization: GitHub answers 404 there, and the site falls back
    if (url.startsWith('https://api.github.com/repos/vitalacoustica/')) return new Response('Not Found', { status: 404 })
    if (url === 'https://api.github.com/repos/sankyrajeev/pixel_forge/releases/latest')
      return Response.json({
        tag_name: 'v1.0.1',
        name: 'Pixel Forge 1.0.1',
        published_at: '2026-11-20T10:00:00Z',
        body: '## What changed\n- Fixed **sACN** output on Windows\n* Added a [timeline](https://x) zoom\n\nThanks!',
        assets: [],
      })
    // VANTA so far has beta builds only, published as pre-releases (and GitHub's "latest" skips those)
    if (url === 'https://api.github.com/repos/sankyrajeev/vanta_vitalacoustica/releases/latest') return new Response('Not Found', { status: 404 })
    // the repository moved into the organization: GitHub redirects its old address
    if (url === 'https://api.github.com/repos/sankyrajeev/vanta_vitalacoustica/releases?per_page=20')
      return new Response(null, { status: 301, headers: { Location: 'https://api.github.com/repositories/4242/releases?per_page=20' } })
    if (url === 'https://api.github.com/repositories/4242/releases?per_page=20')
      return Response.json([
        { tag_name: 'v0.5.0-beta.1', name: 'not published yet', draft: true, prerelease: true, published_at: '', assets: [{ id: 99, name: 'draft.dmg', size: 1, url: '' }] },
        { tag_name: 'v0.4.0-beta.3', name: 'VANTA 0.4.0 Beta 3', draft: false, prerelease: true, published_at: '2026-11-15T10:47:22Z', assets: [{ id: 77, name: 'VANTA-0.4.0-beta.3.dmg', size: 1234, url: '' }] },
        { tag_name: 'v0.4.0-beta.2', name: 'VANTA 0.4.0-beta.2', draft: false, prerelease: true, published_at: '2026-11-15T09:39:57Z', assets: [{ id: 66, name: 'VANTA-0.4.0-beta.2.dmg', size: 1234, url: '' }] },
      ])
    if (url === 'https://api.github.com/repos/sankyrajeev/vanta_vitalacoustica/releases/assets/77')
      return new Response(null, { status: 302, headers: { Location: 'https://objects.githubusercontent.com/vanta-beta-3.dmg' } })
    if (url === 'https://oauth2.googleapis.com/token') {
      const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
      return Response.json({ id_token: `${part({ alg: 'RS256' })}.${part(googleClaims)}.sig` })
    }
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch
})
after(() => {
  globalThis.fetch = realFetch
  rmSync(workDir, { recursive: true, force: true })
})

/* ── helpers ── */
const call = async (path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string>; raw?: string } = {}) => {
  const headers: Record<string, string> = { ...init.headers }
  if (init.body !== undefined || init.raw !== undefined) headers['Content-Type'] ??= 'application/json'
  if (init.cookie) headers.Cookie = init.cookie
  if ((init.method ?? 'GET') === 'POST' && !path.startsWith('/api/licence') && !path.startsWith('/api/paddle')) headers.Origin ??= SITE
  const res = await handleAccounts(
    new Request(`${SITE}${path}`, { method: init.method ?? 'GET', headers, body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)) }),
    env,
  )
  assert.ok(res, `${path} was not handled`)
  return res
}
const cookieOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('va_session='))?.split(';')[0] ?? ''
const clientHash = (password: string) => createHash('sha256').update(password).digest('hex') // stands in for the browser's PBKDF2

async function paddle(event: object) {
  const raw = JSON.stringify(event)
  const ts = Math.floor(Date.now() / 1000)
  const h1 = await hmacHex(env.PADDLE_WEBHOOK_SECRET!, `${ts}:${raw}`)
  return call('/api/paddle/webhook', { method: 'POST', raw, headers: { 'Paddle-Signature': `ts=${ts};h1=${h1}` } })
}
const purchase = (id: string, txn: string, items: { product: string; quantity: number }[], userId?: string) =>
  paddle({
    event_id: id,
    event_type: 'transaction.completed',
    data: {
      id: txn,
      status: 'completed',
      customer_id: 'ctm_1',
      currency_code: 'USD',
      invoice_number: '325-10001',
      custom_data: userId ? { user_id: userId } : null,
      items: items.map((i) => ({ quantity: i.quantity, price: { product_id: i.product } })),
      details: { totals: { total: '4900' }, line_items: items.map((i) => ({ product_id: i.product, product: { id: i.product, name: 'VANTA' }, quantity: i.quantity, totals: { total: '4900' } })) },
    },
  })

/** Checks a licence file the way the app does: signature^e mod n must equal SHA-256(payload). */
function verifyLicence(text: string) {
  const file = JSON.parse(text)
  assert.equal(file.format, 'vanta-licence-1')
  let r = 1n
  let b = BigInt(`0x${file.signature}`) % publicKey.n
  let e = publicKey.e
  while (e > 0n) {
    if (e & 1n) r = (r * b) % publicKey.n
    b = (b * b) % publicKey.n
    e >>= 1n
  }
  assert.equal(r, BigInt(`0x${createHash('sha256').update(file.payload).digest('hex')}`), 'licence signature')
  return JSON.parse(Buffer.from(file.payload, 'base64').toString('utf8'))
}

/* ── the flow ── */
let session = ''
let key = ''

test('the database sets itself up from migrations/, which schema.ts mirrors', async () => {
  const dir = new URL('../migrations/', import.meta.url)
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  assert.deepEqual(
    MIGRATIONS.map((m) => [m.name, m.sql]),
    files.map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]),
    'run node scripts/schema.mjs',
  )
  await handleAccounts(new Request(`${SITE}/api/licence/health`), env) // any request sets it up
  await call('/api/account/me')
  const applied = (await env.DB!.prepare('SELECT name FROM schema_migrations ORDER BY name').all<{ name: string }>()).results.map((r) => r.name)
  assert.deepEqual(applied, files)
})

test('sign up, verify the email, sign in', async () => {
  let res = await call('/api/account/signup', { method: 'POST', body: { email: 'Buyer@Example.com', name: 'Asha Rao', password: clientHash('correct horse') } })
  assert.deepEqual(await res.json(), { status: 'check_email' })
  // not verified yet: no sign-in, and the verification email goes again
  res = await call('/api/account/login', { method: 'POST', body: { email: 'buyer@example.com', password: clientHash('correct horse') } })
  assert.equal(res.status, 403)
  const link = lastLink('buyer@example.com', '/api/account/verify')
  res = await call(link.slice(SITE.length))
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('Location'), `${SITE}/account?notice=verified`)
  assert.ok(cookieOf(res))
  // the link keeps working until it expires: a mail scanner opening it first doesn't spend it
  res = await call(link.slice(SITE.length))
  assert.equal(res.headers.get('Location'), `${SITE}/account?notice=verified`)
  assert.equal((await call('/api/account/verify?token=made-up')).headers.get('Location'), `${SITE}/account?notice=link_expired`)

  assert.equal((await call('/api/account/login', { method: 'POST', body: { email: 'buyer@example.com', password: clientHash('wrong') } })).status, 401)
  res = await call('/api/account/login', { method: 'POST', body: { email: 'buyer@example.com', password: clientHash('correct horse') } })
  assert.equal(res.status, 200)
  session = cookieOf(res)
  const me = (await (await call('/api/account/me', { cookie: session })).json()) as { user: { email: string; name: string } }
  assert.equal(me.user.email, 'buyer@example.com')
  assert.equal(me.user.name, 'Asha Rao')
})

test('if the confirmation email can’t be sent, sign-up says so, and the link can be sent again', async () => {
  mailDown = true
  let res = await call('/api/account/signup', { method: 'POST', body: { email: 'unlucky@example.com', password: clientHash('unlucky pass') } })
  assert.deepEqual([res.status, await res.json()], [502, { error: 'email_failed' }])
  res = await call('/api/account/login', { method: 'POST', body: { email: 'unlucky@example.com', password: clientHash('unlucky pass') } })
  assert.deepEqual([res.status, await res.json()], [403, { error: 'unverified', resent: false }])
  mailDown = false
  const before = mail.length
  res = await call('/api/account/resend', { method: 'POST', body: { email: 'Unlucky@Example.com' } })
  assert.deepEqual(await res.json(), { status: 'check_email' })
  assert.equal(mail.length, before + 1)
  res = await call(lastLink('unlucky@example.com', '/api/account/verify').slice(SITE.length))
  assert.equal(res.headers.get('Location'), `${SITE}/account?notice=verified`)
  // nobody's address is given away: the same answer for an address with no account
  assert.deepEqual(await (await call('/api/account/resend', { method: 'POST', body: { email: 'nobody@example.com' } })).json(), { status: 'check_email' })
})

test('signing up again with the same email reveals nothing, and emails the owner', async () => {
  const before = mail.length
  const res = await call('/api/account/signup', { method: 'POST', body: { email: 'buyer@example.com', password: clientHash('x') } })
  assert.deepEqual(await res.json(), { status: 'check_email' })
  assert.equal(mail.length, before + 1)
  assert.match(mail.at(-1)!.subject, /already/i)
})

test('requests from other sites are refused', async () => {
  const res = await call('/api/account/login', { method: 'POST', body: {}, headers: { Origin: 'https://evil.example' } })
  assert.equal(res.status, 403)
  assert.equal((await call('/api/account/me')).status, 401)
})

test('the Paddle webhook checks its signature', async () => {
  assert.equal((await call('/api/paddle/webhook', { method: 'POST', raw: '{}', headers: { 'Paddle-Signature': 'ts=1;h1=00' } })).status, 401)
  const ts = Math.floor(Date.now() / 1000)
  assert.equal(await verifyPaddleSignature('s', `ts=${ts};h1=${await hmacHex('s', `${ts}:body`)}`, 'body'), true)
  assert.equal(await verifyPaddleSignature('s', `ts=${ts - 3600};h1=${await hmacHex('s', `${ts - 3600}:body`)}`, 'body'), false) // too old
})

test('a purchase records the order, issues a key and emails it', async () => {
  const res = await purchase('evt_1', 'txn_1', [{ product: 'pro_vanta', quantity: 1 }])
  assert.equal(res.status, 200)
  const email = mail.at(-1)!
  assert.equal(email.to, 'buyer@example.com')
  key = email.text.match(/VNTA(-[A-Z2-9]{5}){4}/)![0]
  assert.match(email.html, /Each key works on two computers at a time/)
  // a retried delivery does nothing
  await purchase('evt_1', 'txn_1', [{ product: 'pro_vanta', quantity: 1 }])
  await purchase('evt_1b', 'txn_1', [{ product: 'pro_vanta', quantity: 1 }])
  const me = (await (await call('/api/account/me', { cookie: session })).json()) as { licences: { key: string }[]; orders: { invoice: string; items: unknown[] }[] }
  assert.deepEqual(me.licences.map((l) => l.key), [key])
  assert.equal(me.orders.length, 1)
  assert.equal(me.orders[0].invoice, '325-10001')
})

test('activating: signed licence, two computers, re-activation keeps its slot', async () => {
  const activate = (machine: string, machineName = '') => call('/api/licence/v1/activate', { method: 'POST', body: { key: key.toLowerCase(), machine, machineName } })
  // VANTA also sends its system and the terms accepted at first launch; they're kept with the activation
  let res = await call('/api/licence/v1/activate', {
    method: 'POST',
    body: { key, machine: 'a'.repeat(32), machineName: 'Studio Mac', os: 'macOS 14.6', termsVersion: '2026-11-beta-1', termsAccepted: '2026-11-12T10:00:00Z', future: 1 },
  })
  assert.equal(res.status, 200)
  assert.deepEqual(
    { ...(await env.DB!.prepare('SELECT os, terms_version, terms_accepted FROM activations WHERE key = ?').bind(key).first()) },
    { os: 'macOS 14.6', terms_version: '2026-11-beta-1', terms_accepted: '2026-11-12T10:00:00Z' },
  )
  const licence = verifyLicence(((await res.json()) as { licence: string }).licence)
  assert.deepEqual(
    { product: licence.product, key: licence.key, email: licence.email, machineName: licence.machineName, edition: licence.edition, expires: licence.expires },
    { product: 'VANTA', key, email: 'buyer@example.com', machineName: 'Studio Mac', edition: 'Full', expires: null },
  )
  assert.equal((await activate('b'.repeat(32), 'Laptop')).status, 200)
  assert.equal((await activate('a'.repeat(32))).status, 200) // reinstall
  res = await activate('c'.repeat(32), 'Third')
  assert.equal(res.status, 409)
  assert.deepEqual(((await res.json()) as { devices: string[] }).devices, ['Studio Mac', 'Laptop'])
  assert.equal((await activate('')).status, 400)
  assert.equal((await call('/api/licence/v1/activate', { method: 'POST', body: { key: 'VNTA-AAAAA-AAAAA-AAAAA-AAAAA', machine: 'x' } })).status, 404)
})

test('freeing computers from the app and from the account page', async () => {
  assert.equal((await call('/api/licence/v1/deactivate', { method: 'POST', body: { key, machine: 'b'.repeat(32) } })).status, 200)
  assert.equal((await call('/api/licence/v1/deactivate', { method: 'POST', body: { key, machine: 'b'.repeat(32) } })).status, 404)
  assert.equal((await call('/api/account/device/remove', { method: 'POST', body: { key, machine: 'a'.repeat(32) }, cookie: session })).status, 200)
  const me = (await (await call('/api/account/me', { cookie: session })).json()) as { licences: { devices: unknown[] }[] }
  assert.equal(me.licences[0].devices.length, 0)
})

test('a purchase while signed out joins the verified account with that email', async () => {
  await purchase('evt_2', 'txn_2', [{ product: 'pro_orbit', quantity: 2 }])
  const me = (await (await call('/api/account/me', { cookie: session })).json()) as { licences: { product: string }[] }
  assert.equal(me.licences.filter((l) => l.product === 'orbit').length, 2)
})

test('a guest purchase joins the account made later with that email', async () => {
  paddleEmail = 'guest@example.com'
  await purchase('evt_g', 'txn_g', [{ product: 'pro_vanta', quantity: 1 }])
  paddleEmail = 'Buyer@Example.com'
  const guestKey = mail.at(-1)!.text.match(/VNTA(-[A-Z2-9]{5}){4}/)![0]
  await call('/api/account/signup', { method: 'POST', body: { email: 'guest@example.com', password: clientHash('guest pass') } })
  const res = await call(lastLink('guest@example.com', '/api/account/verify').slice(SITE.length))
  const me = (await (await call('/api/account/me', { cookie: cookieOf(res) })).json()) as { licences: { key: string }[]; orders: unknown[] }
  assert.deepEqual(me.licences.map((l) => l.key), [guestKey])
  assert.equal(me.orders.length, 1)
})

test('a full refund revokes the order’s keys, and tells the buyer once', async () => {
  const before = mail.length
  await paddle({ event_id: 'evt_3', event_type: 'adjustment.updated', data: { id: 'adj_1', action: 'refund', status: 'approved', type: 'full', transaction_id: 'txn_1' } })
  const told = mail.slice(before)
  assert.ok(told.length >= 1)
  assert.equal(told[0].subject, 'Your VANTA licence key has been turned off')
  assert.ok(told[0].text.includes('because its order was refunded') && told[0].text.includes(key.split('-').pop()!) && !told[0].text.includes(key))
  assert.equal(told[0].replyTo, 'support@vitalacoustica.com')
  // Paddle sends the same adjustment again: nothing more
  await paddle({ event_id: 'evt_3b', event_type: 'adjustment.updated', data: { id: 'adj_1', action: 'refund', status: 'approved', type: 'full', transaction_id: 'txn_1' } })
  assert.equal(mail.length, before + told.length)
  const res = await call('/api/licence/v1/activate', { method: 'POST', body: { key, machine: 'a'.repeat(32) } })
  assert.equal(res.status, 403)
  const me = (await (await call('/api/account/me', { cookie: session })).json()) as { licences: { key: string; revoked: boolean }[]; orders: { status: string }[] }
  assert.equal(me.licences.find((l) => l.key === key)!.revoked, true)
  assert.ok(me.orders.some((o) => o.status === 'refunded'))
})

test('forgotten password: the reset link signs out other sessions', async () => {
  await call('/api/account/forgot', { method: 'POST', body: { email: 'buyer@example.com' } })
  const token = new URL(lastLink('buyer@example.com', '/account/reset')).searchParams.get('token')
  assert.deepEqual(await (await call(`/api/account/reset?token=${token}`)).json(), { email: 'buyer@example.com' })
  const res = await call('/api/account/reset', { method: 'POST', body: { token, password: clientHash('new password') } })
  assert.equal(res.status, 200)
  assert.equal((await call('/api/account/me', { cookie: session })).status, 401) // old session gone
  session = cookieOf(res)
  assert.equal((await call('/api/account/me', { cookie: session })).status, 200)
  assert.equal((await call('/api/account/reset', { method: 'POST', body: { token, password: clientHash('again') } })).status, 400) // used once
  assert.equal((await call('/api/account/login', { method: 'POST', body: { email: 'buyer@example.com', password: clientHash('new password') } })).status, 200)
})

test('Google sign-in: state is checked, then the verified email signs in', async () => {
  assert.deepEqual(await (await call('/api/account/options')).json(), { google: true })
  assert.deepEqual(await (await handleAccounts(new Request(`${SITE}/api/account/options`), { ...env, GOOGLE_CLIENT_ID: undefined }))!.json(), { google: false })
  let res = await call('/api/account/google')
  assert.equal(res.status, 303)
  const location = new URL(res.headers.get('Location')!)
  assert.equal(location.host, 'accounts.google.com')
  const state = location.searchParams.get('state')!
  const oauth = res.headers.getSetCookie()[0].split(';')[0]

  // a different state (someone else's link) fails
  res = await call('/api/account/google/callback?state=wrong&code=c', { cookie: oauth })
  assert.match(res.headers.get('Location')!, /google_failed/)

  googleClaims = { iss: 'https://accounts.google.com', aud: env.GOOGLE_CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, sub: 'g-1', email: 'buyer@example.com', email_verified: true }
  res = await call(`/api/account/google/callback?state=${state}&code=c`, { cookie: oauth })
  assert.equal(res.headers.get('Location'), `${SITE}/account`)
  const me = (await (await call('/api/account/me', { cookie: cookieOf(res) })).json()) as { user: { google: boolean; hasPassword: boolean } }
  assert.deepEqual([me.user.google, me.user.hasPassword], [true, true]) // linked to the existing, verified account

  // an unverified Google address is refused
  googleClaims = { ...googleClaims, sub: 'g-2', email: 'other@example.com', email_verified: false }
  res = await call(`/api/account/google/callback?state=${state}&code=c`, { cookie: oauth })
  assert.match(res.headers.get('Location')!, /google_failed/)
})

test('Pixel Forge: one computer at a time, a PF1 token its app accepts, with a lease', async () => {
  await purchase('evt_pf', 'txn_pf', [{ product: 'pro_pf', quantity: 1 }])
  const pfKey = mail.at(-1)!.text.match(/PXFG(-[A-Z2-9]{5}){4}/)![0]
  const activate = (machine: string, machineName = '') => call('/api/licence/v1/activate', { method: 'POST', body: { key: pfKey, machine, machineName } })
  let res = await activate('AB12-CD34-EF56-7890', 'Lighting Mac')
  assert.equal(res.status, 200)
  const token = ((await res.json()) as { licence: string }).licence
  const [prefix, payload, signature] = token.split('.')
  assert.equal(prefix, 'PF1')
  const body = Buffer.from(payload, 'base64url')
  assert.ok(edVerify(null, Buffer.concat([Buffer.from('PF1'), body]), pixelForge.publicKey, Buffer.from(signature, 'base64url')), 'Ed25519 signature')
  const fields = JSON.parse(body.toString('utf8'))
  assert.equal(fields.id, pfKey)
  assert.equal(fields.m, 'AB12-CD34-EF56-7890')
  assert.equal(fields.t, 'full')
  assert.equal(fields.e, 'buyer@example.com')
  assert.equal(fields.x, null)
  assert.equal(Math.round((Date.parse(fields.r) - Date.parse(fields.i)) / 86400e3), 90)

  // Pixel Forge's own check (pixelforge/licensing.py), when that repository is next to this one
  const pf = new URL('../../pixel_forge/', import.meta.url)
  if (existsSync(new URL('pixelforge/licensing.py', pf))) {
    const raw = pixelForge.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
    const out = execFileSync('python3', ['-c', 'import sys; from pixelforge.licensing import verify; l = verify(sys.argv[1], sys.argv[2], this_machine=sys.argv[3]); print(l.licence_id)', token, raw, 'AB12-CD34-EF56-7890'], { cwd: pf, encoding: 'utf8' })
    assert.equal(out.trim(), pfKey)
  }

  // a second computer is refused until the first is freed
  res = await activate('9999-8888-7777-6666', 'Laptop')
  assert.equal(res.status, 409)
  assert.match(((await res.json()) as { error: string }).error, /another computer \(Lighting Mac\)/)
  assert.equal((await activate('AB12-CD34-EF56-7890')).status, 200) // the lease renews on the same computer
  await call('/api/licence/v1/deactivate', { method: 'POST', body: { key: pfKey, machine: 'AB12-CD34-EF56-7890' } })
  assert.equal((await activate('9999-8888-7777-6666', 'Laptop')).status, 200)
  assert.match(mail.find((m) => m.text.includes(pfKey))!.html, /works on one computer at a time/)

  // the owner is emailed when the computer hasn't checked in: 14 days before its output pauses, then 3
  const db = env.DB!
  const day = 86400
  const t = Math.floor(Date.now() / 1000)
  const setLastSeen = (daysAgo: number) =>
    db.prepare('UPDATE activations SET activated_at = ? WHERE key = ?').bind(t - daysAgo * day, pfKey).run()
  await setLastSeen(70)
  assert.equal(await sendLeaseReminders(env, db, t), 0) // 20 days left: nothing yet
  await setLastSeen(77)
  assert.equal(await sendLeaseReminders(env, db, t), 1)
  assert.equal(mail.at(-1)!.subject, 'Pixel Forge on Laptop needs to go online within 13 days')
  assert.equal(await sendLeaseReminders(env, db, t), 0) // once
  await setLastSeen(88)
  assert.equal(await sendLeaseReminders(env, db, t), 1)
  assert.match(mail.at(-1)!.subject, /within 2 days/)
  assert.equal(await sendLeaseReminders(env, db, t), 0)
  // checking in starts the 90 days again, reminders included
  assert.equal((await activate('9999-8888-7777-6666')).status, 200)
  await setLastSeen(77)
  assert.equal(await sendLeaseReminders(env, db, t), 1)
  // VANTA isn't leased: no reminders, however long ago
  await db.prepare('UPDATE activations SET activated_at = ? WHERE key != ?').bind(t - 85 * day, pfKey).run()
  await setLastSeen(0)
  assert.equal(await sendLeaseReminders(env, db, t), 0)
})

test('beta testing: feedback, check-ins, beta keys and the admin page', async () => {
  // what beta builds send
  assert.equal((await call('/api/licence/v1/feedback', { method: 'POST', body: { message: '  ', machine: 'm' } })).status, 400)
  const logs = 'x'.repeat(300_000)
  let res = await call('/api/licence/v1/feedback', { method: 'POST', body: { type: 'Bug', message: 'Sample Lab froze', crash: true, system: 'macOS 14', logs, machine: 'm1' } })
  assert.deepEqual(await res.json(), { ok: true })
  await call('/api/licence/v1/feedback', { method: 'POST', body: { type: 'Idea', message: 'More wub presets', email: 't@example.com', machine: 'm1' } })

  // the admin page is invisible to everyone but the owner
  assert.equal((await call('/api/admin/beta')).status, 404)
  assert.equal((await call('/api/admin/beta/issue', { method: 'POST', body: { email: 'x@example.com', expires: '2099-01-01' } })).status, 404)
  const me = (await (await call('/api/account/me', { cookie: session })).json()) as { user: { admin: boolean } }
  assert.equal(me.user.admin, true)

  // issuing a beta key sends the invitation, replies going to the beta address
  assert.equal((await call('/api/admin/beta/issue', { method: 'POST', cookie: session, body: { email: 'tester@example.com', expires: '2020-01-01' } })).status, 400)
  res = await call('/api/admin/beta/issue', { method: 'POST', cookie: session, body: { email: 'Tester@Example.com', name: 'Ravi Kumar', expires: '2099-06-30', note: 'from the Discord', send: true } })
  const { key: betaKey, sent } = (await res.json()) as { key: string; sent: boolean }
  assert.match(betaKey, /^VNTA(-[A-Z2-9]{5}){4}$/)
  assert.equal(sent, true)
  const invite = mail.at(-1)!
  assert.equal(invite.to, 'tester@example.com')
  assert.equal(invite.subject, 'Your VANTA beta key')
  assert.equal(invite.replyTo, 'beta@vitalacoustica.com')
  assert.ok(invite.text.includes(betaKey) && invite.text.includes('30 June 2099'))
  assert.ok(!invite.text.includes('A note from'), 'no note unless one is written')

  // one computer, and the licence carries the beta's end date
  const activate = (machine: string) => call('/api/licence/v1/activate', { method: 'POST', body: { key: betaKey, machine, machineName: 'Ravi’s MacBook', termsVersion: '2026-11-beta-1', termsAccepted: '2026-11-12T09:00:00Z' } })
  res = await activate('c'.repeat(32))
  assert.equal(res.status, 200)
  const licence = verifyLicence(((await res.json()) as { licence: string }).licence)
  assert.deepEqual([licence.edition, licence.expires, licence.email], ['Beta', '2099-06-30', 'tester@example.com'])
  assert.equal((await activate('d'.repeat(32))).status, 409)
  await call('/api/licence/v1/ping', { method: 'POST', body: { machine: 'c'.repeat(32), key: betaKey.toLowerCase(), version: '0.4.0' } })
  await call('/api/licence/v1/ping', { method: 'POST', body: { machine: 'c'.repeat(32), key: betaKey, version: '0.4.1' } })
  assert.equal((await call('/api/licence/v1/ping', { method: 'POST', body: { version: '1' } })).status, 400)

  const { testers } = (await (await call('/api/admin/beta', { cookie: session })).json()) as { testers: Record<string, unknown>[] }
  assert.equal(testers.length, 1)
  assert.deepEqual(
    { ...testers[0], created: 0, lastSeen: typeof testers[0].lastSeen },
    { key: betaKey, product: 'vanta', email: 'tester@example.com', note: 'Ravi Kumar · from the Discord', expires: '2099-06-30', revoked: false, created: 0, devices: 1, termsAccepted: '2026-11-12T09:00:00Z', termsVersion: '2026-11-beta-1', lastSeen: 'number', version: '0.4.1', sessions: 2, feedback: 0, crashes: 0 },
  )

  // feedback: all, crashes only, and one report with its logs
  const all = (await (await call('/api/admin/feedback', { cookie: session })).json()) as { feedback: { id: number; message: string; log_size: number; logs?: string }[] }
  assert.deepEqual(all.feedback.map((f) => f.message), ['More wub presets', 'Sample Lab froze'])
  assert.equal(all.feedback[0].logs, undefined)
  const crashes = (await (await call('/api/admin/feedback?crash=1', { cookie: session })).json()) as { feedback: { id: number; log_size: number }[] }
  assert.equal(crashes.feedback.length, 1)
  assert.equal(crashes.feedback[0].log_size, 300_000)
  const item = (await (await call(`/api/admin/feedback/item?id=${crashes.feedback[0].id}`, { cookie: session })).json()) as { item: { logs: string } }
  assert.equal(item.item.logs.length, 300_000)

  // a sample of any customer email, to the admin only
  const testBefore = mail.length
  assert.equal((await call('/api/admin/test-email', { method: 'POST', cookie: session, body: { which: 'beta-invite' } })).status, 200)
  assert.equal(mail.length, testBefore + 1)
  assert.deepEqual([mail.at(-1)!.to, mail.at(-1)!.subject], ['buyer@example.com', '[Test] Your VANTA beta key'])
  assert.equal((await call('/api/admin/test-email', { method: 'POST', body: { which: 'beta-invite' } })).status, 404)

  // the invitation again, with the key, the welcome link and a personal note signed by the admin; admins only
  assert.equal((await call('/api/admin/beta/resend', { method: 'POST', body: { key: betaKey } })).status, 404)
  res = await call('/api/admin/beta/resend', { method: 'POST', cookie: session, body: { key: betaKey.toLowerCase(), message: 'Try the Sample Lab on <your> vocals first.' } })
  assert.deepEqual(await res.json(), { sent: 'tester@example.com' })
  const again = mail.at(-1)!
  assert.deepEqual([again.to, again.subject], ['tester@example.com', 'Your VANTA beta key'])
  assert.ok(again.text.includes(betaKey) && again.text.includes('30 June 2099'))
  assert.ok(again.text.includes(`${SITE}/account?from=beta-invite&email=tester%40example.com`))
  assert.ok(again.text.includes('A note from Asha:') && again.text.includes('Try the Sample Lab on <your> vocals first.') && again.text.includes('— Asha'))
  assert.ok(again.html.includes('A note from Asha') && again.html.includes('on &lt;your&gt; vocals'), 'the note is escaped in the email')

  // the app's daily check: active here, not on a computer it isn't activated on, 404 for made-up keys
  const check = async (key: string, machine: string) => {
    const r = await call('/api/licence/v1/validate', { method: 'POST', body: { key, machine } })
    return r.status === 200 ? ((await r.json()) as { status: string }).status : r.status
  }
  assert.equal(await check(` ${betaKey.toLowerCase()} `, 'c'.repeat(32)), 'active')
  assert.equal(await check(betaKey, 'e'.repeat(32)), 'not_activated')
  assert.equal(await check('VNTA-AAAAA-BBBBB-CCCCC-DDDDD', 'c'.repeat(32)), 404)
  assert.equal(await check(betaKey, ''), 400)

  // revoking stops the key, and tells the tester (once)
  res = await call('/api/admin/beta/revoke', { method: 'POST', cookie: session, body: { key: betaKey } })
  assert.deepEqual(await res.json(), { status: 'revoked', emailed: true })
  const told = mail.at(-1)!
  assert.deepEqual([told.to, told.subject, told.replyTo], ['tester@example.com', 'Your VANTA beta key has been turned off', 'beta@vitalacoustica.com'])
  assert.ok(told.text.includes(betaKey.split('-').pop()!))
  const afterRevoke = mail.length
  assert.deepEqual(await (await call('/api/admin/beta/revoke', { method: 'POST', cookie: session, body: { key: betaKey } })).json(), { status: 'revoked', emailed: false })
  assert.equal(mail.length, afterRevoke)
  assert.equal(await check(betaKey, 'c'.repeat(32)), 'revoked')
  assert.equal((await activate('c'.repeat(32))).status, 403)
  assert.equal((await call('/api/admin/beta/resend', { method: 'POST', cookie: session, body: { key: betaKey } })).status, 409)
})

test('a beta tester can download the newest beta build as soon as they have the key', async () => {
  env.GITHUB_RELEASES_TOKEN = 'test'
  try {
    await call('/api/account/signup', { method: 'POST', body: { email: 'early@example.com', name: 'Early Tester', password: clientHash('early bird pass') } })
    const res = await call(lastLink('early@example.com', '/api/account/verify').slice(SITE.length))
    const tester = cookieOf(res)
    // nothing to download before the key
    assert.equal((await call('/api/account/downloads?product=vanta', { cookie: tester })).status, 404)
    await call('/api/admin/beta/issue', { method: 'POST', cookie: session, body: { email: 'early@example.com', name: 'Early Tester', expires: '2099-01-31', send: false } })
    const list = (await (await call('/api/account/downloads?product=vanta', { cookie: tester })).json()) as { version: string; files: { id: number; name: string }[] }
    assert.equal(list.version, 'VANTA 0.4.0 Beta 3', 'the newest published beta, not a draft')
    assert.deepEqual(list.files.map((f) => f.id), [77])
    const file = await call('/api/account/download?product=vanta&file=77', { cookie: tester })
    assert.equal(file.status, 302)
    assert.equal(file.headers.get('Location'), 'https://objects.githubusercontent.com/vanta-beta-3.dmg')
    // only the newest build's files, and never a draft's
    assert.equal((await call('/api/account/download?product=vanta&file=99', { cookie: tester })).status, 404)
    assert.equal((await call('/api/account/download?product=vanta&file=66', { cookie: tester })).status, 404)
  } finally {
    delete env.GITHUB_RELEASES_TOKEN
  }
})

test('VANTA update notice: the newest beta for beta builds, nothing yet for release builds', async () => {
  const ask = (q: string) => handleAccounts(new Request(`${SITE}/api/licence/v1/latest?${q}`), { SITE_URL: SITE, GITHUB_RELEASES_TOKEN: 'test' })
  let res = (await ask('product=VANTA&channel=beta&current=v0.4.0-beta.2&os=mac'))!
  assert.equal(res.status, 200)
  const body = (await res.json()) as { version: string; url: string; notes: string }
  assert.deepEqual([body.version, body.url], ['v0.4.0-beta.3', `${SITE}/account`])
  assert.equal(typeof body.notes, 'string')
  // no full release yet: the plug-in hears "no update"
  assert.equal((await ask('product=VANTA&channel=release&current=v0.4.0-beta.2&os=win'))!.status, 404)
  assert.equal((await ask('product=ORBIT&channel=beta'))!.status, 404)
  // without the GitHub token: quietly nothing
  assert.equal((await handleAccounts(new Request(`${SITE}/api/licence/v1/latest?product=VANTA&channel=beta`), { SITE_URL: SITE }))!.status, 404)
})

test('free beta: people ask, the owner approves (key and invitation) or declines', async () => {
  const ask = (body: Record<string, unknown>, headers: Record<string, string> = {}) => call('/api/beta/request', { method: 'POST', body, headers })
  assert.equal((await ask({ product: 'vanta', email: 'a@example.com' }, { Origin: 'https://evil.example' })).status, 403)
  assert.equal((await ask({ product: 'pixel-forge', email: 'a@example.com' })).status, 404) // no open beta
  assert.equal((await ask({ product: 'vanta', email: 'nope' })).status, 400)
  const before = mail.length
  assert.equal((await ask({ product: 'vanta', email: 'bot@example.com', _gotcha: 'http://spam' })).status, 200)
  assert.equal(mail.length, before) // the hidden field caught a bot: nothing stored or sent

  const request = { product: 'vanta', name: 'Asha Nair', email: 'Asha@Example.com', about: 'Melodic techno, Ableton.', system: 'macOS, Apple Silicon', daw: 'Ableton Live 12' }
  assert.deepEqual(await (await ask(request)).json(), { status: 'received' })
  const sentNow = mail.slice(before)
  assert.deepEqual(sentNow.map((m) => [m.to, m.subject]).sort(), [
    ['Owner@Example.com', 'VANTA beta request: Asha Nair'],
    ['asha@example.com', 'Your VANTA beta request'],
    ['buyer@example.com', 'VANTA beta request: Asha Nair'],
  ])
  assert.equal(sentNow.find((m) => m.to === 'buyer@example.com')!.replyTo, 'asha@example.com') // the owner can reply straight to them
  await ask(request) // asking twice: one request, no more emails
  assert.equal(mail.length, before + 3)

  await ask({ product: 'vanta', email: 'spam@example.com' })
  const pending = (await (await call('/api/admin/beta/requests', { cookie: session })).json()) as { requests: { id: number; email: string }[] }
  assert.deepEqual(pending.requests.map((r) => r.email), ['spam@example.com', 'asha@example.com'])
  assert.equal((await call('/api/admin/beta/requests')).status, 404) // not for anyone else

  const asha = pending.requests[1].id
  assert.equal((await call('/api/admin/beta/approve', { method: 'POST', cookie: session, body: { id: asha, expires: '2001-01-01' } })).status, 400)
  const res = await call('/api/admin/beta/approve', { method: 'POST', cookie: session, body: { id: asha, expires: '2099-03-31' } })
  const { key, sent } = (await res.json()) as { key: string; sent: boolean }
  assert.equal(sent, true)
  assert.equal(mail.at(-1)!.to, 'asha@example.com')
  assert.ok(mail.at(-1)!.text.includes(key))
  assert.equal((await call('/api/admin/beta/approve', { method: 'POST', cookie: session, body: { id: asha, expires: '2099-03-31' } })).status, 404) // once
  assert.equal((await call('/api/admin/beta/decline', { method: 'POST', cookie: session, body: { id: pending.requests[0].id } })).status, 200)

  const approved = (await (await call('/api/admin/beta/requests?status=approved', { cookie: session })).json()) as { requests: { email: string; licence_key: string }[] }
  assert.deepEqual(approved.requests.map((r) => [r.email, r.licence_key]), [['asha@example.com', key]])
  const left = (await (await call('/api/admin/beta/requests', { cookie: session })).json()) as { requests: unknown[] }
  assert.equal(left.requests.length, 0)
  const { testers } = (await (await call('/api/admin/beta', { cookie: session })).json()) as { testers: { key: string; note: string }[] }
  assert.equal(testers.find((t) => t.key === key)!.note, 'Asha Nair · macOS, Apple Silicon, Ableton Live 12')
})

test('Tell me when it’s out: one confirmation now, one email at launch', async () => {
  const notify = (body: Record<string, unknown>) => call('/api/notify', { method: 'POST', body })
  assert.equal((await notify({ product: 'no-such-thing', email: 'f@example.com' })).status, 404)
  assert.equal((await notify({ product: 'orbit', email: 'nope' })).status, 400)
  let before = mail.length
  assert.deepEqual(await (await notify({ product: 'orbit', email: 'Fan@Example.com' })).json(), { status: 'saved' })
  assert.equal(mail.length, before + 1)
  assert.equal(mail.at(-1)!.subject, 'You’re on the list for ORBIT')
  await notify({ product: 'orbit', email: 'fan2@example.com' })
  const merch = products.find((p) => p.kind === 'merch')!
  await notify({ product: merch.id, email: 'fan@example.com', detail: 'Black, L' })
  assert.match(mail.at(-1)!.text, /\(Black, L\)/)

  const counts = (await (await call('/api/admin/launch', { cookie: session })).json()) as { alerts: { product: string; name: string; waiting: number; told: number }[] }
  assert.deepEqual(counts.alerts.find((a) => a.product === 'orbit'), { product: 'orbit', name: 'ORBIT', waiting: 2, told: 0 })
  assert.equal((await call('/api/admin/launch')).status, 404)

  before = mail.length
  const sent = (await (await call('/api/admin/launch/send', { method: 'POST', cookie: session, body: { product: 'orbit' } })).json()) as { sent: number }
  assert.equal(sent.sent, 2)
  assert.deepEqual(mail.slice(before).map((m) => [m.to, m.subject]).sort(), [['fan2@example.com', 'ORBIT is out'], ['fan@example.com', 'ORBIT is out']])
  assert.equal(((await (await call('/api/admin/launch/send', { method: 'POST', cookie: session, body: { product: 'orbit' } })).json()) as { sent: number }).sent, 0) // once
})

test('before the database is set up, beta requests and launch sign-ups still reach the team by email', async () => {
  const noDb = { ...env, DB: undefined, ADMIN_EMAILS: undefined, ENQUIRY_TO: 'team@example.com', ENQUIRY_CC: '' }
  const post = (path: string, body: unknown) =>
    handleAccounts(new Request(`${SITE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE }, body: JSON.stringify(body) }), noDb)
  let before = mail.length
  let res = (await post('/api/beta/request', { product: 'vanta', name: 'Dev', email: 'dev@example.com', about: 'Trap producer', system: 'Windows', daw: 'FL Studio' }))!
  assert.deepEqual(await res.json(), { status: 'received' })
  const sent = mail.slice(before)
  assert.deepEqual(sent.map((m) => m.to).sort(), ['dev@example.com', 'team@example.com'])
  const toTeam = sent.find((m) => m.to === 'team@example.com')!
  assert.equal(toTeam.replyTo, 'dev@example.com')
  assert.match(toTeam.text, /Trap producer/)
  assert.match(toTeam.text, /Reply to this email/)

  before = mail.length
  res = (await post('/api/notify', { product: 'orbit', email: 'fan3@example.com' }))!
  assert.deepEqual(await res.json(), { status: 'saved' })
  assert.deepEqual(mail.slice(before).map((m) => [m.to, m.subject]).sort(), [
    ['fan3@example.com', 'You’re on the list for ORBIT'],
    ['team@example.com', 'Launch list: ORBIT · fan3@example.com'],
  ])
  // everything else still needs the database
  assert.equal((await handleAccounts(new Request(`${SITE}/api/account/me`), noDb))!.status, 503)
})

test('Pixel Forge update check: the latest release, public and without the database', async () => {
  const check = (e: AccountsEnv) => handleAccounts(new Request(`${SITE}/api/pixelforge/v1/latest?platform=mac-intel&version=1.0.0`, { headers: { 'User-Agent': 'PixelForge/1.0.0' } }), e)
  assert.equal((await check({}))!.status, 503) // no token yet: the app ignores it
  const res = (await check({ SITE_URL: SITE, GITHUB_RELEASES_TOKEN: 'test' }))!
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    version: '1.0.1',
    url: `${SITE}/account`,
    shop: `${SITE}/software/pixel-forge`,
    notes: ['Fixed sACN output on Windows', 'Added a timeline zoom'],
    released: '2026-11-20',
    critical: false,
  })
  assert.match(res.headers.get('Cache-Control')!, /max-age=600/)
})

test('without the database, account routes say so and nothing else breaks', async () => {
  const res = await handleAccounts(new Request(`${SITE}/api/account/me`), {})
  assert.equal(res!.status, 503)
  assert.equal(await handleAccounts(new Request(`${SITE}/api/journal`), {}), null)
})

test('the help form: saved for the admin page, emailed to the team, answered by replying', async () => {
  const ask = (body: Record<string, unknown>, init: { cookie?: string; headers?: Record<string, string> } = {}) => call('/api/help', { method: 'POST', body, ...init })
  assert.equal((await ask({ email: 'h@example.com', message: 'Hello there' }, { headers: { Origin: 'https://evil.example' } })).status, 403)
  assert.equal((await ask({ email: 'nope', message: 'Hello there' })).status, 400)
  assert.equal((await ask({ email: 'h@example.com', message: '' })).status, 400)
  let before = mail.length
  assert.equal((await ask({ email: 'bot@example.com', message: 'Buy now', _gotcha: 'x' })).status, 200)
  assert.equal(mail.length, before)

  const r = await ask({ name: 'Ravi', email: 'Ravi@Example.com', topic: 'A problem', product: 'VANTA', message: 'It crashes when I load a preset.', page: '/help' })
  assert.deepEqual(await r.json(), { status: 'received' })
  const sent = mail.slice(before)
  assert.deepEqual(sent.map((m) => m.to).sort(), ['Owner@Example.com', 'buyer@example.com'])
  assert.equal(sent[0].replyTo, 'ravi@example.com')
  assert.match(sent[0].subject, /^Help: A problem · VANTA · Ravi/)
  assert.ok(sent[0].text.includes('It crashes when I load a preset.'))

  // signed in: from the account's own address, whatever the form says
  before = mail.length
  await ask({ email: 'someone-else@example.com', topic: 'A question', message: 'Where is my invoice?', page: '/account' }, { cookie: session })
  assert.equal(mail.at(-1)!.replyTo, 'buyer@example.com')

  const list = async (status: string) => ((await (await call(`/api/admin/help?status=${status}`, { cookie: session })).json()) as { requests: { id: number; email: string; account: number }[] }).requests
  assert.equal((await call('/api/admin/help')).status, 404) // admins only
  const open = await list('open')
  assert.deepEqual(open.map((h) => [h.email, h.account]), [['ravi@example.com', 0], ['buyer@example.com', 1]])
  assert.equal((await call('/api/admin/help/mark', { method: 'POST', cookie: session, body: { id: open[0].id, done: true } })).status, 200)
  assert.deepEqual((await list('open')).map((h) => h.email), ['buyer@example.com'])
  assert.deepEqual((await list('done')).map((h) => h.email), ['ravi@example.com'])
})

test('when a beta ends: one email asking to keep testing; the owner extends it and the key works again', async () => {
  const day = (n: number) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10)
  const issued = (await (await call('/api/admin/beta/issue', { method: 'POST', cookie: session, body: { email: 'mira@example.com', name: 'Mira K', expires: day(30), send: false } })).json()) as { key: string }
  const key = issued.key
  const machine = 'mira-mac'
  assert.equal((await call('/api/licence/v1/activate', { method: 'POST', body: { key, machine } })).status, 200)
  // the beta runs out
  await env.DB!.prepare('UPDATE licences SET expires = ? WHERE key = ?').bind(day(-1), key).run()

  const validate = async () => (await (await call('/api/licence/v1/validate', { method: 'POST', body: { key, machine } })).json()) as { status: string; expires: string; continue?: string }
  const v = await validate()
  assert.equal(v.status, 'expired')
  assert.equal(v.continue, `${SITE}/beta/continue?key=${encodeURIComponent(key)}`) // the plugin's "keep testing?" link
  const act = await call('/api/licence/v1/activate', { method: 'POST', body: { key, machine } })
  assert.equal(act.status, 403)
  assert.equal(((await act.json()) as { continue?: string }).continue, v.continue)

  // the daily job: one email, with the link, never twice
  let before = mail.length
  assert.equal(await sendBetaEndedNotices(env, env.DB!, SITE), 1)
  assert.equal(await sendBetaEndedNotices(env, env.DB!, SITE), 0)
  const ended = mail.slice(before)
  assert.deepEqual(ended.map((m) => [m.to, m.subject]), [['mira@example.com', 'Your VANTA beta has ended. Keep testing?']])
  assert.ok(ended[0].text.includes(v.continue!))

  // the page from that link
  const info = async () => (await (await call(`/api/beta/continue?key=${encodeURIComponent(key)}`)).json()) as { status: string; product: string }
  assert.deepEqual(await info(), { product: 'VANTA', expires: day(-1), status: 'ended' })
  assert.equal((await call('/api/beta/continue?key=VNTA-NOPE')).status, 404)
  before = mail.length
  const askIt = () => call('/api/beta/continue', { method: 'POST', body: { key, note: 'Loving the Sample Lab.' } })
  assert.deepEqual(await (await askIt()).json(), { status: 'asked' })
  assert.deepEqual(await (await askIt()).json(), { status: 'asked' }) // once
  assert.deepEqual(mail.slice(before).map((m) => m.to).sort(), ['Owner@Example.com', 'buyer@example.com'])
  assert.equal((await info()).status, 'asked')

  // the admin page: pick a date and approve
  const { extensions } = (await (await call('/api/admin/beta/extensions', { cookie: session })).json()) as { extensions: { id: number; email: string; note: string; name: string }[] }
  assert.deepEqual(extensions.map((x) => [x.email, x.name, x.note]), [['mira@example.com', null, 'Loving the Sample Lab.']])
  assert.equal((await call('/api/admin/beta/extend', { method: 'POST', cookie: session, body: { id: extensions[0].id, expires: day(-3) } })).status, 400)
  before = mail.length
  const ok = (await (await call('/api/admin/beta/extend', { method: 'POST', cookie: session, body: { id: extensions[0].id, expires: day(60) } })).json()) as { sent: boolean }
  assert.equal(ok.sent, true)
  assert.deepEqual(mail.slice(before).map((m) => m.to), ['mira@example.com'])
  assert.match(mail.at(-1)!.subject, /extended/)
  assert.deepEqual(await validate(), { status: 'active', expires: day(60) })
  assert.equal((await call('/api/licence/v1/activate', { method: 'POST', body: { key, machine } })).status, 200)
  assert.equal(((await (await call('/api/admin/beta/extensions', { cookie: session })).json()) as { extensions: unknown[] }).extensions.length, 0)
})

test('Pixel Forge keys from the admin page: full or until a date, emailed, listed, sent again', async () => {
  const day = (n: number) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10)
  const give = (body: Record<string, unknown>, cookie = session) => call('/api/admin/keys/issue', { method: 'POST', cookie, body })
  assert.equal((await give({ email: 'lights@example.com' }, '')).status, 404) // only the owner
  assert.equal((await give({ email: 'nope' })).status, 400)
  assert.equal((await give({ email: 'lights@example.com', expires: day(-1) })).status, 400)

  let before = mail.length
  const full = (await (await give({ email: 'Lights@Example.com', name: 'Ravi', note: 'March show', send: true, message: 'Enjoy it.' })).json()) as { key: string; sent: boolean }
  assert.match(full.key, /^PXFG(-[A-Z2-9]{5}){4}$/)
  assert.equal(full.sent, true)
  const sent = mail.slice(before)
  assert.deepEqual(sent.map((m) => [m.to, m.subject]), [['lights@example.com', 'Your Pixel Forge licence key']])
  assert.ok(sent[0].text.includes(full.key))
  assert.match(sent[0].text, /doesn’t expire/)
  assert.match(sent[0].text, /A note from/)

  const dated = (await (await give({ email: 'gig@example.com', expires: day(30), send: false })).json()) as { key: string; sent: boolean }
  assert.equal(dated.sent, false)

  // works like a bought key: a PF1 licence, with the end date in it when there is one
  const activate = async (key: string) => (await call('/api/licence/v1/activate', { method: 'POST', body: { key, machine: `m-${key}` } })).json() as Promise<{ licence: string }>
  const fields = (key: string) => activate(key).then((r) => JSON.parse(Buffer.from(r.licence.split('.')[1], 'base64url').toString('utf8')))
  assert.equal((await fields(full.key)).x, null)
  assert.equal((await fields(dated.key)).x, day(30))

  const { keys } = (await (await call('/api/admin/keys', { cookie: session })).json()) as { keys: { key: string; email: string; note: string; expires: string | null; devices: number }[] }
  const row = (key: string) => keys.filter((k) => k.key === key).map((k) => [k.email, k.note, k.expires, k.devices])
  assert.equal(keys.length, 2)
  assert.deepEqual(row(full.key), [['lights@example.com', 'Ravi · March show', null, 1]])
  assert.deepEqual(row(dated.key), [['gig@example.com', null, day(30), 1]])
  assert.ok(!keys.some((k) => k.key.startsWith('VNTA')), 'beta and bought keys are listed elsewhere')

  before = mail.length
  assert.deepEqual(await (await call('/api/admin/keys/resend', { method: 'POST', cookie: session, body: { key: dated.key } })).json(), { sent: 'gig@example.com' })
  assert.match(mail.at(-1)!.text, /works until/)
  await call('/api/admin/beta/revoke', { method: 'POST', cookie: session, body: { key: dated.key } })
  assert.equal((await call('/api/admin/keys/resend', { method: 'POST', cookie: session, body: { key: dated.key } })).status, 409)
})
