// Server copy of the /growth conversions, for Meta's Conversions API.
//
// The /growth pages report each conversion twice with one id: from the browser through the Meta
// pixel, and to this function, which passes it to Meta from the server. Meta counts the pair once
// (same event name and id), so a visitor whose browser blocks the pixel is still counted.
// The two conversions are "Lead" (details submitted) and "Schedule" (a time booked).
//
// Settings (Vercel > the project > Settings > Environment Variables):
//   META_CAPI_TOKEN       Required. The Conversions API access token from Meta Events Manager
//                         (the pixel > Settings > Conversions API > Generate access token).
//                         Without it this function answers 503 and sends nothing.
//   META_TEST_EVENT_CODE  Optional, for testing only. Events then also show under "Test events"
//                         in Events Manager. Meta still counts them, so remove it afterwards.
//   META_PIXEL_ID         Optional. Defaults to the pixel on the pages.
//   META_GRAPH_VERSION    Optional. Defaults to the version below.
//
// Nothing is stored here and the request is never logged. What goes to Meta: the event name, its
// id, the page address without its query string, the visitor's IP address and browser name (Meta
// requires both for website events), and Meta's own click and browser ids when the page has them.
// Contact details go only when the page sends them (SERVER_EVENTS_CONTACT in the page, off by
// default), and then only as SHA-256 hashes, which is the form Meta asks for.
//
// Anyone can call a public address, so this accepts only what the pages send: same-site POSTs,
// the two event names, small bodies, checked values. It cannot stop a script that copies a real
// request, and neither can the pixel.
import { createHash } from 'node:crypto';

const PIXEL_ID = '1961815128183247';
const GRAPH_VERSION = 'v27.0';
const EVENTS = new Set(['Lead', 'Schedule']);
const MAX_BODY = 4096;

const answer = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const text = (v, max) => (typeof v === 'string' && v.length <= max ? v.trim() : '');
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };

// Meta's rules: email trimmed and lowercased; phone as digits with the country code and no
// leading zero; names lowercased with no punctuation. Each is then hashed.
function contactHashes(contact) {
  const out = {};
  const email = text(contact.email, 200).toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) out.em = [sha256(email)];

  const typed = text(contact.mobile, 40);
  const digits = typed.replace(/\D/g, '');
  const au = digits.match(/^(?:61|0)([2-478]\d{8})$/); // Australian numbers, as the home page reads them
  const phone = au ? '61' + au[1] : typed.startsWith('+') && digits.length >= 8 ? digits : '';
  if (phone) out.ph = [sha256(phone)];

  const clean = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const [first, ...rest] = clean(text(contact.name, 200)).split(' ');
  if (first) out.fn = [sha256(first)];
  if (rest.length) out.ln = [sha256(rest.join(' '))];
  return out;
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return answer(405, { ok: false, error: 'POST only' });

    // Only the site's own pages may call this: the Origin the browser sends must be this site.
    const here = new Set([request.headers.get('x-forwarded-host'), request.headers.get('host'), hostOf(request.url)].filter(Boolean));
    if (!here.has(hostOf(request.headers.get('origin') || ''))) return answer(403, { ok: false, error: 'not from this site' });

    if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return answer(413, { ok: false, error: 'too large' });
    const raw = await request.text();
    if (raw.length > MAX_BODY) return answer(413, { ok: false, error: 'too large' });
    let body;
    try { body = JSON.parse(raw); } catch { body = null; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return answer(400, { ok: false, error: 'not JSON' });

    const name = text(body.event, 20);
    const id = text(body.id, 64);
    const pageHost = hostOf(text(body.url, 500));
    const agent = text(request.headers.get('user-agent') || '', 1000);
    if (!EVENTS.has(name) || !/^[A-Za-z0-9_-]{8,64}$/.test(id) || !here.has(pageHost) || !agent) {
      return answer(400, { ok: false, error: 'not an event from the pages' });
    }

    const token = process.env.META_CAPI_TOKEN;
    if (!token) return answer(503, { ok: false, error: 'not set up' });

    const page = new URL(text(body.url, 500));
    const user = { client_user_agent: agent };
    const ip = (request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0]).trim();
    if (/^[0-9a-fA-F:.]{3,45}$/.test(ip)) user.client_ip_address = ip;
    const fbp = text(body.fbp, 100);
    if (/^fb\.\d\.\d{10,16}\.\d{1,20}$/.test(fbp)) user.fbp = fbp;
    const fbc = text(body.fbc, 600);
    if (/^fb\.\d\.\d{10,16}\.[\w.-]{1,500}$/.test(fbc)) user.fbc = fbc;
    if (body.contact && typeof body.contact === 'object') Object.assign(user, contactHashes(body.contact));

    const event = {
      event_name: name,
      event_time: Math.floor(Date.now() / 1000),
      event_id: id,
      action_source: 'website',
      event_source_url: page.origin + page.pathname,
      user_data: user,
    };
    const content = text(body.content, 100);
    if (content) event.custom_data = { content_name: content };

    // Sent the way Meta's own example sends it: form fields, with the token in the body, not the address.
    const form = new FormData();
    form.set('data', JSON.stringify([event]));
    form.set('access_token', token);
    if (process.env.META_TEST_EVENT_CODE) form.set('test_event_code', process.env.META_TEST_EVENT_CODE);
    const url = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || GRAPH_VERSION}/${process.env.META_PIXEL_ID || PIXEL_ID}/events`;

    try {
      const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(5000) });
      if (res.ok) return answer(200, { ok: true });
      const err = (await res.json().catch(() => ({}))).error || {};
      console.error('Meta refused the event', JSON.stringify({ status: res.status, code: err.code, type: err.type, message: err.message, trace: err.fbtrace_id }));
    } catch (e) {
      console.error('Meta could not be reached', e && e.name);
    }
    return answer(502, { ok: false, error: 'not delivered' });
  },
};
