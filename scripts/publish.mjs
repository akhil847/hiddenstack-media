// Posts every approved, due reel in queue/ to its platforms.
// Run by .github/workflows/publish.yml every 15 minutes.
//   DRY_RUN=1  print what would happen, upload nothing
//   ONLY=<slug> handle one post; FORCE=1 ignore its publish time
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { listQueue, readPost, writePost, zonedToUtc, DONE, log } from './lib.mjs';
import { uploadYouTube } from './youtube.mjs';
import { uploadInstagram } from './instagram.mjs';
import { buildDmRules } from './dm-rules.mjs';

const DRY = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const ONLY = process.env.ONLY || '';
const FORCE = process.env.FORCE === '1' || process.env.FORCE === 'true';
const MAX_ATTEMPTS = 3;
const uploaders = { youtube: uploadYouTube, instagram: uploadInstagram };

function gh(args) {
  const bin = process.env.GH_BIN || 'gh';
  return execFileSync(bin, args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString();
}

function ensureVideo(dir, post) {
  const videoPath = path.join(dir, post.video || 'reel.mp4');
  if (fs.existsSync(videoPath)) return videoPath;
  if (!post.video_release) throw new Error(`No video file and no video_release in ${dir}`);
  log(`Downloading video from release ${post.video_release}`);
  gh(['release', 'download', post.video_release, '--pattern', path.basename(videoPath), '--dir', dir, '--clobber']);
  return videoPath;
}

// Public link to the video in its GitHub release (Instagram fetches it itself).
function videoUrl(post) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !post.video_release) return null;
  return `https://github.com/${repo}/releases/download/${post.video_release}/${post.video || 'reel.mp4'}`;
}

function coverUrl(slug, post) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !post.cover) return null;
  const ref = process.env.GITHUB_SHA || 'main';
  return `https://raw.githubusercontent.com/${repo}/${ref}/queue/${slug}/${post.cover}`;
}

let failures = 0;
const now = new Date();

for (const dir of listQueue()) {
  const slug = path.basename(dir);
  if (ONLY && slug !== ONLY) continue;
  const { file, post } = readPost(dir);

  if (post.approved !== true) { log(`${slug}: not approved, skipped`); continue; }
  const due = zonedToUtc(post.publish_at, post.timezone || 'America/New_York');
  if (!FORCE && due > now) { log(`${slug}: due ${due.toISOString()}, waiting`); continue; }

  post.status ||= {};
  const todo = (post.platforms || []).filter((p) => !post.status[p]?.done);

  if (DRY) {
    log(`${slug}: DRY RUN, would post to ${todo.join(', ') || 'nothing'} (due ${due.toISOString()})`);
    continue;
  }

  let videoPath;
  for (const p of todo) {
    const st = (post.status[p] ||= { attempts: 0 });
    // Already failed 3 times: stay quiet so the run is not red every 15 min.
    // Fix the problem, then set attempts back to 0 in post.json to retry.
    if (st.attempts >= MAX_ATTEMPTS) { log(`${slug}/${p}: gave up after ${st.attempts} tries`); continue; }
    if (!uploaders[p]) { st.error = `unknown platform ${p}`; failures++; continue; }
    st.attempts++;
    try {
      videoPath ||= ensureVideo(dir, post);
      const result = await uploaders[p]({
        videoPath,
        coverPath: post.cover ? path.join(dir, post.cover) : null,
        coverUrl: coverUrl(slug, post),
        videoUrl: videoUrl(post),
        post,
      });
      Object.assign(st, { done: true, at: new Date().toISOString(), ...result });
      delete st.error;
      log(`${slug}/${p}: posted ${result.url || result.id}`);
    } catch (e) {
      st.error = e.message;
      failures++;
      log(`${slug}/${p}: FAILED (${st.attempts}/${MAX_ATTEMPTS}) ${e.message}`);
    }
    writePost(file, post);
  }

  if (videoPath && fs.existsSync(videoPath)) fs.rmSync(videoPath);
  if ((post.platforms || []).every((p) => post.status[p]?.done)) {
    fs.mkdirSync(DONE, { recursive: true });
    fs.renameSync(dir, path.join(DONE, slug));
    log(`${slug}: all platforms done, moved to published/`);
  }
}

// Keep the instant DM worker's keyword list current.
if (!DRY) buildDmRules();

if (failures) {
  log(`${failures} upload(s) failed. See queue/*/post.json status.`);
  process.exit(1);
}
