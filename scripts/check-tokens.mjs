// Checks the saved keys work, without posting anything or printing any key.
// Run by .github/workflows/check-tokens.yml (manual).

const out = [];
const ok = (name, detail = '') => out.push(`PASS  ${name}${detail ? ': ' + detail : ''}`);
const bad = (name, e) => out.push(`FAIL  ${name}: ${e}`);

async function get(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body?.error?.message || ''}`.trim());
  return body;
}

// YouTube: can we turn the refresh token into an access token?
try {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.YT_CLIENT_ID || '',
      client_secret: process.env.YT_CLIENT_SECRET || '',
      refresh_token: process.env.YT_REFRESH_TOKEN || '',
      grant_type: 'refresh_token',
    }),
  });
  const body = await res.json();
  if (!body.access_token) throw new Error(body.error_description || body.error || res.status);
  ok('YouTube sign-in', `scopes: ${body.scope}`);
} catch (e) { bad('YouTube sign-in', e.message); }

// Instagram: which API host does this token work on, and which permissions does it have?
const tok = encodeURIComponent(process.env.IG_ACCESS_TOKEN || '');
const igId = process.env.IG_USER_ID || '';
const VER = 'v24.0';
for (const host of ['graph.instagram.com', 'graph.facebook.com']) {
  const api = (p) => `https://${host}/${VER}/${p}${p.includes('?') ? '&' : '?'}access_token=${tok}`;
  try {
    const me = await get(api(`${igId}?fields=username,followers_count,media_count`));
    ok(`Instagram on ${host}`, `@${me.username} (${me.followers_count} followers, ${me.media_count} posts)`);
  } catch (e) { bad(`Instagram on ${host}`, e.message); continue; }
  const checks = [
    ['read media', `${igId}/media?fields=id&limit=1`],
    ['publish permission', `${igId}/content_publishing_limit?fields=quota_usage,config`],
    ['messages permission', host === 'graph.instagram.com' ? `${igId}/conversations?platform=instagram&limit=1` : `${igId}/conversations?platform=instagram&limit=1`],
  ];
  for (const [name, path] of checks) {
    try { await get(api(path)); ok(`  ${name}`); } catch (e) { bad(`  ${name}`, e.message); }
  }
  // Comments permission: read comments on the newest post, if any.
  try {
    const media = await get(api(`${igId}/media?fields=id&limit=1`));
    if (media.data?.[0]) { await get(api(`${media.data[0].id}/comments?limit=1`)); ok('  comments permission'); }
  } catch (e) { bad('  comments permission', e.message); }
}

// Webhook subscription: is this app subscribed to the account's comments and messages?
try {
  const r = await get(`https://graph.facebook.com/${VER}/${igId}/subscribed_apps?access_token=${tok}`);
  ok('webhook subscription', JSON.stringify((r.data || []).map((a) => ({ app: a.name || a.id, fields: a.subscribed_fields }))));
} catch (e) { bad('webhook subscription', e.message); }

console.log(out.join('\n'));
