// The site's Worker on Cloudflare: it answers the forms, the blog's data, the newsletter, customer
// accounts and software licences under /api/, serves the blog's pages with their own metadata,
// writes the sitemap, and serves the built site (dist/) for everything else. Settings are in wrangler.jsonc.

import { handleAccounts, type AccountsEnv } from '../server/accounts/index.ts'
import { limited } from '../server/accounts/db.ts'
import { chat, pruneChatLog, setChatPosts, type ChatEnv } from '../server/assistant/chat.ts'
import { ensureSchema } from '../server/accounts/migrate.ts'
import { sendLeaseReminders } from '../server/accounts/reminders.ts'
import { handleEnquiry, type EnquiryEnv } from '../server/enquiry.ts'
import { handleJournalApi, journalPage, liveArticles, type JournalEnv } from '../server/journal.ts'
import { runLetters } from '../server/letters.ts'
import { sendBetaEndedNotices } from '../server/accounts/support.ts'
import { confirm, runNewsletter, setPostSource, subscribe, unsubscribe, type NewsletterEnv } from '../server/newsletter.ts'
import { handlePulse, type PulseEnv } from '../server/pulse.ts'
import { sitePage } from '../server/seo.ts'
import { movedSoftwarePath } from '../src/content/shop.ts'
import { sitemap } from '../server/sitemap.ts'

type Env = AccountsEnv & ChatEnv & EnquiryEnv & JournalEnv & NewsletterEnv & PulseEnv & { ASSETS: { fetch: (request: Request) => Promise<Response> } }

// the admin page's test edition reads the blog's live posts
setPostSource(() => liveArticles())
// the site assistant knows the blog's live posts too
setChatPosts(() => liveArticles())

const notAllowed = (allow: string) => new Response('Method not allowed', { status: 405, headers: { Allow: allow } })

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const { pathname } = url
    const method = request.method
    const read = method === 'GET' || method === 'HEAD'

    if (pathname === '/api/enquiry') return method === 'POST' ? handleEnquiry(request, env) : notAllowed('POST')
    if (pathname === '/api/journal' || pathname.startsWith('/api/journal/')) return read ? handleJournalApi(request, env) : notAllowed('GET')
    if (pathname === '/api/pulse') return read ? handlePulse(request, env, ctx) : notAllowed('GET')
    if (pathname === '/api/chat') {
      if (method !== 'POST') return notAllowed('POST')
      const db = env.DB
      // 40 questions an hour per address keeps the free daily allowance for real visitors
      return chat(request, env, db ? (bucket) => limited(db, bucket, 40, 3600) : undefined)
    }
    if (pathname === '/api/newsletter') return method === 'POST' ? subscribe(request, env) : notAllowed('POST')
    if (pathname === '/api/newsletter/confirm') return read ? confirm(request, env) : notAllowed('GET')
    if (pathname === '/api/newsletter/unsubscribe') return read || method === 'POST' ? unsubscribe(request, env) : notAllowed('GET, POST')
    if (pathname.startsWith('/api/')) return (await handleAccounts(request, env)) ?? new Response('Not found', { status: 404 })

    if (pathname === '/sitemap.xml') return sitemap((env.SITE_URL || url.origin).replace(/\/$/, ''))
    // the Journal is now the Blog: old links keep working
    if (pathname === '/journal' || pathname.startsWith('/journal/')) return Response.redirect(`${url.origin}/blog${pathname.slice('/journal'.length)}${url.search}`, 301)
    // Services became Live: /capabilities/sound → /live/sound
    if ((pathname === '/capabilities' || pathname.startsWith('/capabilities/')) && read)
      return Response.redirect(`${url.origin}/live${pathname.slice('/capabilities'.length)}${url.search}`, 301)
    // software moved out of the shop: /shop/vanta → /software/vanta, and the shop's software shelf → /software
    const moved = movedSoftwarePath(pathname)
    if (moved && read) return Response.redirect(`${url.origin}${moved}${url.search}`, 301)
    if (pathname === '/shop' && url.searchParams.get('section') === 'software' && read) {
      const area = url.searchParams.get('area')
      return Response.redirect(`${url.origin}/software${area ? `?area=${encodeURIComponent(area)}` : ''}`, 301)
    }
    if ((pathname === '/blog' || pathname.startsWith('/blog/')) && read) return journalPage(request, env, env.ASSETS)
    // every other page of the app, with its own title, description, preview and structured data;
    // files (anything with an extension) go straight out
    if (read && !/\.[a-z0-9]+$/i.test(pathname)) return sitePage(request, (env.SITE_URL || url.origin).replace(/\/$/, ''), env.ASSETS)
    return env.ASSETS.fetch(request)
  },

  // once a day (wrangler.jsonc "triggers"): remind owners whose licensed computers need to go
  // online, and send the newsletter (made on Mondays, finished on later days if the list is long)
  async scheduled(_event: unknown, env: Env, ctx: ExecutionContext) {
    const db = env.DB
    if (!db) return
    ctx.waitUntil(
      ensureSchema(db).then(async () => {
        const reminders = await sendLeaseReminders(env, db).catch((e) => (console.error('lease reminders', e), 0))
        const betaEnded = await sendBetaEndedNotices(env, db, (env.SITE_URL || 'https://vitalacoustica.com').replace(/\/$/, '')).catch((e) => (console.error('beta ended', e), 0))
        const edit = await runNewsletter(env, db, liveArticles()).catch((e) => (console.error('newsletter', e), null))
        // the founder's letters and the invitation, after the edition, in what's left of today's allowance
        const letters = await runLetters(env, db).catch((e) => (console.error('letters', e), null))
        await pruneChatLog(db).catch((e) => console.error('chat log', e))
        console.log(`lease reminders sent: ${reminders}; beta ended notices: ${betaEnded}; newsletter: ${JSON.stringify(edit)}; letters: ${JSON.stringify(letters)}`)
      }),
    )
  },
}
