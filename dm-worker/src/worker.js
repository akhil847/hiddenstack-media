// Instant comment-to-DM for @the.hiddenstack, on Cloudflare Workers (free plan).
// Instagram sends a webhook the moment someone comments or DMs; this answers
// within about a second.
//
// Flow (follow first):
//   comment with keyword -> public reply + DM "follow, then reply DONE"
//   they reply           -> check they follow -> link, or a nudge
//
// Rules (keyword + link per reel) are read from dm-rules.json in the GitHub repo,
// which the publish workflow keeps up to date.
//
// Bindings (wrangler.toml): KV namespace DM. Secrets: IG_ACCESS_TOKEN, APP_SECRET, VERIFY_TOKEN.

// The never-expiring business token (Unified login) uses graph.facebook.com.
// Set IG_HOST = "graph.instagram.com" in wrangler.toml for an Instagram-login (IGAA...) token.
const VER = 'v24.0';
let API = `https://graph.facebook.com/${VER}`;
const setHost = (env) => { API = `https://${env.IG_HOST || 'graph.facebook.com'}/${VER}`; };
const DAY = 86400;

const DEFAULTS = {
  handle: 'the.hiddenstack',
  mode: 'follow_first',
  message: 'Hey {username}! Here is the link you asked for:\n{link}\n\nFollow @{handle} so you catch the next one 👀',
  ask_message: 'Hey {username}! 👋 Follow @{handle} (instagram.com/{handle}), then tap Done ✅ below and I will send you the link.',
  link_message: 'Thanks for following! 🙌 Here is the link:\n{link}',
  not_yet_message: 'I cannot see your follow yet 👀 Follow @{handle} (instagram.com/{handle}), then tap Done ✅ again.',
  wait_message: 'No rush! Follow @{handle} (instagram.com/{handle}) and tap Done ✅ when you are ready.',
  public_replies: ['Sent you a DM 📩', 'Check your DMs 📩', 'Just sent it to your DMs 👀', 'DM sent, enjoy 📩'],
  max_nudges: 2,
};

// Tap-to-reply buttons under the DM. Tapping one sends that text back to us.
export const BUTTONS = [
  { content_type: 'text', title: 'Done ✅', payload: 'FOLLOW_DONE' },
  { content_type: 'text', title: 'Not yet', payload: 'NOT_YET' },
];
const isNotYet = (msg) => msg?.quick_reply?.payload === 'NOT_YET' || /^\s*not\s*yet/i.test(msg?.text || msg?.message || '');

export function matches(text, keywords) {
  const t = String(text || '').toLowerCase();
  return [].concat(keywords || []).some((k) => {
    const kw = String(k).toLowerCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return kw && new RegExp(`(^|[^\\p{L}\\p{N}])${kw}($|[^\\p{L}\\p{N}])`, 'u').test(t);
  });
}

export const fill = (tpl, v) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : m));

async function hmacHex(secret, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function token(env) {
  return (await env.DM.get('ig_token')) || env.IG_ACCESS_TOKEN;
}

async function call(path, { method = 'GET', tok, json, form } = {}) {
  const url = new URL(`${API}/${path}`);
  const init = { method, headers: {} };
  if (json) {
    init.headers.authorization = `Bearer ${tok}`;
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(json);
  } else {
    if (form) init.body = new URLSearchParams({ ...form, access_token: tok });
    else url.searchParams.set('access_token', tok);
  }
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} -> ${res.status}: ${body?.error?.message || ''}`);
  return body;
}

let rulesCache = { at: 0, data: null };
async function rules(env) {
  if (rulesCache.data && Date.now() - rulesCache.at < 60000) return rulesCache.data;
  const res = await fetch(env.RULES_URL, { cf: { cacheTtl: 60 } });
  const data = res.ok ? await res.json() : { by_media_id: {}, by_permalink: {}, defaults: {} };
  rulesCache = { at: Date.now(), data };
  return data;
}

async function ruleFor(env, mediaId, tok) {
  const r = await rules(env);
  if (r.by_media_id?.[mediaId]) return r.by_media_id[mediaId];
  const keys = Object.keys(r.by_permalink || {});
  if (!keys.length) return null;
  // Older reels are listed by link; look up this media's link once and cache it.
  let link = await env.DM.get(`perm:${mediaId}`);
  if (!link) {
    try {
      link = (await call(`${mediaId}?fields=permalink`, { tok })).permalink || '';
      await env.DM.put(`perm:${mediaId}`, link, { expirationTtl: 30 * DAY });
    } catch { link = ''; }
  }
  return r.by_permalink[link.replace(/\/$/, '')] || null;
}

// Send a DM, with the Done / Not yet buttons when asked. If Instagram refuses
// the buttons, send the plain text instead.
async function dm(igId, tok, recipient, text, buttons) {
  if (buttons) {
    try {
      return await call(`${igId}/messages`, { method: 'POST', tok, json: { recipient, message: { text, quick_replies: BUTTONS } } });
    } catch (e) { console.log('buttons refused, sending plain text', e.message); }
  }
  return call(`${igId}/messages`, { method: 'POST', tok, json: { recipient, message: { text } } });
}

async function onComment(env, igId, v) {
  const tok = await token(env);
  if (!v?.id || !v.text || v.from?.id === igId) return 'skip: own or empty';
  if (await env.DM.get(`c:${v.id}`)) return 'skip: already handled';

  const rule = await ruleFor(env, v.media?.id, tok);
  if (!rule || !matches(v.text, rule.keyword)) return 'skip: no keyword';
  await env.DM.put(`c:${v.id}`, '1', { expirationTtl: 30 * DAY });

  const d = { ...DEFAULTS, ...(await rules(env)).defaults, ...rule };
  const vars = { username: v.from?.username || 'there', link: d.link || '', handle: d.handle };
  const followFirst = d.mode === 'follow_first' && d.link;
  const text = fill(followFirst ? d.ask_message : d.message, vars);

  const sent = await dm(igId, tok, { comment_id: v.id }, text, followFirst);
  if (followFirst && sent.recipient_id) {
    await env.DM.put(`p:${sent.recipient_id}`, JSON.stringify({ ...vars, nudges: 0, link_message: d.link_message, not_yet_message: d.not_yet_message, max_nudges: d.max_nudges }), { expirationTtl: 2 * DAY });
  }
  if (d.public_reply !== false) {
    const list = [].concat(d.public_reply || d.public_replies);
    try {
      await call(`${v.id}/replies`, { method: 'POST', tok, form: { message: fill(list[Math.floor(Math.random() * list.length)], vars) } });
    } catch (e) { console.log('public reply failed', e.message); }
  }
  return `dm sent to @${vars.username}`;
}

async function onMessage(env, igId, m) {
  if (!m?.sender?.id || m.sender.id === igId || m.message?.is_echo || !m.message) return 'skip';
  const key = `p:${m.sender.id}`;
  const raw = await env.DM.get(key);
  if (!raw) return 'skip: not waiting';
  const p = JSON.parse(raw);
  const tok = await token(env);

  if (isNotYet(m.message)) {
    await dm(igId, tok, { id: m.sender.id }, fill(DEFAULTS.wait_message, p), true);
    return `waiting on @${p.username}`;
  }

  let follows = true; // if Instagram will not say, give the link
  try {
    const prof = await call(`${m.sender.id}?fields=is_user_follow_business`, { tok });
    if (prof.is_user_follow_business === false) follows = false;
  } catch (e) { console.log('follow check failed', e.message); }

  const done = follows || p.nudges >= (p.max_nudges ?? DEFAULTS.max_nudges);
  const text = fill(done ? (p.link_message || DEFAULTS.link_message) : (p.not_yet_message || DEFAULTS.not_yet_message), p);
  await dm(igId, tok, { id: m.sender.id }, text, !done);
  if (done) await env.DM.delete(key);
  else await env.DM.put(key, JSON.stringify({ ...p, nudges: p.nudges + 1 }), { expirationTtl: 2 * DAY });
  return done ? `link sent to @${p.username}` : `nudge to @${p.username}`;
}

export async function handle(env, payload) {
  const out = [];
  for (const entry of payload.entry || []) {
    for (const ch of entry.changes || []) {
      if (ch.field === 'comments') out.push(await onComment(env, entry.id, ch.value).catch((e) => `error: ${e.message}`));
    }
    for (const m of entry.messaging || []) out.push(await onMessage(env, entry.id, m).catch((e) => `error: ${e.message}`));
  }
  return out;
}

const PUBLISH_CRON = '2,17,32,47 * * * *';
// Needs secret GH_TOKEN: a fine-grained token for akhil847/hiddenstack-media with Actions: read and write.
async function kickPublish(env) {
  if (!env.GH_TOKEN) return console.log('publish kick skipped: GH_TOKEN not set');
  const repo = env.GH_REPO || 'akhil847/hiddenstack-media';
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/publish.yml/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'hiddenstack-dm-worker', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ ref: 'main', inputs: { dry_run: false } }),
  });
  console.log('publish kick', res.status, res.status === 204 ? 'ok' : await res.text());
}

export default {
  async fetch(req, env, ctx) {
    setHost(env);
    const url = new URL(req.url);
    if (url.pathname !== '/webhook') return new Response('ok');

    if (req.method === 'GET') {
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === env.VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get('hub.challenge')) : new Response('forbidden', { status: 403 });
    }

    if (req.method === 'POST') {
      const body = await req.text();
      const sig = (req.headers.get('x-hub-signature-256') || '').replace('sha256=', '');
      if (!env.APP_SECRET || !safeEqual(sig, await hmacHex(env.APP_SECRET, body))) {
        return new Response('bad signature', { status: 401 });
      }
      let payload;
      try { payload = JSON.parse(body); } catch { return new Response('bad json', { status: 400 }); }
      // Answer Instagram at once; do the work right after.
      ctx.waitUntil(handle(env, payload).then((r) => console.log(JSON.stringify(r))));
      return new Response('EVENT_RECEIVED');
    }
    return new Response('method not allowed', { status: 405 });
  },

  // Every 15 min: start the "Publish reels" GitHub workflow, because GitHub's own
  // schedule often skips runs (Dec 7: only 2 runs all day, Reel 21 missed 7:30 PM).
  // Weekly: refresh a 60-day Instagram-login token and keep it in KV.
  async scheduled(event, env, ctx) {
    if (event.cron === PUBLISH_CRON) return ctx.waitUntil(kickPublish(env));
    // The never-expiring business token needs no refresh, so this only runs on graph.instagram.com.
    if ((env.IG_HOST || 'graph.facebook.com') !== 'graph.instagram.com') return;
    const tok = await token(env);
    const res = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(tok)}`);
    const body = await res.json().catch(() => ({}));
    if (body.access_token) await env.DM.put('ig_token', body.access_token);
    else console.log('token refresh failed', JSON.stringify(body.error || body));
  },
};
