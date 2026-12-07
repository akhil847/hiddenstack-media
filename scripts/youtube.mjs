// YouTube Data API v3 upload (resumable). Free quota: ~6 uploads/day per project.
import fs from 'node:fs';
import { http, need, log } from './lib.mjs';

async function accessToken() {
  const { body } = await http('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: need('YT_CLIENT_ID'),
      client_secret: need('YT_CLIENT_SECRET'),
      refresh_token: need('YT_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
  });
  return body.access_token;
}

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function tagsWithin500(tags = []) {
  const out = [];
  let len = 0;
  for (const t of tags) {
    const cost = t.length + (t.includes(' ') ? 2 : 0) + (out.length ? 1 : 0);
    if (len + cost > 500) break;
    out.push(t);
    len += cost;
  }
  return out;
}

export async function uploadYouTube({ videoPath, coverPath, post }) {
  const yt = post.youtube || {};
  const token = await accessToken();
  const size = fs.statSync(videoPath).size;
  const meta = {
    snippet: {
      title: clip((yt.title || post.title || 'The Hidden Stack').replace(/[<>]/g, ''), 100),
      description: clip((yt.description || post.caption || '').replace(/[<>]/g, ''), 5000),
      tags: tagsWithin500(yt.tags || []),
      categoryId: String(yt.category_id || '28'),
    },
    status: {
      privacyStatus: yt.privacy || 'public',
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: yt.synthetic_media ?? true,
    },
  };

  const init = await http(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=UTF-8',
        'x-upload-content-type': 'video/mp4',
        'x-upload-content-length': String(size),
      },
      body: JSON.stringify(meta),
    },
  );
  const uploadUrl = init.res.headers.get('location');
  if (!uploadUrl) throw new Error('YouTube gave no upload URL');

  log(`YouTube: uploading ${(size / 1e6).toFixed(1)} MB`);
  const { body: video } = await http(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': 'video/mp4', 'content-length': String(size) },
    body: fs.readFileSync(videoPath),
  });

  // Custom thumbnail: needs a phone-verified channel. Best effort only.
  if (coverPath && fs.existsSync(coverPath) && yt.set_thumbnail !== false) {
    try {
      await http(
        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${video.id}&uploadType=media`,
        { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' }, body: fs.readFileSync(coverPath) },
      );
    } catch (e) {
      log(`YouTube thumbnail skipped: ${e.message}`);
    }
  }

  return {
    id: video.id,
    url: `https://youtube.com/shorts/${video.id}`,
    privacy: video.status?.privacyStatus,
  };
}
