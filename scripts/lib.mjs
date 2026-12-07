// Shared helpers for the Hidden Stack auto-uploader. Node 20+, no dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const QUEUE = path.join(ROOT, 'queue');
export const DONE = path.join(ROOT, 'published');

export const log = (...a) => console.log(new Date().toISOString(), ...a);

/** Convert a wall-clock time like "2026-12-07 10:00" in an IANA zone to a UTC Date. */
export function zonedToUtc(local, timeZone = 'America/New_York') {
  const m = String(local).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/);
  if (!m) throw new Error(`publish_at must look like "2026-12-07 10:00", got "${local}"`);
  const [, y, mo, d, h, mi] = m.map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  // Offset of the zone at that instant (two passes handle DST edges).
  let guess = asUtc;
  for (let i = 0; i < 2; i++) guess = asUtc - zoneOffsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

function zoneOffsetMs(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return wall - Math.floor(date.getTime() / 1000) * 1000;
}

export function readPost(dir) {
  const file = path.join(dir, 'post.json');
  return { file, post: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

export function writePost(file, post) {
  fs.writeFileSync(file, JSON.stringify(post, null, 2) + '\n');
}

export function listQueue() {
  if (!fs.existsSync(QUEUE)) return [];
  return fs.readdirSync(QUEUE, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(QUEUE, d.name, 'post.json')))
    .map((d) => path.join(QUEUE, d.name));
}

export function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing secret ${name}. See AUTOMATION.md.`);
  return v;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function http(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!res.ok) {
    const msg = body?.error?.message || body?.error_description || text.slice(0, 400);
    throw new Error(`${opts.method || 'GET'} ${url.split('?')[0]} -> ${res.status}: ${msg}`);
  }
  return { res, body };
}
