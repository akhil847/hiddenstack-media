// Instagram Reels publishing (Instagram Graph API, business token).
// Default: Instagram fetches the video from its public GitHub release link (video_url).
// The resumable byte upload (rupload) failed with ProcessingFailedError on Dec 8 2026; set IG_UPLOAD=resumable to try it again.
import fs from 'node:fs';
import { http, need, log, sleep } from './lib.mjs';

// Never-expiring business token (Unified login) uses graph.facebook.com.
// An Instagram-login token (IGAA...) would use graph.instagram.com.
const HOST = process.env.IG_GRAPH_HOST || 'graph.facebook.com';
const VER = process.env.IG_API_VERSION || 'v24.0';
const api = (p) => `https://${HOST}/${VER}/${p}`;

async function igUserId(token) {
  if (process.env.IG_USER_ID) return process.env.IG_USER_ID;
  const { body } = await http(`${api('me')}?fields=user_id,username&access_token=${encodeURIComponent(token)}`);
  return body.user_id || body.id;
}

export async function uploadInstagram({ videoPath, coverUrl, videoUrl, post }) {
  const token = need('IG_ACCESS_TOKEN');
  const ig = post.instagram || {};
  const userId = await igUserId(token);

  // 1. Create the Reel container.
  const byUrl = videoUrl && process.env.IG_UPLOAD !== 'resumable';
  const params = new URLSearchParams({
    media_type: 'REELS',
    caption: post.caption || '',
    share_to_feed: String(ig.share_to_feed ?? true),
    access_token: token,
  });
  if (byUrl) params.set('video_url', videoUrl);
  else params.set('upload_type', 'resumable');
  if (coverUrl) params.set('cover_url', coverUrl);
  if (ig.thumb_offset_ms != null) params.set('thumb_offset', String(ig.thumb_offset_ms));
  const { body: container } = await http(api(`${userId}/media`), { method: 'POST', body: params });
  const cid = container.id;

  // 2. Send the video bytes (resumable mode only).
  if (!byUrl) {
  const size = fs.statSync(videoPath).size;
  log(`Instagram: uploading ${(size / 1e6).toFixed(1)} MB to container ${cid}`);
  const up = await http(container.uri || `https://rupload.facebook.com/ig-api-upload/${VER}/${cid}`, {
    method: 'POST',
    headers: { authorization: `OAuth ${token}`, offset: '0', file_size: String(size) },
    body: fs.readFileSync(videoPath),
  });
  if (up.body && up.body.success === false) throw new Error(`Instagram upload failed: ${JSON.stringify(up.body)}`);
  } else log(`Instagram: container ${cid} fetching ${videoUrl}`);

  // 3. Wait for Instagram to process it (up to ~10 min).
  for (let i = 0; ; i++) {
    const { body: st } = await http(`${api(cid)}?fields=status_code,status&access_token=${encodeURIComponent(token)}`);
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') {
      throw new Error(`Instagram processing ${st.status_code}: ${st.status || ''}`);
    }
    if (i >= 40) throw new Error('Instagram processing timed out after 10 min');
    await sleep(15000);
  }

  // 4. Publish.
  const { body: pub } = await http(api(`${userId}/media_publish`), {
    method: 'POST',
    body: new URLSearchParams({ creation_id: cid, access_token: token }),
  });
  let url = null;
  try {
    const { body: m } = await http(`${api(pub.id)}?fields=permalink&access_token=${encodeURIComponent(token)}`);
    url = m.permalink;
  } catch { /* permalink is nice to have */ }
  return { id: pub.id, url };
}
