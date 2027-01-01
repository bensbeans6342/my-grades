import { launch } from '@cloudflare/playwright';
import { pullGrades } from './pull.js';
import '../public/offline-files.js';   // sets self.OFFLINE_FILES
import { signInAndOpenGrades, fetchDetails, fetchClassInfo } from './direct.js';

// Serves your grade page (from /public) and does one thing on request:
// POST /api/pull with your ClassLink login -> signs in, reads Skyward, returns your grades.
// No passwords or grades are stored here, and nothing you send is logged. The only things kept are
// each user's GPA level and Core choice per class and their school and lunch (in D1), under a one-way
// hash of their username.

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/pull') {
      if (request.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
      // Only accept requests from this Worker's own page, not from other websites.
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ ok: false, error: 'Not allowed.' }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400); }
      const input = withDefaults(env, body);
      // Capture sign-in uses Cloudflare's browser time, so only allowed accounts can run it.
      if (input?.capture === true && !(await canCapture(env, input.username))) {
        return json({ ok: false, error: "Capture sign-in isn't available for this account." }, 403);
      }
      // Each account's last grades update request. Automatic ones (a page reload, a timed check)
      // are skipped if any device asked for that account in the last 15 minutes.
      // A 3-minute cooldown per account after each pull that worked.
      const gate = await checkLastRequest(env, input);
      if (gate.response) return json(gate.response);
      const result = await doPull(env, input);
      if (result.ok && gate.id) result.lastPull = await markPulled(env, gate.id);
      if (result.ok && input?.capture !== true && input?.noSync !== true) {
        try { result.user = await loadUser(env, input.username); } catch (_) { /* levels are optional */ }
      }
      return json(result);
    }
    if (url.pathname === '/api/levels') {
      if (request.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ ok: false, error: 'Not allowed.' }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400); }
      return json(await saveLevels(env, body));
    }
    if (url.pathname === '/api/schedule') {
      if (request.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ ok: false, error: 'Not allowed.' }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400); }
      return json(await doSchedule(env, request, body));
    }
    if (url.pathname === '/api/details') {
      if (request.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ ok: false, error: 'Not allowed.' }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400); }
      return json(await doDetails(body));
    }
    if (url.pathname === '/api/classinfo') {
      if (request.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ ok: false, error: 'Not allowed.' }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400); }
      return json(await doClassInfo(body));
    }
    if (url.pathname === '/api/version') return json({ version: await siteVersion(env, url) });
    if (url.pathname === '/api/defaults') return json(districtDefaults(env));
    // Sign-in and the sample student: the dashboard page, which checks its own address.
    if (/^\/(sample|login)\/?$/.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL('/dashboard', url), request));
    return env.ASSETS.fetch(request);
  },
};

// Changes whenever any of the pages or files saved for offline use does, so a browser can tell that
// its saved copy is out of date. Each deploy starts fresh, so it's worked out once and kept.
let versionCache = null;
async function siteVersion(env, url) {
  if (versionCache) return versionCache;
  const tags = await Promise.all(self.OFFLINE_FILES.map(async f => {
    const r = await env.ASSETS.fetch(new Request(new URL(f, url)));
    if (!r.ok) throw new Error('Missing file: ' + f);
    return f + ' ' + await sha256Hex(await r.text());
  }));
  return (versionCache = (await sha256Hex(tags.join('\n'))).slice(0, 16));
}

// Your district's sign-in settings, kept as Worker secrets in the Cloudflare dashboard (not in this
// public code): CLASSLINK_URL, SKYWARD_LINK, CLASSLINK_CODE, USERNAME_DOMAIN. All optional.
// They pre-fill the sign-in box and are used for any of those boxes left blank.
function districtDefaults(env) {
  const v = k => (typeof env[k] === 'string' ? env[k].trim() : '');
  const url = k => { const x = v(k); return x && !/^https?:\/\//i.test(x) ? 'https://' + x : x; };
  return { classlinkUrl: url('CLASSLINK_URL'), launchUrl: url('SKYWARD_LINK'), tenantCode: v('CLASSLINK_CODE'), userDomain: v('USERNAME_DOMAIN') };
}
function withDefaults(env, body) {
  if (!body || typeof body !== 'object') return body;
  const d = districtDefaults(env), out = { ...body };
  for (const k of Object.keys(d)) if (!out[k] && d[k]) out[k] = d[k];
  return out;
}

// ---------------------------------------------------------------- who can run Capture sign-in
// SHA-256 of each allowed ClassLink username (lowercased, without any @domain), so the names
// aren't in this public code. CAPTURE_USERS (a Worker secret, comma-separated usernames) adds more.
const CAPTURE_HASHES = ['fa60456e87c0f080079fefbe92dc8d7419439791244b77eff7e922543996e3db'];
const normUser = u => String(u || '').trim().toLowerCase().replace(/@.*$/, '');
async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function canCapture(env, username) {
  const name = normUser(username);
  if (!name) return false;
  const extra = typeof env.CAPTURE_USERS === 'string' ? env.CAPTURE_USERS.split(',').map(normUser).filter(Boolean) : [];
  if (extra.includes(name)) return true;
  return CAPTURE_HASHES.includes(await sha256Hex(name));
}

// ---------------------------------------------------------------- class levels (D1)
// Users are told apart by an HMAC-SHA-256 of their ClassLink username (lowercased, without any
// @domain), keyed with the USER_HASH_SECRET Worker secret. The username itself is never stored.
const LEVELS_SQL = `CREATE TABLE IF NOT EXISTS class_levels (user_hash TEXT NOT NULL, class_key TEXT NOT NULL,
  level INTEGER, core INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY (user_hash, class_key))`;
let tableReady = false;
const SETTINGS_SQL = `CREATE TABLE IF NOT EXISTS user_settings (user_hash TEXT PRIMARY KEY, grade_level INTEGER,
  tutorial_done INTEGER, last_request INTEGER, last_pull INTEGER, school TEXT, lunch TEXT, updated_at INTEGER NOT NULL)`;
async function ensureTable(env) {
  if (tableReady) return;
  await env.DB.batch([env.DB.prepare(LEVELS_SQL), env.DB.prepare(SETTINGS_SQL)]);
  // Tables made before a column existed get it added (fails harmlessly if it's there).
  for (const col of ['tutorial_done INTEGER', 'last_request INTEGER', 'last_pull INTEGER', 'school TEXT', 'lunch TEXT']) {
    try { await env.DB.prepare(`ALTER TABLE user_settings ADD COLUMN ${col}`).run(); } catch (_) {}
  }
  tableReady = true;
}
async function userHash(env, username) {
  const name = String(username || '').trim().toLowerCase().replace(/@.*$/, '');
  if (!name) return null;
  const secret = typeof env.USER_HASH_SECRET === 'string' && env.USER_HASH_SECRET ? env.USER_HASH_SECRET : 'my-grades';
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(name));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function loadUser(env, username) {
  if (!env.DB) return null;
  const id = await userHash(env, username);
  if (!id) return null;
  await ensureTable(env);
  const { results } = await env.DB.prepare('SELECT class_key, level, core FROM class_levels WHERE user_hash = ?').bind(id).all();
  const levels = {};
  for (const r of results || []) levels[r.class_key] = { level: r.level, core: r.core == null ? null : !!r.core };
  const st = await env.DB.prepare('SELECT grade_level, tutorial_done, school, lunch FROM user_settings WHERE user_hash = ?').bind(id).first();
  return { id, levels, gradeLevel: st && st.grade_level != null ? st.grade_level : null, tutorialDone: !!(st && st.tutorial_done),
           school: (st && st.school) || null, lunch: (st && st.lunch) || null };
}

// ---------------------------------------------------------------- school and lunch (D1)
// The bell schedule page (/schedule) asks for a school, then a lunch, and saves them under the
// same user code as the class levels. POST { id } reads them; POST { id, school, lunch } saves them
// (school: null clears both). Only schools and lunches in /bell-schedules.json are accepted.
let schoolsCache = null;
async function knownSchools(env, request) {
  if (schoolsCache) return schoolsCache;
  const res = await env.ASSETS.fetch(new Request(new URL('/bell-schedules.json', request.url)));
  const data = await res.json();
  const out = {};
  for (const s of data.schools || []) {
    const lunches = new Set();
    for (const b of s.blocks || []) for (const k of Object.keys(b.lunches || {})) lunches.add(k);
    out[s.id] = lunches;
  }
  return (schoolsCache = out);
}
async function doSchedule(env, request, body) {
  if (!env.DB) return { ok: false, error: 'No database is connected.' };
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!/^[0-9a-f]{64}$/.test(id)) return { ok: false, error: 'Bad request.' };
  await ensureTable(env);
  if (!('school' in body)) {
    const st = await env.DB.prepare('SELECT school, lunch FROM user_settings WHERE user_hash = ?').bind(id).first();
    return { ok: true, school: (st && st.school) || null, lunch: (st && st.lunch) || null };
  }
  let school = null, lunch = null;
  if (body.school != null) {
    let schools;
    try { schools = await knownSchools(env, request); } catch (_) { return { ok: false, error: "Couldn't load the schools." }; }
    school = typeof body.school === 'string' && Object.hasOwn(schools, body.school) ? body.school : '';
    if (!school) return { ok: false, error: 'Unknown school.' };
    const groups = schools[school];
    if (groups.size) {
      lunch = typeof body.lunch === 'string' && groups.has(body.lunch) ? body.lunch : null;
      if (body.lunch != null && !lunch) return { ok: false, error: 'Unknown lunch.' };
    }
  }
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO user_settings (user_hash, school, lunch, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_hash) DO UPDATE SET school = excluded.school, lunch = excluded.lunch, updated_at = excluded.updated_at`)
    .bind(id, school, lunch, now).run();
  return { ok: true, school, lunch };
}
// ---------------------------------------------------------------- last request and pull cooldown (D1)
// Two times per account, under the same user code: its last grades update request (last_request,
// worked or not) and its last pull that worked (last_pull). Without signing in:
//  - an automatic request (auto: true) within 15 minutes of the last request gets { skipped }
//  - any request within 3 minutes of the last pull that worked gets { cooldown, cooldownUntil }
// A sign-in that failed (say, a mistyped password) doesn't start the cooldown. Accounts that turned
// off saving (noSync) aren't looked up or recorded. If the database fails, the pull goes ahead.
const AUTO_GAP_MS = 15 * 60 * 1000, PULL_COOLDOWN_MS = 3 * 60 * 1000;
async function checkLastRequest(env, input) {
  if (!env.DB || !input || input.noSync === true) return {};
  try {
    const id = await userHash(env, typeof input.username === 'string' ? input.username : '');
    if (!id) return {};
    await ensureTable(env);
    const now = Date.now();
    const row = await env.DB.prepare('SELECT last_request, last_pull FROM user_settings WHERE user_hash = ?').bind(id).first();
    const last = (row && row.last_request) || 0, lastPull = (row && row.last_pull) || 0;
    if (input.auto === true && now - last < AUTO_GAP_MS) {
      return { response: { ok: false, skipped: true, lastRequest: last, lastPull, error: 'Grades were requested less than 15 minutes ago.' } };
    }
    if (now - lastPull < PULL_COOLDOWN_MS) {
      const until = lastPull + PULL_COOLDOWN_MS;
      return { response: { ok: false, cooldown: true, lastPull, cooldownUntil: until,
        error: `In cooldown. Grades were pulled less than 3 minutes ago; try again in ${Math.ceil((until - now) / 1000)}s.` } };
    }
    await env.DB.prepare(`INSERT INTO user_settings (user_hash, last_request, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (user_hash) DO UPDATE SET last_request = excluded.last_request, updated_at = excluded.updated_at`).bind(id, now, now).run();
    return { id };
  } catch (_) { /* the pull still goes ahead */ }
  return {};
}
// A pull that worked: its time starts the account's 3-minute cooldown.
async function markPulled(env, id) {
  const now = Date.now();
  try {
    await env.DB.prepare(`INSERT INTO user_settings (user_hash, last_pull, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (user_hash) DO UPDATE SET last_pull = excluded.last_pull, updated_at = excluded.updated_at`).bind(id, now, now).run();
  } catch (_) { /* the cooldown just won't start */ }
  return now;
}
async function saveLevels(env, body) {
  if (!env.DB) return { ok: false, error: 'No database is connected.' };
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!/^[0-9a-f]{64}$/.test(id)) return { ok: false, error: 'Bad request.' };
  // Opt out: delete everything saved under this user code.
  if (body?.deleteAll === true) {
    await ensureTable(env);
    const res = await env.DB.batch([
      env.DB.prepare('DELETE FROM class_levels WHERE user_hash = ?').bind(id),
      env.DB.prepare('DELETE FROM user_settings WHERE user_hash = ?').bind(id),
    ]);
    return { ok: true, deleted: res.reduce((n, r) => n + (r.meta?.changes || 0), 0) };
  }
  const entries = body?.levels && typeof body.levels === 'object' ? Object.entries(body.levels).slice(0, 40) : [];
  const stmts = [];
  const now = Date.now();
  // The grade level you picked (9-12), or null to go back to Skyward's.
  if (body && 'gradeLevel' in body) {
    const g = [9, 10, 11, 12].includes(body.gradeLevel) ? body.gradeLevel : null;
    stmts.push(env.DB.prepare(`INSERT INTO user_settings (user_hash, grade_level, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (user_hash) DO UPDATE SET grade_level = excluded.grade_level, updated_at = excluded.updated_at`).bind(id, g, now));
  }
  // Seen the tutorial, so it doesn't start by itself on another device.
  if (body?.tutorialDone === true) {
    stmts.push(env.DB.prepare(`INSERT INTO user_settings (user_hash, tutorial_done, updated_at) VALUES (?, 1, ?)
      ON CONFLICT (user_hash) DO UPDATE SET tutorial_done = 1, updated_at = excluded.updated_at`).bind(id, now));
  }
  for (const [k, v] of entries) {
    const key = String(k).trim().toLowerCase().slice(0, 150);
    if (!key || !v || typeof v !== 'object') continue;
    const level = [0, 1, 2, 3].includes(v.level) ? v.level : null;
    const core = typeof v.core === 'boolean' ? (v.core ? 1 : 0) : null;
    if (level == null && core == null) {
      stmts.push(env.DB.prepare('DELETE FROM class_levels WHERE user_hash = ? AND class_key = ?').bind(id, key));
    } else {
      stmts.push(env.DB.prepare(`INSERT INTO class_levels (user_hash, class_key, level, core, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (user_hash, class_key) DO UPDATE SET level = excluded.level, core = excluded.core, updated_at = excluded.updated_at`)
        .bind(id, key, level, core, now));
    }
  }
  if (!stmts.length) return { ok: true, saved: 0 };
  await ensureTable(env);
  await env.DB.batch(stmts);
  return { ok: true, saved: stmts.length };
}

function checkInput(b) {
  const str = (v, max) => (typeof v === 'string' && v.length <= max ? v.trim() : null);
  const username = str(b?.username, 200), password = typeof b?.password === 'string' && b.password.length <= 200 ? b.password : null;
  const classlinkUrl = str(b?.classlinkUrl, 300), gradesUrl = str(b?.gradesUrl ?? '', 500), term = str(b?.term ?? '', 10);
  if (!username || !password) return { error: 'Enter your ClassLink username and password.' };
  let cl;
  try { cl = new URL(classlinkUrl); } catch { return { error: 'The ClassLink address isn\'t a valid web address.' }; }
  const host = cl.hostname.toLowerCase();
  if (cl.protocol !== 'https:' || !(host === 'classlink.com' || host.endsWith('.classlink.com'))) {
    return { error: 'The ClassLink address must be a classlink.com page, e.g. https://launchpad.classlink.com/yourdistrict' };
  }
  if (gradesUrl) {
    try { if (new URL(gradesUrl).protocol !== 'https:') throw 0; } catch { return { error: 'The grades page address must start with https://' }; }
  }
  const tenantCode = str(b?.tenantCode ?? '', 60), userDomain = str(b?.userDomain ?? '', 100), launchUrl = str(b?.launchUrl ?? '', 500);
  if (tenantCode === null || userDomain === null || launchUrl === null) return { error: 'Bad request.' };
  if (tenantCode && !/^[\w-]+$/.test(tenantCode)) return { error: 'The ClassLink code can only have letters, numbers, - and _.' };
  if (userDomain && !/^[\w.-]+$/.test(userDomain)) return { error: "The username domain can only have letters, numbers, dots and dashes." };
  // "name" and "name@school-email-domain" both work: when the district's sign-in adds its own
  // domain (USERNAME_DOMAIN), the email part is dropped so both sign in the same way.
  const user = userDomain && /^[^@\s\\]+@[\w.-]+\.[a-z]{2,}$/i.test(username) ? username.replace(/@.*$/, '') : username;
  if (launchUrl) {
    let lu; try { lu = new URL(launchUrl); } catch { return { error: 'The Skyward link isn\'t a valid web address.' }; }
    const lh = lu.hostname.toLowerCase();
    if (lu.protocol !== 'https:' || !(lh === 'classlink.com' || lh.endsWith('.classlink.com'))) return { error: 'The Skyward link must be a classlink.com link (https://...classlink.com/...).' };
  }
  if (gradesUrl === null || term === null) return { error: 'Bad request.' };
  return { cfg: { url: cl.href, username: user, password, gradesUrl: gradesUrl || null, term: term || null, tenantCode, userDomain, launchUrl,
                  quick: b.quick === true && b.capture !== true, capture: b.capture === true } };
}

async function doPull(env, body) {
  const started = Date.now();
  // The browser is only used for the one-time "Capture sign-in" troubleshooting tool.
  if (body?.capture === true) {
    const result = await pullOnce(env, body);
    result.mode = 'browser';
    result.elapsedMs = result.browserMs = Date.now() - started;
    return result;
  }
  const { cfg, error } = checkInput(body);
  if (error) return { ok: false, error, elapsedMs: 0, browserMs: 0 };
  const steps = [];
  try {
    const r = await signInAndOpenGrades({ url: cfg.url, username: cfg.username, password: cfg.password,
      tenantCode: cfg.tenantCode, userDomain: cfg.userDomain, launchUrl: cfg.launchUrl, log: m => steps.push(m) });
    return { ok: true, mode: 'direct', grids: r.grids, student: r.student, session: r.session, steps, quick: cfg.quick,
             pulledAt: new Date().toISOString(), elapsedMs: Date.now() - started, browserMs: 0 };
  } catch (e) {
    const msg = String(e?.message || e).split('\n')[0].slice(0, 300);
    return { ok: false, error: msg, steps, elapsedMs: Date.now() - started, browserMs: 0 };
  }
}

async function doClassInfo(body) {
  const sections = Array.isArray(body?.sections) ? body.sections.slice(0, 20) : [];
  const session = body?.session;
  if (!session || !session.sky || !Array.isArray(session.jar) || !/^https:\/\/[^/]*skyward[^/]*\//i.test(String(session.sky.base) + '/')) {
    return { ok: false, error: 'Bad request.' };
  }
  try {
    const r = await fetchClassInfo({ session, sections });
    return { ok: true, info: r.info, session: r.session };
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 200) };
  }
}

async function doDetails(body) {
  const cells = Array.isArray(body?.cells) ? body.cells.slice(0, 15) : [];
  const session = body?.session;
  if (!session || !session.sky || !Array.isArray(session.jar) || !/^https:\/\/[^/]*skyward[^/]*\//i.test(String(session.sky.base) + '/')) {
    return { ok: false, error: 'Bad request.' };
  }
  try {
    const r = await fetchDetails({ session, cells });
    return { ok: true, details: r.details, session: r.session };
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 200) };
  }
}

async function pullOnce(env, body) {
  const { cfg, error: inputError } = checkInput(body);
  if (inputError) return { ok: false, error: inputError };
  const steps = [];
  let pageHtml = null, browser;
  try {
    browser = await launch(env.BROWSER);
    const { classes, notes, detailsHtml } = await pullGrades(browser, {
      ...cfg, log: m => steps.push(m), onUnknownLayout: html => { pageHtml = html; },
    });
    const capture = await stopCapture();
    return { ok: true, quick: cfg.quick, data: { server: true, pulledAt: new Date().toISOString(), classes }, notes, detailsHtml, steps, capture };
  } catch (e) {
    let screenshot = null;
    try {
      const pages = pullGrades.lastContext?.pages() || [];
      const lp = pullGrades.lastPage;
      const last = lp && !lp.isClosed() ? lp : pages[pages.length - 1];
      if (last) screenshot = 'data:image/png;base64,' + Buffer.from(await last.screenshot()).toString('base64');
    } catch (_) {}
    const capture = await stopCapture();
    return { ok: false, error: friendly(e), steps, screenshot, pageHtml: pageHtml ? pageHtml.slice(0, 2_000_000) : null, capture };
  } finally {
    try { await browser?.close(); } catch (_) {}
  }
}

async function stopCapture() {
  const c = pullGrades.capture;
  pullGrades.capture = null;
  if (!c) return undefined;
  try { return await c.stop(); } catch { return null; }
}

function friendly(e) {
  const msg = String(e?.message || e);
  if (/429|time limit exceeded|rate limit/i.test(msg)) return 'Cloudflare\'s free browser time for today is used up. It resets at 6 PM Central (midnight UTC).';
  return msg.split('\n')[0].slice(0, 300);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
