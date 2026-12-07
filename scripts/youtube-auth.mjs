// One-time YouTube sign-in. Run on your PC:
//   node scripts/youtube-auth.mjs path\to\client_secret_XXXX.json
// Opens Google sign-in, then saves YT_CLIENT_ID, YT_CLIENT_SECRET and
// YT_REFRESH_TOKEN straight into the repo's GitHub Secrets. Tokens are never printed.
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { ROOT } from './lib.mjs';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('usage: node scripts/youtube-auth.mjs <client_secret.json downloaded from Google Cloud>');
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
const { client_id, client_secret } = cfg.installed || cfg.web || {};
if (!client_id) { console.error('That file has no "installed" client. Pick "Desktop app" when making the OAuth client.'); process.exit(1); }

const PORT = 8765;
const redirect = `http://127.0.0.1:${PORT}`;
const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id, redirect_uri: redirect, response_type: 'code', access_type: 'offline', prompt: 'consent',
  scope: 'https://www.googleapis.com/auth/youtube.upload',
});

const ghBin = process.env.GH_BIN || (process.platform === 'win32' ? 'C:\\Program Files\\GitHub CLI\\gh.exe' : 'gh');
const setSecret = (name, value) =>
  execFileSync(ghBin, ['secret', 'set', name, '--body', value], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });

const server = http.createServer(async (req, res) => {
  const code = new URL(req.url, redirect).searchParams.get('code');
  if (!code) { res.end('No code. Close this tab and try again.'); return; }
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id, client_secret, redirect_uri: redirect, grant_type: 'authorization_code' }),
    });
    const tok = await r.json();
    if (!tok.refresh_token) throw new Error(tok.error_description || 'Google returned no refresh token');
    setSecret('YT_CLIENT_ID', client_id);
    setSecret('YT_CLIENT_SECRET', client_secret);
    setSecret('YT_REFRESH_TOKEN', tok.refresh_token);
    res.end('Done. YouTube secrets saved to GitHub. You can close this tab.');
    console.log('Saved YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN to GitHub Secrets.');
  } catch (e) {
    res.end('Failed: ' + e.message);
    console.error('Failed:', e.message);
    process.exitCode = 1;
  }
  server.close();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Opening Google sign-in. Sign in with the account that owns the YouTube channel.');
  console.log('If no browser opens, paste this link:\n' + authUrl);
  const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', authUrl.replace(/&/g, '^&')]] : ['xdg-open', [authUrl]];
  spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref();
});
