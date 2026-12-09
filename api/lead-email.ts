// Vercel serverless function: emails for catering orders, Tuesday fundraisers, large reservations and pizza making classes.
//  - mode "new"   (public forms): the team + the assigned store hear about a request saved in the last 15 minutes, once.
//  - mode "store" (signed-in team member): (re)sends one request's details to its store, with any attachments.
//  - mode "guest" (signed-in team member): emails the guest that their booking is confirmed, with the store's details.
//  - mode "daily_test" (signed-in admin): sends the daily email(s) for a date to an address you choose.
//  - GET ?key=INBOX_SYNC_SECRET (pg_cron, 8am Eastern): each store gets the day's events, and the "confirmed_events"
//    list (hr@) gets one all-stores email. Add &force=1 to send at any hour.
//  - GET ?key=…&mode=confirmed&kind=…&id=… (database trigger): a request was marked Confirmed; email its store
//    (unless &store=0) and the "confirmed_events" list (hr@).
// Public mode only ever emails fixed internal addresses, so it can't be used to send mail elsewhere.
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://tsrnpmkipdbtwyrlfbuy.supabase.co';
const SECRET_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const FROM = process.env.REPORT_FROM || 'Square Peg Connect <connect@updates.squarepegpizzeria.com>';
const APP_URL = 'https://connect.squarepegpizzeria.com';
const TEAM = ['hr@squarepegpizzeria.com', 'catering@squarepegpizzeria.com'];

// Keep in sync with src/lib/data.ts
const STORES: Record<string, { name: string; email: string; address?: string; phone?: string }> = {
  'loc-1': { name: 'Storrs', email: 'storrs@squarepegpizzeria.com', address: '9 Dog Ln, Storrs, CT 06268', phone: '(860) 454-6038' },
  'loc-2': { name: 'Vernon', email: 'vernon@squarepegpizzeria.com', address: '226 Talcottville Rd, Vernon, CT 06066', phone: '(860) 926-0088' },
  'loc-3': { name: 'Shelton', email: 'shelton@squarepegpizzeria.com', address: '320 Howe Ave, Unit 6, Shelton, CT 06484', phone: '(203) 538-5044' },
  'loc-4': { name: 'Preston', email: 'preston@squarepegpizzeria.com', address: '353 CT-165, Preston, CT 06365', phone: '(860) 319-0930' },
  'loc-5': { name: 'Glastonbury', email: 'glastonbury@squarepegpizzeria.com', address: '1001 Hebron Ave, Glastonbury, CT 06033', phone: '(860) 286-0415' },
  'loc-6': { name: 'East Hartford', email: 'ehartford@squarepegpizzeria.com', address: '130 Long Hill St, East Hartford, CT 06108', phone: '(860) 509-4221' },
  'loc-7': { name: 'Plainville', email: 'plainville@squarepegpizzeria.com', address: '400 New Britain Ave, Plainville, CT 06062', phone: '(860) 996-0363' },
  'loc-8': { name: 'Delray Beach', email: 'delraybeach@squarepegpizzeria.com', address: '4957 W Atlantic Ave, Delray Beach, FL 33445', phone: '(561) 566-8828' },
  'loc-9': { name: 'Berlin', email: 'berlin@squarepegpizzeria.com', address: '151 Webster Square Rd, Berlin, CT 06037', phone: '(860) 505-4072' },
  'loc-10': { name: 'Bolton', email: 'bolton@squarepegpizzeria.com', address: '270 West St, Bolton, CT 06043', phone: '(860) 791-7109' },
  'loc-11': { name: 'Food Truck', email: 'catering@squarepegpizzeria.com' },
};

type Kind = 'catering' | 'fundraiser' | 'large_reservation' | 'kids_class';
const KINDS: Record<Kind, { table: string; label: string; page: string; color: string }> = {
  catering: { table: 'catering_requests', label: 'Catering Request', page: 'catering', color: '#16a34a' },
  fundraiser: { table: 'fundraisers', label: 'Tuesday Fundraiser Request', page: 'tuesday-fundraisers', color: '#db2777' },
  large_reservation: { table: 'large_reservations', label: 'Large Reservation Request', page: 'large-reservations', color: '#2563eb' },
  kids_class: { table: 'kids_classes', label: 'Private Pizza Making Class Request', page: 'kids-classes', color: '#ca8a04' },
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const longDate = (v: unknown) => {
  const [y, m, d] = String(v ?? '').slice(0, 10).split('-').map(Number);
  return y ? new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '';
};
const time12 = (t?: string | null) => {
  if (!t) return '';
  const [h, mi] = String(t).split(':').map(Number);
  if (Number.isNaN(h)) return String(t);
  return `${((h + 11) % 12) + 1}:${String(mi || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const money = (n: unknown) => { const v = Number(n); return v ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''; };

function render(kind: Kind, r: any, mode: 'new' | 'store' | 'confirmed') {
  const k = KINDS[kind];
  const store = STORES[r.location];
  const org = r.company || r.organization;
  const time = kind === 'catering' ? time12(r.pickup_time) : [time12(r.time_start), time12(r.time_finish)].filter(Boolean).join(' – ');
  const files: any[] = Array.isArray(r.attachments) ? r.attachments : [];
  const row = (label: string, value: unknown) => (value || value === 0) && value !== ''
    ? `<tr><td style="padding:5px 12px 5px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${label}</td><td style="padding:5px 0;font-weight:bold">${esc(value)}</td></tr>` : '';
  const heading = mode === 'new' ? `New ${k.label}` : mode === 'confirmed' ? `✅ ${k.label.replace(/ Request$/, '')} confirmed` : `${k.label.replace(/ Request$/, '')} details`;
  const intro = mode === 'confirmed'
    ? `This ${({ catering: 'catering order', fundraiser: 'Tuesday fundraiser', large_reservation: 'large reservation', kids_class: 'private pizza making class' } as Record<Kind, string>)[kind]} at <b>${esc(store?.name || 'an unassigned store')}</b> was just marked <b>Confirmed</b>. Please add it to your schedule.`
    : mode === 'new'
    ? `A new request came in for <b>${esc(store?.name || 'an unassigned store')}</b> and was added to Connect as <b>${esc(r.status || 'Requested')}</b>.`
    : `Here are the details for this ${({ catering: 'catering order', fundraiser: 'Tuesday fundraiser', large_reservation: 'large reservation', kids_class: 'private pizza making class' } as Record<Kind, string>)[kind]} at <b>${esc(store?.name || '')}</b>.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111827;line-height:1.5">
    <div style="text-align:center;margin-bottom:16px"><img src="${APP_URL}/square-peg-logo.png" alt="Square Peg Pizzeria" style="max-height:70px" /></div>
    <div style="height:4px;background:${k.color};border-radius:2px;margin:0 0 14px"></div>
    <h2 style="margin:0 0 6px">${esc(heading)}</h2>
    <p style="margin:0 0 14px;color:#374151">${intro}</p>
    <table style="width:100%;border-collapse:collapse;background:#f9fafb;border-radius:8px;padding:12px;font-size:14px">
      ${row('Store', store?.name)}
      ${row('Event type', r.event_type)}
      ${row('Date', longDate(r.event_date))}
      ${row(kind === 'catering' ? 'Pickup / ready time' : 'Time', time)}
      ${row(kind === 'kids_class' ? 'Number of guests' : 'Guests', r.guest_count)}
      ${row('Order preference', r.order_preference)}
      ${row('Name', r.name)}
      ${row(kind === 'catering' ? 'Company / event' : 'Organization', org)}
      ${row('Email', r.email)}
      ${row('Phone', r.phone)}
      ${row('Address', kind === 'fundraiser' ? r.address : '')}
      ${row('Check payable to', kind === 'fundraiser' ? r.payable_to : '')}
      ${r.requires_room ? row('Private room needed', 'Yes') : ''}
      ${r.paid_by_invoice ? row('Payment', 'Paid by invoice') : ''}
      ${row('Deposit', money(r.deposit_amount) ? `${money(r.deposit_amount)}${r.deposit_paid ? ' (paid)' : ' (not paid yet)'}` : '')}
      ${row('Quote total', kind === 'catering' ? money(r.quote_total) : '')}
      ${row('Heard about us', r.heard_about_us)}
      ${row('Source', r.lead_source)}
    </table>
    ${r.notes ? `<h4 style="margin:16px 0 4px">Notes</h4><div style="border-left:4px solid #ddd;padding:8px 12px;white-space:pre-wrap">${esc(r.notes)}</div>` : ''}
    ${files.length ? `<h4 style="margin:16px 0 4px">Attachments (${files.length})</h4>${files.map((f) => `<div><a href="${esc(f.url)}">${esc(f.name)}</a></div>`).join('')}
      <div style="font-size:12px;color:#6b7280;margin-top:4px">The files are also attached to this email.</div>` : ''}
    <p style="margin:20px 0 0"><a href="${APP_URL}/${k.page}" style="background:#1f2937;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;font-weight:bold">Open in Connect</a></p>
  </div>`;
  const what = org || r.name || 'Request';
  const subject = mode === 'confirmed'
    ? `Confirmed ${k.label.replace(/ Request$/, '')}: ${what} · ${store?.name || 'No store'} · ${longDate(r.event_date)}${time ? ` · ${time}` : ''}`
    : mode === 'new'
    ? `New ${k.label.replace(/ Request$/, '')} request: ${what} · ${store?.name || 'No store'} · ${longDate(r.event_date)}`
    : `${k.label.replace(/ Request$/, '')}: ${what} · ${longDate(r.event_date)}${time ? ` · ${time}` : ''}`;
  // Attach files (Resend downloads them from their links). Keep it under email size limits.
  let total = 0;
  const attachments = files.filter((f) => { total += Number(f.size) || 0; return f.url && total <= 25 * 1024 * 1024; })
    .map((f) => ({ filename: String(f.name || 'file'), path: String(f.url) }));
  return { subject, html, attachments };
}

const REPLY_TO = 'catering@squarepegpizzeria.com';
// Guests see the restaurant's name as the sender (same sending address).
const GUEST_FROM = `Square Peg Pizzeria <${(FROM.match(/<([^>]+)>/) || [])[1] || FROM}>`;
const NOUN: Record<Kind, string> = { catering: 'catering order', fundraiser: 'Tuesday fundraiser', large_reservation: 'large group reservation', kids_class: 'private pizza making class' };

function renderGuest(kind: Kind, r: any) {
  const store = STORES[r.location];
  const org = r.company || r.organization;
  const isCatering = kind === 'catering';
  const delivery = isCatering && /deliver/i.test(String(r.order_preference || ''));
  const time = isCatering ? time12(r.pickup_time) : [time12(r.time_start), time12(r.time_finish)].filter(Boolean).join(' – ');
  const maps = store?.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`Square Peg Pizzeria ${store.address}`)}` : '';
  const row = (label: string, value: unknown) => (value || value === 0) && value !== ''
    ? `<tr><td style="padding:5px 12px 5px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${label}</td><td style="padding:5px 0;font-weight:bold">${esc(value)}</td></tr>` : '';
  const first = String(r.name || '').trim().split(/\s+/)[0];
  const deposit = money(r.deposit_amount);
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111827;line-height:1.5">
    <div style="text-align:center;margin-bottom:16px"><img src="${APP_URL}/square-peg-logo.png" alt="Square Peg Pizzeria" style="max-height:80px" />
      <div><a href="https://squarepegpizzeria.com" style="color:#666;text-decoration:none;font-size:14px">squarepegpizzeria.com</a></div></div>
    <h2 style="margin:0 0 10px;color:#111">Your ${esc(NOUN[kind])} is confirmed!</h2>
    <p style="margin:0 0 12px">Hi ${esc(first || 'there')},</p>
    <p style="margin:0 0 16px">Thanks for choosing Square Peg Pizzeria. Here are the details we have for your ${esc(NOUN[kind])}${org ? ` for <b>${esc(org)}</b>` : ''}. Please look them over and let us know if anything needs to change.</p>
    <div style="background:#f9f9f9;padding:15px;border-radius:8px;margin:0 0 18px">
      <h3 style="margin:0 0 8px;color:#AD1A0D">Details</h3>
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        ${row('Date', longDate(r.event_date))}
        ${row(isCatering ? (delivery ? 'Delivery time' : 'Pickup time') : 'Time', time)}
        ${row(isCatering ? 'Order' : '', isCatering ? r.order_preference : '')}
        ${row('Event', r.event_type)}
        ${row(kind === 'kids_class' ? 'Number of guests' : 'Guests', r.guest_count)}
        ${r.requires_room ? row('Private room', 'Requested') : ''}
        ${row('Order total', isCatering ? money(r.quote_total) : '')}
        ${row('Deposit', deposit ? `${deposit}${r.deposit_paid ? ' (received, thank you)' : ' (due)'}` : '')}
      </table>
    </div>
    ${store?.address ? `<div style="background:#f9f9f9;padding:15px;border-radius:8px;margin:0 0 18px">
      <h3 style="margin:0 0 8px;color:#AD1A0D">${delivery ? 'Your store' : 'Where'}</h3>
      <div style="font-weight:bold">Square Peg Pizzeria${store.address ? ` – ${esc(store.name)}` : ''}</div>
      ${store.address ? `<div>${esc(store.address)}</div>` : ''}
      ${store.phone ? `<div>${esc(store.phone)}</div>` : ''}
      ${maps ? `<div style="margin-top:6px"><a href="${maps}" style="color:#AD1A0D">Get directions</a></div>` : ''}
    </div>` : ''}
    <p style="margin:0 0 8px">Questions or changes? Just reply to this email${store?.phone ? ` or call the store at ${esc(store.phone)}` : ''}.</p>
    <p style="margin:16px 0 0">See you soon!<br/><b>The Square Peg Pizzeria team</b></p>
  </div>`;
  const subject = `Confirmed: your ${NOUN[kind]} at Square Peg${store?.address ? ` ${store.name}` : ''} · ${longDate(r.event_date)}${time ? ` · ${time}` : ''}`;
  return { subject, html, attachments: [] as { filename: string; path: string }[] };
}

async function send(to: string[], replyTo: string | undefined, msg: ReturnType<typeof render>, from = FROM) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from, to: Array.from(new Set(to.map((e) => e.toLowerCase()))), subject: msg.subject, html: msg.html,
      ...(msg.attachments.length ? { attachments: msg.attachments } : {}), ...(replyTo ? { reply_to: replyTo } : {}),
    }),
  });
  if (!res.ok) console.error('Resend error', res.status, await res.text().catch(() => ''));
  return res.ok;
}

export async function POST(request: Request): Promise<Response> {
  if (!SECRET_KEY || !RESEND_API_KEY) return json(500, { error: 'Email is not configured on the server.' });
  let body: { mode?: string; kind?: string; id?: string | number; email?: string; to?: string; date?: string; store?: string };
  try { body = await request.json(); } catch { return json(400, { error: 'Bad request.' }); }
  if (body.mode === 'daily_test') return dailyTest(request, body);
  if (body.mode === 'lto') return ltoInvite(request, body);
  const kind = body.kind as Kind;
  if (!KINDS[kind]) return json(400, { error: 'Unknown request type.' });
  const table = KINDS[kind].table;
  const admin = createClient(SUPABASE_URL, SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

  if (body.mode === 'store' || body.mode === 'guest') {
    const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(401, { error: 'Not signed in.' });
    const { data: caller } = await admin.auth.getUser(token);
    const me = caller?.user?.email?.toLowerCase();
    if (!me) return json(401, { error: 'Session expired. Sign in again.' });
    const { data: profiles } = await admin.from('employee_profiles').select('email,status');
    if (!(profiles || []).some((p: any) => (p.email || '').trim().toLowerCase() === me && p.status !== 'disabled'))
      return json(403, { error: 'Not on the team list.' });
    const { data: r, error } = await admin.from(table).select('*').eq('id', body.id as any).maybeSingle();
    if (error) return json(500, { error: error.message });
    if (!r) return json(404, { error: 'Request not found.' });
    const store = STORES[r.location];
    if (body.mode === 'guest') {
      const to = String(r.email || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return json(400, { error: 'This request has no guest email address.' });
      const ok = await send([to], REPLY_TO, renderGuest(kind, r), GUEST_FROM);
      if (!ok) return json(502, { error: 'Email service error.' });
      await admin.from(table).update({ guest_emailed_at: new Date().toISOString() }).eq('id', r.id).then(() => {}, () => {});
      return json(200, { ok: true, to });
    }
    if (!store) return json(400, { error: 'This request has no store assigned yet.' });
    const ok = await send([store.email], r.email || undefined, render(kind, r, 'store'));
    return ok ? json(200, { ok: true, to: store.email, store: store.name }) : json(502, { error: 'Email service error.' });
  }

  // mode "new": a public form just saved a request.
  const email = String(body.email || '').trim().slice(0, 200);
  if (!email) return json(400, { error: 'Missing email.' });
  const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const { data: rows, error } = await admin.from(table).select('*')
    .ilike('email', email.replace(/[%_\\]/g, (m) => `\\${m}`)).is('alert_sent_at', null).gte('created_at', since)
    .order('created_at', { ascending: false }).limit(1);
  if (error) return json(500, { error: error.message });
  const r = rows?.[0];
  if (!r) return json(200, { ok: true, skipped: 'no recent request' });
  const { data: claimed } = await admin.from(table).update({ alert_sent_at: new Date().toISOString() }).eq('id', r.id).is('alert_sent_at', null).select('id');
  if (!claimed?.length) return json(200, { ok: true, skipped: 'already sent' });
  const store = STORES[r.location];
  const ok = await send([...TEAM, ...(store ? [store.email] : [])], r.email || undefined, render(kind, r, 'new'));
  if (!ok) {
    await admin.from(table).update({ alert_sent_at: null }).eq('id', r.id);
    return json(502, { error: 'Email service error.' });
  }
  return json(200, { ok: true });
}

// ---------- Morning-of reminders (GET, called by pg_cron at 12:00 and 13:00 UTC; only sends at 8am Eastern) ----------
const TZ = 'America/New_York';
const nyParts = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};
const nyClock = (iso: string) => { // a timestamp shown as Eastern wall-clock time
  const d = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: time12(`${p.hour}:${p.minute}`) };
};
/** Does a (possibly repeating) entertainment event happen on `day` (yyyy-mm-dd, Eastern)? */
function entertainmentOn(row: any, day: string): string | null {
  if (!row.start_date) return null;
  const first = nyClock(row.start_date);
  if (first.date === day) return first.time;
  if (!row.is_recurring || day < first.date) return null;
  const end = !row.no_end_date && row.recurrence_end_date ? String(row.recurrence_end_date).slice(0, 10) : '9999-12-31';
  if (day > end) return null;
  const a = new Date(`${first.date}T12:00:00Z`), b = new Date(`${day}T12:00:00Z`);
  if (row.recurrence_pattern === 'weekly') return Math.round((b.getTime() - a.getTime()) / 86400000) % 7 === 0 ? first.time : null;
  if (row.recurrence_pattern === 'monthly') return a.getUTCDate() === b.getUTCDate() ? first.time : null;
  return null;
}

type Item = { sort: string; color: string; label: string; title: string; time?: string; lines: [string, unknown][]; notes?: string };
const admin0 = () => createClient(SUPABASE_URL, SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const isEmail = (e: unknown): e is string => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

/** The "confirmed_events" list (Reports → Event emails). Defaults to hr@ if it was never set. */
async function hqRecipients(admin: any): Promise<string[]> {
  const { data } = await admin.from('notification_settings').select('recipients').eq('key', 'confirmed_events').maybeSingle();
  const list = ((data?.recipients as string[] | undefined) ?? ['hr@squarepegpizzeria.com']).filter(isEmail).map((e) => e.trim().toLowerCase());
  return Array.from(new Set(list));
}

/** Everything confirmed/happening on `day` (yyyy-mm-dd, Eastern), grouped by store. */
async function buildDay(admin: any, day: string) {
  const [cat, fun, lr, kc, se, ent, mk] = await Promise.all([
    admin.from('catering_requests').select('*').eq('event_date', day).eq('status', 'Confirmed'),
    admin.from('fundraisers').select('*').is('deleted_at', null).eq('event_date', day).eq('status', 'Confirmed'),
    admin.from('large_reservations').select('*').is('deleted_at', null).eq('event_date', day).eq('status', 'Confirmed'),
    admin.from('kids_classes').select('*').is('deleted_at', null).eq('event_date', day).eq('status', 'Confirmed'),
    admin.from('store_events').select('*').is('deleted_at', null).eq('event_date', day),
    admin.from('events').select('*'),
    admin.from('marketing_campaigns').select('*').is('archived_at', null).eq('show_on_calendar', true),
  ]);
  const byStore: Record<string, Item[]> = {};
  const add = (loc: string | null | undefined, it: Item) => { if (loc && STORES[loc]) (byStore[loc] ||= []).push(it); };
  const t24 = (t?: string | null) => (t ? String(t).slice(0, 5) : '99:99');
  const contact = (r: any): [string, unknown][] => [['Contact', [r.name, r.phone].filter(Boolean).join(' · ')], ['Email', r.email]];

  for (const r of cat.data || []) add(r.location, { sort: t24(r.pickup_time), color: KINDS.catering.color, label: 'Catering',
    title: r.company || r.name, time: time12(r.pickup_time) ? `${/deliver/i.test(r.order_preference || '') ? 'Delivery' : 'Pickup'} ${time12(r.pickup_time)}` : '',
    lines: [['Order', r.order_preference], ['Event', r.event_type], ['Guests', r.guest_count], ['Total', money(r.quote_total)], ...contact(r)], notes: r.notes });
  for (const r of fun.data || []) add(r.location, { sort: t24(r.time_start || '16:00'), color: KINDS.fundraiser.color, label: 'Tuesday Fundraiser',
    title: r.organization || r.name, time: [time12(r.time_start), time12(r.time_finish)].filter(Boolean).join(' – ') || '4:00 PM – Close',
    lines: [['What to do', 'Guests mention the organization when they order; ring their dine-in and takeout food sales for the 20% donation.'], ...contact(r)], notes: r.notes });
  for (const r of lr.data || []) add(r.location, { sort: t24(r.time_start), color: KINDS.large_reservation.color, label: 'Large Reservation',
    title: r.organization || r.name, time: [time12(r.time_start), time12(r.time_finish)].filter(Boolean).join(' – '),
    lines: [['Guests', r.guest_count], ['Event', r.event_type], ['Private room', r.requires_room ? 'Yes' : ''], ['Order', r.order_preference], ...contact(r)], notes: r.notes });
  for (const r of kc.data || []) add(r.location, { sort: t24(r.time_start), color: KINDS.kids_class.color, label: 'Pizza Making Class',
    title: r.organization || r.name, time: [time12(r.time_start), time12(r.time_finish)].filter(Boolean).join(' – '),
    lines: [['Guests', r.guest_count], ['Event', r.event_type], ['Private room', r.requires_room ? 'Yes' : ''], ...contact(r)], notes: r.notes });
  for (const r of se.data || []) if (!/cancel/i.test(r.status || '')) add(r.location, { sort: '99:98', color: '#7c3aed', label: 'Store Event',
    title: r.organization || r.name, lines: [['Status', r.status], ...contact(r)], notes: r.notes });
  for (const r of ent.data || []) { const t = entertainmentOn(r, day); if (t) add(r.location_id, { sort: '98:00', color: '#0891b2', label: 'Entertainment', title: r.title, time: t, lines: [], notes: r.details }); }
  const globals: string[] = [];
  for (const r of mk.data || []) {
    if (!r.target_date) continue;
    const start = String(r.target_date).slice(0, 10), end = r.end_date ? String(r.end_date).slice(0, 10) : start;
    const extra = (Array.isArray(r.event_dates) ? r.event_dates : []).map((d: string) => String(d).slice(0, 10));
    if (!((day >= start && day <= end) || extra.includes(day))) continue;
    if (r.location_id) add(r.location_id, { sort: '99:99', color: '#ea580c', label: 'Store Promotion', title: r.title, lines: [], notes: r.description });
    else globals.push(r.title);
  }
  for (const items of Object.values(byStore)) items.sort((a, b) => a.sort.localeCompare(b.sort));
  return { byStore, globals };
}

const cardsHtml = (items: Item[]) => items.map((it) => `<div style="border:1px solid #e5e7eb;border-left:5px solid ${it.color};border-radius:8px;padding:12px 14px;margin:0 0 12px">
    <div style="font-size:12px;font-weight:bold;color:${it.color};text-transform:uppercase;letter-spacing:.04em">${esc(it.label)}</div>
    <div style="font-size:17px;font-weight:bold;margin:2px 0">${esc(it.title)}${it.time ? ` <span style="font-weight:normal;color:#374151">· ${esc(it.time)}</span>` : ''}</div>
    ${it.lines.length ? `<table style="border-collapse:collapse;font-size:14px">${it.lines.filter(([, v]) => v || v === 0).map(([k, v]) =>
      `<tr><td style="padding:2px 10px 2px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:2px 0">${esc(v)}</td></tr>`).join('')}</table>` : ''}
    ${it.notes ? `<div style="margin-top:6px;font-size:14px;border-left:3px solid #ddd;padding:4px 10px;white-space:pre-wrap">${esc(it.notes)}</div>` : ''}
  </div>`).join('');
const shell = (inner: string) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#111827;line-height:1.5">
  <div style="text-align:center;margin-bottom:16px"><img src="${APP_URL}/square-peg-logo.png" alt="Square Peg Pizzeria" style="max-height:70px" /></div>
  ${inner}
  <p style="margin:16px 0 0"><a href="${APP_URL}/master-calendar" style="background:#1f2937;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;font-weight:bold">Open the calendar</a></p>
  <p style="font-size:12px;color:#6b7280;margin:14px 0 0">Something wrong or missing? Reply to this email and it goes to the catering team.</p>
</div>`;
const countLabel = (n: number) => `${n} event${n === 1 ? '' : 's'}`;
const kindsIn = (items: Item[]) => items.map((i) => i.label).filter((v, i, a) => a.indexOf(v) === i).join(', ');

function storeDailyEmail(loc: string, items: Item[], globals: string[], day: string) {
  const store = STORES[loc];
  const html = shell(`<h2 style="margin:0 0 4px">Today at ${esc(store.name)}</h2>
    <div style="color:#6b7280;margin:0 0 16px">${esc(longDate(day))} · ${countLabel(items.length)}</div>
    ${cardsHtml(items)}
    ${globals.length ? `<div style="font-size:14px;color:#374151;margin:4px 0 12px"><b>Also running at all stores:</b> ${globals.map(esc).join(', ')}</div>` : ''}`);
  return { subject: `Today at ${store.name}: ${kindsIn(items)} · ${longDate(day)}`, html, attachments: [] };
}

function allStoresDailyEmail(byStore: Record<string, Item[]>, globals: string[], day: string) {
  const order = Object.keys(STORES).filter((id) => byStore[id]?.length);
  const total = order.reduce((n, id) => n + byStore[id].length, 0);
  const html = shell(`<h2 style="margin:0 0 4px">Today at all stores</h2>
    <div style="color:#6b7280;margin:0 0 16px">${esc(longDate(day))} · ${countLabel(total)} at ${order.length} store${order.length === 1 ? '' : 's'}</div>
    ${order.length ? `<table style="width:100%;border-collapse:collapse;font-size:14px;margin:0 0 18px">${order.map((id) =>
      `<tr><td style="padding:4px 0;font-weight:bold">${esc(STORES[id].name)}</td><td style="padding:4px 0;color:#374151">${esc(kindsIn(byStore[id]))}</td><td style="padding:4px 0;text-align:right">${byStore[id].length}</td></tr>`).join('')}</table>`
      : '<p style="color:#6b7280">No confirmed events at any store today.</p>'}
    ${order.map((id) => `<h3 style="margin:18px 0 8px;padding-top:10px;border-top:2px solid #e5e7eb">${esc(STORES[id].name)}</h3>${cardsHtml(byStore[id])}`).join('')}
    ${globals.length ? `<div style="font-size:14px;color:#374151;margin:12px 0"><b>Running at all stores:</b> ${globals.map(esc).join(', ')}</div>` : ''}`);
  return { subject: `Today at all stores: ${countLabel(total)} · ${longDate(day)}`, html, attachments: [] };
}

/** 8am run: each store with something on gets its own email; the confirmed_events list (hr@) gets the all-stores one. */
async function sendDaily(admin: any, day: string, opts: { to?: string; store?: string; allStores?: boolean; stores?: boolean } = {}) {
  const { byStore, globals } = await buildDay(admin, day);
  const results: any[] = [];
  if (opts.stores !== false) {
    for (const [loc, items] of Object.entries(byStore)) {
      if (opts.store && loc !== opts.store) continue;
      const ok = await send([opts.to || STORES[loc].email], REPLY_TO, storeDailyEmail(loc, items, globals, day));
      results.push({ to: opts.to || STORES[loc].email, store: STORES[loc].name, events: items.length, sent: ok });
    }
  }
  if (opts.allStores !== false) {
    const to = opts.to ? [opts.to] : await hqRecipients(admin);
    const total = Object.values(byStore).reduce((n, a) => n + a.length, 0);
    // The daily all-stores email still goes out when there's nothing on, so hr@ knows it ran (tests always send).
    if (to.length) {
      const ok = await send(to, REPLY_TO, allStoresDailyEmail(byStore, globals, day));
      results.push({ to: to.join(', '), store: 'All stores', events: total, sent: ok });
    }
  }
  return results;
}

/** A request was marked Confirmed (called by the database trigger). */
async function sendConfirmed(admin: any, kind: Kind, id: string, toStore: boolean) {
  const { data: r } = await admin.from(KINDS[kind].table).select('*').eq('id', id).maybeSingle();
  if (!r) return { error: 'Request not found.' };
  if (r.status !== 'Confirmed') return { skipped: 'no longer confirmed' };
  const store = STORES[r.location];
  const to = [...(toStore && store ? [store.email] : []), ...(await hqRecipients(admin))];
  if (!to.length) return { skipped: 'no recipients' };
  const ok = await send(to, r.email || undefined, render(kind, r, 'confirmed'));
  return { ok, to };
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const key = url.searchParams.get('key') || '';
  const auth = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const okKey = (process.env.INBOX_SYNC_SECRET && key === process.env.INBOX_SYNC_SECRET) || (process.env.CRON_SECRET && auth === process.env.CRON_SECRET);
  if (!okKey) return json(401, { error: 'Not allowed.' });
  if (!SECRET_KEY || !RESEND_API_KEY) return json(500, { error: 'Email is not configured on the server.' });
  const admin = admin0();

  if (url.searchParams.get('mode') === 'confirmed') {
    const kind = url.searchParams.get('kind') as Kind;
    if (!KINDS[kind]) return json(400, { error: 'Unknown request type.' });
    return json(200, await sendConfirmed(admin, kind, String(url.searchParams.get('id') || ''), url.searchParams.get('store') !== '0'));
  }

  const now = nyParts(new Date());
  const force = url.searchParams.get('force') === '1';
  if (!force && now.hour !== 8) return json(200, { ok: true, skipped: `It is ${now.hour}:00 in Connecticut; reminders go at 8am.` });
  const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date')! : now.date;
  // Only once per day, even though the job runs at both 12:00 and 13:00 UTC.
  if (!force) {
    const { data: last } = await admin.from('notification_settings').select('recipients').eq('key', 'daily_events_last_day').maybeSingle();
    if ((last?.recipients || [])[0] === day) return json(200, { ok: true, skipped: 'already sent today' });
    await admin.from('notification_settings').upsert({ key: 'daily_events_last_day', recipients: [day], updated_at: new Date().toISOString() });
  }
  const testTo = (url.searchParams.get('to') || '').trim();
  const results = await sendDaily(admin, day, { to: isEmail(testTo) ? testTo : undefined, store: url.searchParams.get('store') || undefined });
  // Fundraiser promo reminders (3 weeks, 1 week and the day before) go out with the same 8am run.
  const reminders = isEmail(testTo) ? [] : await sendFundraiserReminders(admin, day).catch((e) => [{ error: (e as Error).message }]);
  return json(200, { ok: true, day, sent: results, fundraiserReminders: reminders });
}

/** Admin test from Reports → Event emails: send the daily email(s) for a date to one address. */
async function dailyTest(request: Request, body: { to?: string; date?: string; store?: string }) {
  const reminderStep = /^promo_(r21|r7|r1)$/.exec(String(body.store || ''))?.[1] as PromoStep | undefined;
  if (!SECRET_KEY || !RESEND_API_KEY) return json(500, { error: 'Email is not configured on the server.' });
  const admin = admin0();
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: caller } = token ? await admin.auth.getUser(token) : { data: null as any };
  const me = caller?.user?.email?.toLowerCase();
  if (!me) return json(401, { error: 'Not signed in.' });
  const { data: profile } = await admin.from('employee_profiles').select('role,status').ilike('email', me).maybeSingle();
  if (!profile || profile.role !== 'admin' || profile.status === 'disabled') return json(403, { error: 'Only admins can send test emails.' });
  const to = String(body.to || '').trim();
  if (!isEmail(to)) return json(400, { error: 'Enter a valid email address.' });
  const day = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date! : nyParts(new Date()).date;
  const store = body.store && body.store !== 'all' ? body.store : undefined;
  if (reminderStep) {
    // Preview a fundraiser reminder using the next confirmed fundraiser (or a sample if there isn't one).
    const { data: next } = await admin.from('fundraisers').select('*').is('deleted_at', null).eq('status', 'Confirmed')
      .gte('event_date', nyParts(new Date()).date).order('event_date').limit(1);
    const f = next?.[0] || { name: 'Sample Contact', organization: 'Sample Booster Club', event_date: addDaysYmd(nyParts(new Date()).date, 21), location: 'loc-5' };
    const ok = await send([to], REPLY_TO, renderPromoReminder(reminderStep, f), CARLA_FROM);
    return json(200, { ok, day, sent: [{ to, store: `Fundraiser reminder (${PROMO_LABEL[reminderStep]}) for ${f.organization || f.name}`, events: 1, sent: ok }] });
  }
  const results = await sendDaily(admin, day, store ? { to, store, allStores: false } : { to, stores: false });
  if (!results.length) return json(200, { ok: true, day, sent: [], note: 'That store has nothing on that day, so no store email would go out.' });
  return json(200, { ok: true, day, sent: results });
}

// ---------- LTO Menu: "we picked your creation, come try it on us" ----------
async function ltoInvite(request: Request, body: { id?: string | number }) {
  if (!SECRET_KEY || !RESEND_API_KEY) return json(500, { error: 'Email is not configured on the server.' });
  const admin = admin0();
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: caller } = token ? await admin.auth.getUser(token) : { data: null as any };
  const me = caller?.user?.email?.toLowerCase();
  if (!me) return json(401, { error: 'Not signed in.' });
  const { data: profiles } = await admin.from('employee_profiles').select('email,status');
  if (!(profiles || []).some((p: any) => (p.email || '').trim().toLowerCase() === me && p.status !== 'disabled'))
    return json(403, { error: 'Not on the team list.' });
  const { data: e, error } = await admin.from('lto_entries').select('*').eq('id', body.id as any).maybeSingle();
  if (error) return json(500, { error: error.message });
  if (!e) return json(404, { error: 'Entry not found.' });
  if (!isEmail(e.email)) return json(400, { error: 'This person has no email address.' });
  if (!e.item_name) return json(400, { error: 'Add the menu item name first.' });

  const month = String(e.month).slice(0, 10);
  const [y, m] = month.split('-').map(Number);
  const until = String(e.valid_until || new Date(Date.UTC(y, m, 0)).toISOString()).slice(0, 10);
  const monthLabel = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const dShort = (v: string) => { const [a, b, c] = v.split('-').map(Number); return new Date(Date.UTC(a, b - 1, c)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }); };
  const range = `${dShort(month)} – ${dShort(until)}`;
  const store = STORES[e.location];
  const first = String(e.name || '').trim().split(/\s+/)[0] || 'there';
  const maps = store?.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`Square Peg Pizzeria ${store.address}`)}` : '';
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111827;line-height:1.6">
    <div style="text-align:center;margin-bottom:16px"><img src="${APP_URL}/square-peg-logo.png" alt="Square Peg Pizzeria" style="max-height:80px" />
      <div><a href="https://squarepegpizzeria.com" style="color:#666;text-decoration:none;font-size:14px">squarepegpizzeria.com</a></div></div>
    <h2 style="margin:0 0 12px;color:#111">Your creation made the menu!</h2>
    <p style="margin:0 0 12px">Hi ${esc(first)},</p>
    <p style="margin:0 0 16px">Great news: we picked your creation for our <b>${esc(monthLabel)}</b> limited-time menu. Thank you for dreaming it up!</p>
    <div style="background:#fff7ed;border:2px solid #AD1A0D;border-radius:10px;padding:16px 18px;margin:0 0 18px;text-align:center">
      <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#AD1A0D;font-weight:bold">On the menu ${esc(range)}</div>
      <div style="font-size:24px;font-weight:bold;margin:6px 0">${esc(e.item_name)}</div>
      ${e.item_description ? `<div style="color:#374151">${esc(e.item_description)}</div>` : ''}
    </div>
    <p style="margin:0 0 12px">We'd love for you to come try it <b>on us</b>. Stop in any time through <b>${esc(dShort(until))}</b> and just give them your name when you order.</p>
    ${store?.address ? `<div style="background:#f9f9f9;padding:14px 16px;border-radius:8px;margin:0 0 16px">
      <div style="font-weight:bold">Square Peg Pizzeria – ${esc(store.name)}</div>
      <div>${esc(store.address)}</div>${store.phone ? `<div>${esc(store.phone)}</div>` : ''}
      ${maps ? `<div style="margin-top:4px"><a href="${maps}" style="color:#AD1A0D">Get directions</a></div>` : ''}
    </div>` : ''}
    <p style="margin:0 0 8px">Bring a friend and tell them it was your idea. 😉</p>
    <p style="margin:16px 0 0">See you soon!<br/><b>The Square Peg Pizzeria team</b></p>
  </div>`;
  const ok = await send([e.email.trim()], REPLY_TO, { subject: `Your creation made our ${monthLabel} menu – come try it on us!`, html, attachments: [] }, GUEST_FROM);
  if (!ok) return json(502, { error: 'Email service error.' });
  await admin.from('lto_entries').update({ emailed_at: new Date().toISOString(), picked: true }).eq('id', e.id);

  // Heads-up to their favorite store: who won, what they get, and how to mark it redeemed in Connect.
  let storeTo = '';
  if (store?.email && e.location !== 'loc-11') {
    const link = `${APP_URL}/lto-menu?month=${month.slice(0, 7)}`;
    const step = (n: number, t: string) => `<tr><td style="vertical-align:top;padding:4px 10px 4px 0"><span style="display:inline-block;width:22px;height:22px;border-radius:11px;background:#AD1A0D;color:#fff;text-align:center;font-weight:bold;font-size:13px;line-height:22px">${n}</span></td><td style="padding:4px 0">${t}</td></tr>`;
    const storeHtml = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111827;line-height:1.5">
      <div style="text-align:center;margin-bottom:16px"><img src="${APP_URL}/square-peg-logo.png" alt="Square Peg Pizzeria" style="max-height:70px" /></div>
      <h2 style="margin:0 0 8px">LTO winner coming to ${esc(store.name)}</h2>
      <p style="margin:0 0 14px">Heads up: <b>${esc(e.name)}</b> designed our <b>${esc(monthLabel)}</b> LTO menu item, and ${esc(store.name)} is their favorite store. We've invited them to come in and try it <b>on us</b> any time through <b>${esc(dShort(until))}</b>.</p>
      <table style="width:100%;border-collapse:collapse;background:#f9fafb;border-radius:8px;font-size:14px;margin:0 0 16px">
        <tr><td style="padding:6px 12px;color:#6b7280;width:130px">Guest</td><td style="padding:6px 12px;font-weight:bold">${esc(e.name)}</td></tr>
        ${e.phone ? `<tr><td style="padding:6px 12px;color:#6b7280">Phone</td><td style="padding:6px 12px">${esc(e.phone)}</td></tr>` : ''}
        <tr><td style="padding:6px 12px;color:#6b7280">Free item</td><td style="padding:6px 12px;font-weight:bold">${esc(e.item_name)}</td></tr>
        <tr><td style="padding:6px 12px;color:#6b7280">Good through</td><td style="padding:6px 12px">${esc(dShort(until))}</td></tr>
      </table>
      <p style="margin:0 0 6px">They'll give their name when they order. Ring up their <b>${esc(e.item_name)}</b> at no charge.</p>
      <h3 style="margin:20px 0 6px">When they come in, mark it redeemed in Connect</h3>
      <table style="border-collapse:collapse;font-size:14px">
        ${step(1, `Open <a href="${link}" style="color:#AD1A0D">connect.squarepegpizzeria.com/lto-menu</a> and sign in with your store login.`)}
        ${step(2, `Click <b>LTO Menu</b> in the left-hand menu (the link above takes you straight there). Make sure the month at the top says <b>${esc(monthLabel)}</b>.`)}
        ${step(3, `Find <b>${esc(e.name)}</b> in the list.`)}
        ${step(4, `Click the <b>Mark redeemed</b> button on their card. It turns green and shows today's date.`)}
        ${step(5, `Clicked it by mistake? Click <b>Undo redeemed</b> on the same card.`)}
      </table>
      <p style="margin:18px 0 0"><a href="${link}" style="background:#1f2937;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;font-weight:bold">Open LTO Menu in Connect</a></p>
      <p style="font-size:12px;color:#6b7280;margin:14px 0 0">Questions? Reply to this email and it goes to the catering team.</p>
    </div>`;
    if (await send([store.email], REPLY_TO, { subject: `LTO winner coming in: ${e.name} · ${e.item_name} · through ${dShort(until)}`, html: storeHtml, attachments: [] })) storeTo = store.email;
  }
  return json(200, { ok: true, to: e.email, store: storeTo ? store?.name : '', storeTo });
}

// ---------- Tuesday fundraiser promo reminders ----------
// After the confirmation email (with the promo pack), the organization gets three reminders to keep promoting:
// 3 weeks before, 1 week before and the day before. Each has the event details, a ready-to-post blurb and the
// promo pack link. Sent once each (fundraisers.promo_reminders_sent), only for Confirmed fundraisers.
type PromoStep = 'r21' | 'r7' | 'r1';
const PROMO_LABEL: Record<PromoStep, string> = { r21: '3 weeks before', r7: '1 week before', r1: 'day before' };
const CARLA_FROM = `Carla at Square Peg Pizzeria <${(FROM.match(/<([^>]+)>/) || [])[1] || FROM}>`;
const PROMO_PACK_URL = `${SUPABASE_URL}/storage/v1/object/public/marketing-assets/fundraisers/fundraiser-promo-pack.zip`;
const addDaysYmd = (ymd: string, n: number) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
// A few days' window for each, in case a morning run is missed; each one still only sends once.
const stepFor = (daysLeft: number): PromoStep | null => (daysLeft >= 19 && daysLeft <= 21 ? 'r21' : daysLeft >= 5 && daysLeft <= 7 ? 'r7' : daysLeft === 1 ? 'r1' : null);

function renderPromoReminder(step: PromoStep, f: any) {
  const store = STORES[f.location];
  const town = store?.name || 'Square Peg';
  const org = f.organization || f.name || 'your organization';
  const first = String(f.name || '').trim().split(/\s+/)[0] || 'there';
  const dateLong = longDate(f.event_date);
  const dateShort = dateLong.replace(/, \d{4}$/, '');
  const time = [time12(f.time_start), time12(f.time_finish)].filter(Boolean).join(' – ') || '4:00 PM – Close';
  const copy: Record<PromoStep, { subject: string; heading: string; intro: string; tips: string[] }> = {
    r21: {
      subject: `3 weeks to go: let's get the word out for ${org}`,
      heading: 'Three weeks to go!',
      intro: `Your Tuesday Charity Night at Square Peg ${town} is about three weeks away (${dateShort}). The groups that raise the most start promoting now, so their supporters see it more than once.`,
      tips: ['Share the flyer and social posts from your promo pack on your page and in your group chats.', 'Add the event to your newsletter, website or calendar.', 'Ask a few board members or parents to share it too. Every share helps.'],
    },
    r7: {
      subject: `One week until ${org}'s night at Square Peg`,
      heading: 'One week to go!',
      intro: `Your Tuesday Charity Night at Square Peg ${town} is coming up on ${dateShort}. This is the week that fills the room: people decide where to eat a few days ahead.`,
      tips: ['Post again today, and once more on the weekend.', 'Send a quick email or text to your members with the details below.', 'Remind everyone: dine in or take out, and mention your organization when they order.'],
    },
    r1: {
      subject: `Tomorrow: ${org}'s night at Square Peg ${town}`,
      heading: "See you tomorrow!",
      intro: `Your Tuesday Charity Night at Square Peg ${town} is tomorrow. One last push tonight and tomorrow morning makes a real difference.`,
      tips: ['Post a "see you tomorrow" reminder tonight and a "tonight!" post tomorrow.', 'Text your group the details below.', 'Ask supporters to tell their server or whoever takes their order that they\'re with you.'],
    },
  };
  const c = copy[step];
  const html = `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333; line-height: 1.6; padding: 20px;">
    <div style="text-align: center; margin-bottom: 20px;">
      <img src="${APP_URL}/square-peg-logo.png" alt="Square Peg Pizzeria" style="max-height: 80px;" />
      <div><a href="https://squarepegpizzeria.com" style="color: #666; text-decoration: none; font-size: 14px;">squarepegpizzeria.com</a></div>
    </div>
    <h2 style="color: #111; margin: 0 0 10px;">${esc(c.heading)}</h2>
    <p>Hi ${esc(first)},</p>
    <p>${esc(c.intro)}</p>
    <div style="background-color: #f9f9f9; padding: 15px; border-radius: 8px; margin: 20px 0;">
      <h3 style="margin-top: 0; color: #AD1A0D;">Event Details</h3>
      <p style="margin: 5px 0;"><strong>Organization:</strong> ${esc(org)}</p>
      <p style="margin: 5px 0;"><strong>Date:</strong> ${esc(dateLong)}</p>
      <p style="margin: 5px 0;"><strong>Time:</strong> ${esc(time)}</p>
      <p style="margin: 5px 0;"><strong>Location:</strong> Square Peg Pizzeria - ${esc(town)}</p>
      ${store?.address ? `<p style="margin: 5px 0;">${esc(store.address)}</p>` : ''}
    </div>
    <h3 style="color: #111;">This week's to-do</h3>
    <ul style="padding-left: 20px; line-height: 1.8;">${c.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
    <h3 style="color: #111; margin-top: 24px;">Ready to paste</h3>
    <div style="border: 2px dashed #d1d5db; border-radius: 8px; padding: 16px 18px; margin: 12px 0 20px; background: #ffffff;">
      <p style="margin: 0 0 8px; font-weight: bold; font-size: 16px; color: #111;">${esc(org)} night at Square Peg Pizzeria - ${esc(dateShort)}</p>
      <p style="margin: 0 0 10px;">Join us at Square Peg in ${esc(town)} on ${esc(dateShort)}, ${esc(time)}. Eat dinner, bring friends, and 20% of what everyone spends on food comes back to us. Dine in or take out - just order directly from Square Peg (delivery apps like DoorDash don't count) and tell your server or whoever takes your order that you're with us.</p>
      <p style="margin: 0;">What to know: <a href="https://squarepegpizzeria.com/fundraiser-night/" style="color: #AD1A0D;">https://squarepegpizzeria.com/fundraiser-night/</a></p>
    </div>
    <h3 style="color: #111;">Your promo pack</h3>
    <p>The flyer and social media graphics are here anytime you need them. Fill in your details before posting. <em>(Opening this on a desktop computer works best.)</em></p>
    <p><a href="${PROMO_PACK_URL}" style="display: inline-block; background-color: #000; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">Download Promo Pack (.zip)</a></p>
    <p style="margin-top: 25px;"><strong>Questions?</strong> Just reply to this email or reach out to <a href="mailto:catering@squarepegpizzeria.com">catering@squarepegpizzeria.com</a>.</p>
    <p>We're looking forward to hosting ${esc(org)}!</p>
    <p>Carla and the Square Peg Pizzeria team</p>
  </div>`;
  return { subject: c.subject, html, attachments: [] as { filename: string; path: string }[] };
}

async function sendFundraiserReminders(admin: any, today: string) {
  const { data: rows, error } = await admin.from('fundraisers').select('*').is('deleted_at', null).eq('status', 'Confirmed')
    .gte('event_date', addDaysYmd(today, 1)).lte('event_date', addDaysYmd(today, 21));
  if (error) throw new Error(error.message);
  const out: any[] = [];
  for (const f of rows || []) {
    const step = stepFor(daysBetween(today, String(f.event_date).slice(0, 10)));
    const sent: string[] = Array.isArray(f.promo_reminders_sent) ? f.promo_reminders_sent : [];
    if (!step || sent.includes(step) || !isEmail(f.email)) continue;
    // Claim it first so a second run never sends twice.
    const { data: claimed, error: claimErr } = await admin.from('fundraisers').update({ promo_reminders_sent: [...sent, step] })
      .eq('id', f.id).select('id').maybeSingle();
    if (claimErr || !claimed) { out.push({ id: f.id, step, error: claimErr?.message || 'not claimed' }); continue; }
    const ok = await send([String(f.email).trim()], REPLY_TO, renderPromoReminder(step, f), CARLA_FROM);
    if (!ok) await admin.from('fundraisers').update({ promo_reminders_sent: sent }).eq('id', f.id);
    out.push({ org: f.organization, step, sent: ok });
  }
  return out;
}
