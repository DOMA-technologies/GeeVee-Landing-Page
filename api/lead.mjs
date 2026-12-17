// Lead emails for the /growth pages.
//
// The pages tell this function three things, and each becomes one email to the team:
//   details   a visitor sent their details (they have not booked yet)
//   booked    the same visitor then booked a time in Calendly
//   callback  the visitor asked for a call back instead of booking
// So someone who sent details and never booked is a "details" email with no "booked" email after it.
// A reply to any of these emails goes to the visitor.
//
// Settings (Vercel > the project > Settings > Environment Variables):
//   BREVO_API_KEY    Required. A Brevo API key (it starts "xkeysib-"; Brevo > SMTP & API > API keys).
//                    Without it this function answers 503 and sends nothing; the page then falls
//                    back to opening the visitor's email app for a callback request.
//   LEAD_EMAIL_TO    Optional. Who gets the emails; several addresses separated by commas.
//   LEAD_EMAIL_FROM  Optional. The address they come from. It must be a sender Brevo accepts.
//
// Nothing is stored here and the visitor's details are never logged.
//
// Anyone can call a public address, so this accepts only what the pages send: same-site POSTs,
// the three types, small bodies, checked values, and a cap on how many it will send. The emails
// only ever go to the team's own address, never to an address in the request.

const TO = 'hello@geevee.app';
const FROM = 'notifications@collings.com.au';
const FROM_NAME = 'GeeVee Growth';
const MAX_BODY = 8192;
const PER_VISITOR = 6; // emails per visitor address per 10 minutes
const PER_HOUR = 60; // emails per hour in all (per running copy of this function)

const TYPES = {
  details: {
    subject: (l) => `New demo lead: ${l.name} (${l.agency})`,
    heading: 'New GeeVee Growth demo lead',
    note: 'They have not booked a time yet. You will get another email if they do.',
  },
  booked: {
    subject: (l) => `Demo booked: ${l.name} (${l.agency})`,
    heading: 'A demo has been booked',
    note: 'They picked a time in Calendly. Calendly has sent the invite with the date and time.',
  },
  callback: {
    subject: (l) => `Callback requested: ${l.name} (${l.agency})`,
    heading: 'A callback has been requested',
    note: 'They asked for a call back instead of booking a time. The page told them to expect a call within one business day.',
  },
};

const answer = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
// One line of plain text, or '' when it is missing or too long.
const text = (v, max) => (typeof v === 'string' && v.length <= max ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + Math.round(n).toLocaleString('en-AU');

const sent = []; // when, and for which visitor address, an email went out (this running copy only)
function withinLimits(ip) {
  const now = Date.now();
  while (sent.length && now - sent[0].at > 3600e3) sent.shift();
  if (sent.length >= PER_HOUR) return false;
  if (sent.filter((s) => s.ip === ip && now - s.at < 600e3).length >= PER_VISITOR) return false;
  sent.push({ at: now, ip });
  return true;
}

function emailHtml(kind, lead) {
  const rows = [
    ['Name', esc(lead.name)],
    ['Agency', esc(lead.agency)],
    ['Role', esc(lead.role)],
    ['Email', `<a href="mailto:${esc(lead.email)}">${esc(lead.email)}</a>`],
    ['Mobile', `<a href="tel:${esc(lead.mobile.replace(/[^\d+]/g, ''))}">${esc(lead.mobile)}</a>`],
    ['Suburbs', esc(lead.suburbs)],
    ['Website', /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(lead.website)
      ? `<a href="${esc(/^https?:\/\//i.test(lead.website) ? lead.website : 'https://' + lead.website)}">${esc(lead.website)}</a>` : esc(lead.website)],
    ['Calculator', esc(lead.calculator)],
    ['Came from', esc(lead.source)],
    ['Received', esc(lead.received)],
  ].filter(([, v]) => v);
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1b1d21;max-width:560px">'
    + `<h2 style="font-size:18px;margin:0 0 6px">${esc(kind.heading)}</h2>`
    + `<p style="margin:0 0 16px;color:#5b5f66">${esc(kind.note)}</p>`
    + '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">'
    + rows.map(([k, v]) => `<tr><td style="padding:7px 16px 7px 0;border-top:1px solid #e3e4e6;color:#5b5f66;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:7px 0;border-top:1px solid #e3e4e6">${v}</td></tr>`).join('')
    + '</table>'
    + '<p style="margin:16px 0 0;color:#5b5f66;font-size:13px">Reply to this email to write to them. Sent by the GeeVee Growth page.</p></div>';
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

    const kind = Object.hasOwn(TYPES, body.type) ? TYPES[body.type] : null;
    const lead = {
      name: text(body.name, 120), agency: text(body.agency, 160), email: text(body.email, 200).toLowerCase(), mobile: text(body.mobile, 40),
      role: text(body.role, 60), suburbs: text(body.suburbs, 300), website: text(body.website, 200), source: text(body.source, 80),
    };
    if (!kind || lead.name.length < 2 || lead.agency.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email) || lead.mobile.replace(/\D/g, '').length < 8) {
      return answer(400, { ok: false, error: 'not a submission from the pages' });
    }
    // What the visitor left in the calculator, when the numbers are numbers.
    const roi = body.roi && typeof body.roi === 'object' ? body.roi : {};
    const n = (v) => (Number.isFinite(v) && v >= 0 && v < 1e12 ? v : null);
    const [value, sales, rentals, state] = [n(roi.valuePerYear), n(roi.salesLeadsPerWeek), n(roi.rentalLeadsPerWeek), text(roi.state, 3)];
    lead.calculator = value === null ? '' : `${money(value)} a year${sales !== null && rentals !== null ? ` from ${sales} sales and ${rentals} rental leads a week` : ''}${/^[A-Z]{2,3}$/.test(state) ? ` (${state})` : ''}`;
    lead.received = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date()) + ' Melbourne time';

    const key = process.env.BREVO_API_KEY;
    if (!key) return answer(503, { ok: false, error: 'not set up' });

    const ip = (request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0]).trim() || 'unknown';
    if (!withinLimits(ip)) return answer(429, { ok: false, error: 'too many' });

    const to = (process.env.LEAD_EMAIL_TO || TO).split(',').map((e) => e.trim()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e));
    const email = {
      sender: { name: FROM_NAME, email: process.env.LEAD_EMAIL_FROM || FROM },
      to: to.map((e) => ({ email: e })),
      replyTo: { email: lead.email, name: lead.name },
      subject: kind.subject(lead),
      htmlContent: emailHtml(kind, lead),
      tags: ['growth-lead', body.type],
    };

    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(email),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return answer(200, { ok: true });
      const err = await res.json().catch(() => ({}));
      console.error('Brevo refused the lead email', JSON.stringify({ status: res.status, code: err.code, message: err.message, type: body.type }));
    } catch (e) {
      console.error('Brevo could not be reached', e && e.name);
    }
    return answer(502, { ok: false, error: 'not sent' });
  },
};
