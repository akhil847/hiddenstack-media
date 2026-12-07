// Builds dm-rules.json, the keyword list the instant DM worker reads.
// Sources: published/<slug>/post.json ("dm" + Instagram media id) and dm-config.json.
// Run by publish.mjs on every run; can also be run by hand.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, DONE } from './lib.mjs';

export function buildDmRules() {
  const cfgFile = path.join(ROOT, 'dm-config.json');
  const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
  const out = { defaults: cfg.defaults || {}, by_media_id: {}, by_permalink: {} };

  for (const p of cfg.posts || []) {
    if (p.permalink && p.keyword) {
      const { permalink, ...rule } = p;
      out.by_permalink[permalink.replace(/\?.*$/, '').replace(/\/$/, '')] = rule;
    }
  }
  if (fs.existsSync(DONE)) {
    for (const slug of fs.readdirSync(DONE).sort()) {
      const f = path.join(DONE, slug, 'post.json');
      if (!fs.existsSync(f)) continue;
      const post = JSON.parse(fs.readFileSync(f, 'utf8'));
      const id = post.status?.instagram?.id;
      if (id && post.dm?.keyword) out.by_media_id[String(id)] = { slug, ...post.dm };
    }
  }

  const file = path.join(ROOT, 'dm-rules.json');
  const text = JSON.stringify(out, null, 2) + '\n';
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildDmRules();
  console.log(`dm-rules.json: ${Object.keys(r.by_media_id).length} by media id, ${Object.keys(r.by_permalink).length} by link`);
}
