// Adds a finished reel to the upload queue. Run on your PC ONLY after the
// post, platforms, date and ET time are approved.
//
//   node scripts/add-post.mjs --reel "../Insta/Reel 19 - OpenAI missed Nvidia paid" \
//     --slug reel-19-openaimiss --at "2026-12-07 12:30" --platforms instagram,youtube --approved [--push]
//
// Reads <reel>/caption.txt (IG caption + "YouTube title:" / "YouTube tags:" / "YouTube description:" /
// "Pinned comment:" lines; the pinned comment is stored for the user to post and pin by hand),
// the cover (COVER.png) and the "* FINAL.mp4". The video goes to a GitHub Release
// (reels are ~90 MB, too close to GitHub's 100 MB file limit); post.json and the
// cover go into queue/<slug>/.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { QUEUE, ROOT, zonedToUtc, writePost } from './lib.mjs';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith('--')) args[a.slice(2)] = true;
  else { args[a.slice(2)] = next; i++; }
}

const fail = (m) => { console.error(`add-post: ${m}`); process.exit(1); };
if (!args.reel || !args.slug || !args.at) fail('need --reel, --slug and --at "YYYY-MM-DD HH:MM" (ET)');
if (!/^[a-z0-9-]+$/.test(args.slug)) fail('--slug: lowercase letters, digits and dashes only');
if (args.approved !== true) fail('add --approved only after the post, platforms, date and ET time were approved');

const reelDir = path.resolve(args.reel);
const tz = args.tz || 'America/New_York';
const due = zonedToUtc(args.at, tz);
if (due < new Date()) fail(`--at ${args.at} ${tz} is in the past`);
const platforms = String(args.platforms || 'instagram,youtube').split(',').map((s) => s.trim()).filter(Boolean);

const files = fs.readdirSync(reelDir);
const video = args.video ? path.resolve(args.video) : path.join(reelDir, files.find((f) => /FINAL\.mp4$/i.test(f)) || '');
if (!fs.existsSync(video) || !video.endsWith('.mp4')) fail(`no "* FINAL.mp4" in ${reelDir} (or pass --video)`);
// Cover: "COVER.png", or the Insta folder's usual "Reel NN - COVER.png".
const coverName = files.find((f) => /^cover\.png$/i.test(f)) || files.find((f) => /(^|[\s_-])cover\.png$/i.test(f));
if (!coverName) console.warn(`warning: no cover PNG in ${reelDir}; the post goes out without a custom cover`);
const captionFile = path.join(reelDir, 'caption.txt');
if (!fs.existsSync(captionFile)) fail(`no caption.txt in ${reelDir}`);

// Split caption.txt into IG caption and YouTube fields.
// Optional comment-to-DM lines: "DM keyword: CHIPS", "DM link: https://...",
// "DM message: ..." (only for the follow-first link message, use {link}).
let ytTitle = '';
let ytTags = [];
let ytDesc = '';
let pinned = '';
const dm = {};
const captionLines = [];
for (const line of fs.readFileSync(captionFile, 'utf8').replace(/\r/g, '').split('\n')) {
  const t = line.match(/^YouTube title:\s*(.+)$/i);
  const g = line.match(/^YouTube tags:\s*(.+)$/i);
  const d = line.match(/^DM (keyword|link|message):\s*(.+)$/i);
  const yd = line.match(/^YouTube description:\s*(.+)$/i);
  const pc = line.match(/^Pinned comment:\s*(.+)$/i);
  if (yd) ytDesc = yd[1].trim();
  else if (pc) pinned = pc[1].trim();
  else if (t) ytTitle = t[1].trim();
  else if (g) ytTags = g[1].split(',').map((s) => s.trim()).filter(Boolean);
  else if (d) dm[d[1].toLowerCase()] = d[2].trim();
  else captionLines.push(line);
}
if (dm.keyword && !dm.link) fail('caption.txt has "DM keyword:" but no "DM link:"');
if (dm.link && !/^https?:\/\//.test(dm.link)) fail('"DM link:" must start with http');
const caption = captionLines.join('\n').trim();
if (!caption) fail('caption.txt has no caption text');
if (platforms.includes('youtube') && !ytTitle) fail('caption.txt needs a "YouTube title:" line');
if (caption.length > 2200) fail(`Instagram caption is ${caption.length} chars, max 2200`);
const hashtags = (caption.match(/#\w+/g) || []).length;
// Instagram caps reels at 5 hashtags (since Dec 2025); distribution playbook 2026-12-12.
if (hashtags > 5) fail(`Instagram allows 5 hashtags per reel, caption has ${hashtags}`);

const dir = path.join(QUEUE, args.slug);
if (fs.existsSync(dir)) fail(`queue/${args.slug} already exists`);
fs.mkdirSync(dir, { recursive: true });
if (coverName) fs.copyFileSync(path.join(reelDir, coverName), path.join(dir, 'cover.png'));

const tag = `video-${args.slug}`;
const post = {
  publish_at: args.at,
  timezone: tz,
  platforms,
  approved: true,
  approved_at: new Date().toISOString(),
  caption,
  youtube: { title: ytTitle, tags: ytTags, ...(ytDesc ? { description: ytDesc } : {}), privacy: 'public', category_id: '28' },
  pinned_comment: pinned || null,
  instagram: { share_to_feed: true },
  dm: dm.keyword
    ? { keyword: dm.keyword.split(',').map((s) => s.trim()).filter(Boolean), link: dm.link, ...(dm.message ? { link_message: dm.message } : {}) }
    : null,
  video: 'reel.mp4',
  video_release: tag,
  cover: coverName ? 'cover.png' : null,
  status: {},
};
writePost(path.join(dir, 'post.json'), post);
console.log(`queued queue/${args.slug} for ${args.at} ${tz} (${due.toISOString()}) on ${platforms.join(' + ')}`);
if (pinned) console.log(`pinned comment to post and pin after it goes live:\n  ${pinned}`);

const ghBin = process.env.GH_BIN || (process.platform === 'win32' ? 'C:\\Program Files\\GitHub CLI\\gh.exe' : 'gh');
const run = (bin, a) => execFileSync(bin, a, { cwd: ROOT, stdio: 'inherit' });

if (args.push) {
  // Upload the video as a release asset named reel.mp4.
  const tmp = path.join(dir, 'reel.mp4');
  fs.copyFileSync(video, tmp);
  try {
    run(ghBin, ['release', 'create', tag, tmp, '--title', `Video: ${args.slug}`, '--notes', 'Source video for the auto-uploader.']);
  } finally {
    fs.rmSync(tmp);
  }
  run('git', ['add', path.join('queue', args.slug)]);
  run('git', ['commit', '-m', `Queue ${args.slug} for ${args.at} ET`]);
  run('git', ['push']);
  console.log('pushed. The publish workflow posts it at the set time.');
} else {
  // Preview only: show what would be queued, then undo.
  console.log(JSON.stringify(post, null, 2));
  fs.rmSync(dir, { recursive: true });
  console.log(`preview only, nothing queued. Video: ${video}. Run again with --push to queue it.`);
}
