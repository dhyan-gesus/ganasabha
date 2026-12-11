// Ganasabha bookings: one shared list of turns, first come first served.
// Runs as a Cloudflare Pages Function. env.DB is a D1 database (binding name "DB");
// env.ADMIN_KEY is a secret the person in charge types into /admin.html to see phone numbers.
//
//   GET  /api/turns[?id=&token=]   every taken turn (no phone numbers), plus your own booking if id/token match
//   POST /api/book                 { name, art, piece, phone, day|null, turn|null } -> { id, token, day, turn, moved }
//   POST /api/move                 { id, token, day, turn }
//   POST /api/cancel               { id, token }
//   GET  /api/admin                (header X-Admin-Key) every booking with phone numbers
//   POST /api/admin/noshow         { id } -> moves the turn to the last free one that day, or cancels it if none
//   POST /api/admin/cancel         { id }

const DAYS = 10;            // 15 to 24 April
const TURNS = 22;           // 12 in the morning (6 am to noon), 10 in the evening (4 pm to 9 pm), 30 minutes each
const ARTS = ['Vocal', 'Violin', 'Mridangam', 'Veena', 'Flute', 'Nadaswaram', 'Keyboard', 'Bhajan group', 'Other'];
const BOOKINGS_PER_IP_PER_HOUR = 6;

const SCHEMA = `CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  day INTEGER NOT NULL,
  turn INTEGER NOT NULL,
  name TEXT NOT NULL,
  art TEXT NOT NULL,
  piece TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (day, turn),
  UNIQUE (phone)
)`;
let ready = false;          // the table is made on the first request, so there's no setup step

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const fail = (status, error) => json({ error }, status);

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
// Indian mobile numbers are written many ways: 98470 12345, 098470-12345, +91 9847012345. Keep +91 and 10 digits.
function phoneOf(v) {
  let d = String(v ?? '').replace(/[^\d]/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}
const isTurn = (day, turn) => Number.isInteger(day) && Number.isInteger(turn) && day >= 0 && day < DAYS && turn >= 0 && turn < TURNS;

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function randomId(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function owned(db, id, token) {
  if (typeof id !== 'string' || typeof token !== 'string' || !id || !token) return null;
  const row = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(id).first();
  return row && row.token_hash === await sha256(token) ? row : null;
}
async function taken(db) {
  const { results } = await db.prepare('SELECT day, turn, name, art FROM bookings ORDER BY day, turn').all();
  return results.map((r) => [r.day, r.turn, r.name, r.art]);
}
const mineOf = (r) => r && { id: r.id, day: r.day, turn: r.turn, name: r.name, art: r.art, piece: r.piece };
const isClash = (e) => /UNIQUE|constraint/i.test(String(e && e.message));

// The free turns in booking order: the chosen day only, or every day from the first.
async function freeTurns(db, day) {
  const { results } = await db.prepare('SELECT day, turn FROM bookings').all();
  const used = new Set(results.map((r) => `${r.day}:${r.turn}`));
  const out = [];
  for (let d = day ?? 0; d < (day == null ? DAYS : day + 1); d++) for (let t = 0; t < TURNS; t++) if (!used.has(`${d}:${t}`)) out.push([d, t]);
  return out;
}

async function book(db, req, body) {
  const name = clean(body.name, 60), piece = clean(body.piece, 80), art = clean(body.art, 30), phone = phoneOf(body.phone);
  if (name.length < 2) return fail(400, 'Please write your name.');
  if (!ARTS.includes(art)) return fail(400, 'Please choose what you perform.');
  if (!phone) return fail(400, 'Please write a 10-digit mobile number.');
  const ip = req.headers.get('cf-connecting-ip') || '';
  if (ip) {
    const n = await db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE ip = ? AND created_at > datetime('now', '-1 hour')").bind(ip).first('n');
    if (n >= BOOKINGS_PER_IP_PER_HOUR) return fail(429, 'Too many bookings from this connection. Please try again in an hour, or call the person in charge.');
  }
  if (await db.prepare('SELECT 1 FROM bookings WHERE phone = ?').bind(phone).first()) {
    return fail(409, 'This phone number already has a turn. Use “Cancel my turn” on the phone you booked with, or call the person in charge.');
  }
  const day = body.day == null ? null : Number(body.day);
  if (day != null && !(Number.isInteger(day) && day >= 0 && day < DAYS)) return fail(400, 'Please choose a festival day.');
  const wanted = isTurn(day, Number(body.turn)) ? [day, Number(body.turn)] : null;

  const id = randomId(9), token = randomId(18), hash = await sha256(token);
  // Try the turn they picked first; if someone got there first, the earliest free turn that day (or any day).
  const tries = wanted ? [wanted, ...(await freeTurns(db, day))] : await freeTurns(db, day);
  for (const [d, t] of tries.slice(0, 40)) {
    try {
      await db.prepare('INSERT INTO bookings (id, token_hash, day, turn, name, art, piece, phone, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, hash, d, t, name, art, piece, phone, ip).run();
      return json({ id, token, day: d, turn: t, moved: Boolean(wanted) && (wanted[0] !== d || wanted[1] !== t), taken: await taken(db) });
    } catch (e) {
      if (!isClash(e)) throw e;
      if (await db.prepare('SELECT 1 FROM bookings WHERE phone = ?').bind(phone).first()) return fail(409, 'This phone number already has a turn.');
    }
  }
  return fail(409, day == null ? 'Sorry, every turn is taken.' : 'That day is full. Please choose another day.');
}

async function move(db, body) {
  const row = await owned(db, body.id, body.token);
  if (!row) return fail(404, 'We couldn’t find your booking. It may have been cancelled.');
  const day = Number(body.day), turn = Number(body.turn);
  if (!isTurn(day, turn)) return fail(400, 'That isn’t a festival turn.');
  try {
    await db.prepare('UPDATE bookings SET day = ?, turn = ? WHERE id = ?').bind(day, turn, row.id).run();
  } catch (e) {
    if (!isClash(e)) throw e;
    return json({ error: 'Someone has just taken that time. Please pick another.', taken: await taken(db) }, 409);
  }
  return json({ ok: true, day, turn, taken: await taken(db) });
}

async function cancel(db, body) {
  const row = await owned(db, body.id, body.token);
  if (row) await db.prepare('DELETE FROM bookings WHERE id = ?').bind(row.id).run();
  return json({ ok: true, taken: await taken(db) });
}

async function admin(db, env, req, action, body) {
  const key = req.headers.get('x-admin-key') || '';
  if (!env.ADMIN_KEY || key.length < 8 || key !== env.ADMIN_KEY) return fail(401, 'Wrong admin key.');
  if (req.method === 'GET') {
    const { results } = await db.prepare('SELECT id, day, turn, name, art, piece, phone, created_at FROM bookings ORDER BY day, turn').all();
    return json({ bookings: results });
  }
  const row = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(String(body.id ?? '')).first();
  if (!row) return fail(404, 'No such booking.');
  if (action === 'cancel') {
    await db.prepare('DELETE FROM bookings WHERE id = ?').bind(row.id).run();
    return json({ ok: true });
  }
  if (action === 'noshow') {
    // A no-show goes to the last free turn that day, after everyone else. If there is none, the turn is cancelled.
    const later = (await freeTurns(db, row.day)).filter(([, t]) => t > row.turn).pop();
    if (!later) {
      await db.prepare('DELETE FROM bookings WHERE id = ?').bind(row.id).run();
      return json({ ok: true, cancelled: true });
    }
    await db.prepare('UPDATE bookings SET turn = ? WHERE id = ?').bind(later[1], row.id).run();
    return json({ ok: true, day: row.day, turn: later[1] });
  }
  return fail(404, 'Unknown action.');
}

export async function handle({ request, env }, path) {
  const db = env.DB;
  if (!db) return fail(503, 'Bookings are not switched on yet.');
  if (!ready) { await db.prepare(SCHEMA).run(); ready = true; }

  const url = new URL(request.url);
  try {
    if (request.method === 'GET' && path === 'turns') {
      const row = await owned(db, url.searchParams.get('id'), url.searchParams.get('token'));
      return json({ days: DAYS, turns: TURNS, taken: await taken(db), mine: mineOf(row) });
    }
    if (path === 'admin' && request.method === 'GET') return admin(db, env, request, '', {});
    if (request.method !== 'POST') return fail(405, 'Not allowed.');
    // Only this site's own pages may change bookings.
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return fail(403, 'Not allowed.');
    let body;
    try { body = await request.json(); } catch { return fail(400, 'Bad request.'); }
    if (!body || typeof body !== 'object') return fail(400, 'Bad request.');
    if (path === 'book') return book(db, request, body);
    if (path === 'move') return move(db, body);
    if (path === 'cancel') return cancel(db, body);
    if (path.startsWith('admin/')) return admin(db, env, request, path.slice(6), body);
    return fail(404, 'Not found.');
  } catch (e) {
    return fail(500, 'Something went wrong. Please try again, or call the person in charge.');
  }
}
