// Comment-to-DM bot. When someone comments a reel's keyword, it replies under
// the comment and sends them a private DM with the link.
// Run by .github/workflows/comment-dm.yml every 15 minutes.
//   DRY_RUN=1  show what it would send, send nothing
//
// Rules come from:
//   published/<slug>/post.json  ->  "dm": { keyword, message, link }   (reels posted by the uploader)
//   dm-config.json              ->  "posts": [{ permalink, keyword, message, link }]  (older reels)
// Instagram allows one private reply per comment, within 7 days of the comment.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, DONE, http, need, log } from './lib.mjs';

const DRY = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
// Never-expiring business token (Unified login) uses graph.facebook.com.
// An Instagram-login token (IGAA...) would use graph.instagram.com.
const HOST = process.env.IG_GRAPH_HOST || 'graph.facebook.com';
const VER = process.env.IG_API_VERSION || 'v24.0';
const api = (p) => `https://${HOST}/${VER}/${p}`;
const DAY = 86400000;
const WINDOW_DAYS = 7;
const MAX_PER_RUN = Number(process.env.MAX_DMS_PER_RUN || 150);
const STATE_FILE = path.join(ROOT, 'dm-state.json');
const CONFIG_FILE = path.join(ROOT, 'dm-config.json');

const readJson = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);
const config = readJson(CONFIG_FILE, {});
const state = readJson(STATE_FILE, {});
state.handled ||= {};
state.pending ||= {};

// mode "follow_first": first DM asks them to follow and reply DONE; when they
// reply, the bot checks they follow, then sends the link.
// mode "soft": first DM has the link plus a follow ask.
const DEFAULTS = {
  handle: 'the.hiddenstack',
  mode: 'follow_first',
  message: 'Hey {username}! Here is the link you asked for:\n{link}\n\nFollow @{handle} so you catch the next one 👀',
  ask_message: 'Hey {username}! 👋 Follow @{handle} (instagram.com/{handle}), then tap Done ✅ below and I will send you the link.',
  link_message: 'Thanks for following! 🙌 Here is the link:\n{link}',
  not_yet_message: 'I cannot see your follow yet 👀 Follow @{handle} (instagram.com/{handle}), then tap Done ✅ again.',
  wait_message: 'No rush! Follow @{handle} (instagram.com/{handle}) and tap Done ✅ when you are ready.',
  max_nudges: 2,
  pending_hours: 48,
  public_replies: ['Sent you a DM 📩', 'Check your DMs 📩', 'Just sent it to your DMs 👀', 'DM sent, enjoy 📩'],
  ...config.defaults,
};

// Tap-to-reply buttons under the DM. Tapping one sends that text back to us.
const BUTTONS = [
  { content_type: 'text', title: 'Done ✅', payload: 'FOLLOW_DONE' },
  { content_type: 'text', title: 'Not yet', payload: 'NOT_YET' },
];
const isNotYet = (msg) => msg?.quick_reply?.payload === 'NOT_YET' || /^\s*not\s*yet/i.test(msg?.text || msg?.message || '');

/** Keyword match: the keyword as a whole word, any case. "chips", "CHIPS!" and "chips please" all match. */
export function matches(text, keywords) {
  const t = String(text || '').toLowerCase();
  return [].concat(keywords || []).some((k) => {
    const kw = String(k).toLowerCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return kw && new RegExp(`(^|[^\\p{L}\\p{N}])${kw}($|[^\\p{L}\\p{N}])`, 'u').test(t);
  });
}

export function fill(tpl, vars) {
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
}

function rulesByMediaId() {
  const out = new Map();
  if (fs.existsSync(DONE)) {
    for (const slug of fs.readdirSync(DONE)) {
      const f = path.join(DONE, slug, 'post.json');
      if (!fs.existsSync(f)) continue;
      const post = JSON.parse(fs.readFileSync(f, 'utf8'));
      const id = post.status?.instagram?.id;
      if (id && post.dm?.keyword) out.set(String(id), { slug, ...post.dm });
    }
  }
  return out;
}

const rulesByPermalink = new Map(
  (config.posts || []).filter((p) => p.permalink && p.keyword)
    .map((p) => [p.permalink.replace(/\?.*$/, '').replace(/\/$/, ''), p]),
);

async function getAll(url) {
  const items = [];
  let next = url;
  for (let i = 0; next && i < 20; i++) {
    const { body } = await http(next);
    items.push(...(body.data || []));
    next = body.paging?.next;
  }
  return items;
}

/**
 * Follow-first, part 2: people who were asked to follow and have replied since.
 * A reply opens Instagram's 24-hour window, so we may message them again.
 */
async function handleReplies({ enc, send, userId }) {
  const ids = Object.keys(state.pending);
  if (!ids.length) return;

  const now = Date.now();
  for (const id of ids) {
    const p = state.pending[id];
    if (now - new Date(p.asked_at).getTime() > DEFAULTS.pending_hours * 3600000) {
      log(`@${p.user}: no reply within ${DEFAULTS.pending_hours}h, dropped`);
      delete state.pending[id];
    }
  }
  if (!Object.keys(state.pending).length) return;

  const oldest = Math.min(...Object.values(state.pending).map((p) => new Date(p.asked_at).getTime()));
  const convos = await getAll(`${api(`${userId}/conversations`)}?platform=instagram&fields=participants,updated_time&limit=50&access_token=${enc}`);

  for (const cv of convos) {
    if (new Date(cv.updated_time).getTime() < oldest) continue;
    const igsid = (cv.participants?.data || []).map((x) => x.id).find((x) => state.pending[x]);
    if (!igsid) continue;
    const p = state.pending[igsid];

    const { body: full } = await http(`${api(cv.id)}?fields=messages{from,message,created_time}&access_token=${enc}`);
    const replies = (full.messages?.data || []).filter(
      (msg) => msg.from?.id === igsid && new Date(msg.created_time).getTime() > new Date(p.asked_at).getTime(),
    );
    if (!replies.length) continue;
    const latest = replies.sort((a, z) => new Date(z.created_time) - new Date(a.created_time))[0];
    if (isNotYet(latest)) {
      if (!DRY) {
        try { await send({ id: igsid }, fill(DEFAULTS.wait_message, { username: p.user, link: p.link, handle: p.handle }), true); p.asked_at = new Date().toISOString(); }
        catch (e) { log(`reply to @${p.user} failed: ${e.message}`); }
      }
      log(`@${p.user} said not yet`);
      continue;
    }

    // Do they follow us? If Instagram will not say, give them the link anyway.
    let follows = true;
    try {
      const { body: prof } = await http(`${api(igsid)}?fields=is_user_follow_business&access_token=${enc}`);
      if (prof.is_user_follow_business === false) follows = false;
    } catch (e) {
      log(`follow check for @${p.user} failed, sending link anyway: ${e.message}`);
    }

    const vars = { username: p.user, link: p.link, handle: p.handle };
    const done = follows || p.nudges >= DEFAULTS.max_nudges;
    const text = done
      ? fill(p.link_message || DEFAULTS.link_message, vars)
      : fill(p.not_yet_message || DEFAULTS.not_yet_message, vars);

    if (DRY) { log(`DRY RUN reply to @${p.user}: follows=${follows} -> "${text.replace(/\n/g, ' / ')}"`); continue; }
    try {
      await send({ id: igsid }, text, !done);
      if (done) {
        log(`link sent to @${p.user} (${follows ? 'follows' : 'gave link after nudges'})`);
        delete state.pending[igsid];
      } else {
        p.nudges++;
        p.asked_at = new Date().toISOString();
        log(`@${p.user} not following yet, nudge ${p.nudges}`);
      }
    } catch (e) {
      log(`reply to @${p.user} failed: ${e.message}`);
    }
  }
}

async function main() {
  if (!process.env.IG_ACCESS_TOKEN) { log('No IG_ACCESS_TOKEN yet, nothing to do.'); return; }
  const token = need('IG_ACCESS_TOKEN');
  const enc = encodeURIComponent(token);
  const meId = process.env.IG_USER_ID || 'me';
  const { body: me } = await http(`${api(meId)}?fields=${meId === 'me' ? 'user_id,' : ''}username&access_token=${enc}`);
  const userId = process.env.IG_USER_ID || me.user_id || me.id;
  const myName = (me.username || '').toLowerCase();
  const post = (recipient, message) => http(api(`${userId}/messages`), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ recipient, message }),
  });
  // With buttons = Done / Not yet under the DM; plain text if Instagram refuses them.
  const send = async (recipient, text, buttons) => {
    if (buttons) {
      try { return await post(recipient, { text, quick_replies: BUTTONS }); } catch (e) { log(`buttons refused: ${e.message}`); }
    }
    return post(recipient, { text });
  };

  await handleReplies({ enc, send, userId });

  const since = Date.now() - WINDOW_DAYS * DAY;
  const media = (await getAll(`${api(`${userId}/media`)}?fields=id,permalink,timestamp&limit=50&access_token=${enc}`))
    ; // all recent posts; the 7-day limit applies to each comment, not the post

  const byId = rulesByMediaId();
  let sent = 0;
  let failed = 0;

  for (const m of media) {
    const rule = byId.get(String(m.id)) || rulesByPermalink.get(String(m.permalink || '').replace(/\/$/, ''));
    if (!rule) continue;

    const comments = await getAll(`${api(`${m.id}/comments`)}?fields=id,text,username,timestamp&limit=50&access_token=${enc}`);
    for (const c of comments) {
      if (sent >= MAX_PER_RUN) break;
      if (state.handled[c.id]) continue;
      if ((c.username || '').toLowerCase() === myName) continue;
      if (new Date(c.timestamp).getTime() < since) continue;
      if (!matches(c.text, rule.keyword)) continue;

      const vars = { username: c.username || 'there', link: rule.link || '', handle: rule.handle || DEFAULTS.handle };
      const followFirst = (rule.mode || DEFAULTS.mode) === 'follow_first' && rule.link;
      const dmText = followFirst
        ? fill(rule.ask_message || DEFAULTS.ask_message, vars)
        : fill(rule.message || DEFAULTS.message, vars);
      const replies = [].concat(rule.public_reply || DEFAULTS.public_replies);
      const publicText = fill(replies[Math.floor(Math.random() * replies.length)], vars);

      if (DRY) {
        log(`DRY RUN ${rule.slug || m.permalink}: @${c.username} said "${c.text}" -> DM "${dmText.replace(/\n/g, ' / ')}" + reply "${publicText}"`);
        sent++;
        continue;
      }

      const rec = { at: new Date().toISOString(), media: m.id, user: c.username };
      try {
        const { body: r } = await send({ comment_id: c.id }, dmText, followFirst);
        rec.dm = true;
        sent++;
        if (followFirst && r.recipient_id) {
          state.pending[r.recipient_id] = {
            user: c.username, link: rule.link, handle: vars.handle, slug: rule.slug || m.permalink,
            asked_at: rec.at, nudges: 0,
            link_message: rule.link_message, not_yet_message: rule.not_yet_message,
          };
          rec.waiting_follow = true;
        }
      } catch (e) {
        rec.dm = false;
        rec.error = e.message;
        failed++;
        log(`DM to @${c.username} failed: ${e.message}`);
      }
      if (rec.dm && rule.public_reply !== false) {
        try {
          await http(api(`${c.id}/replies`), {
            method: 'POST',
            body: new URLSearchParams({ message: publicText, access_token: token }),
          });
          rec.replied = true;
        } catch (e) {
          log(`Public reply to @${c.username} failed: ${e.message}`);
        }
      }
      // Mark handled even on failure so one bad comment is not retried forever.
      state.handled[c.id] = rec;
      log(`${rec.dm ? 'DM sent' : 'DM failed'}: @${c.username} on ${rule.slug || m.permalink}`);
    }
  }

  // Forget comments older than 30 days to keep the file small.
  const cutoff = Date.now() - 30 * DAY;
  for (const [id, r] of Object.entries(state.handled)) if (new Date(r.at).getTime() < cutoff) delete state.handled[id];

  if (!DRY) fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
  log(`${DRY ? 'would send' : 'sent'} ${sent} DM(s), ${failed} failed, checked ${media.length} recent post(s)`);
  if (failed && !sent) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { log(e.message); process.exit(1); });
}
