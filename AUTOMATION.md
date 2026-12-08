# Auto-uploader

Free replacement for Metricool scheduling. GitHub Actions checks `queue/` every
15 minutes and posts each approved reel to Instagram and YouTube when its time
comes. Your PC can be off.

## How a reel gets posted

1. The reel is finished and you approve the post, platforms, date and ET time.
2. On your PC:

   ```
   node scripts/add-post.mjs --reel "../Insta/Reel 20 - Name" --slug reel-20-name --at "2026-12-08 12:30" --platforms instagram,youtube --approved --push
   ```

   Without `--push` it only shows a preview. With `--push` it:
   - uploads the `* FINAL.mp4` as a GitHub Release named `video-<slug>` (reels are about 90 MB, too close to GitHub's 100 MB file limit for the repo itself)
   - writes `queue/<slug>/post.json` and `cover.png` from `caption.txt` and `COVER.png`
   - commits and pushes
3. At the set time, the **Publish reels** workflow uploads the reel, saves the
   links in `post.json`, and moves the folder to `published/<slug>/`.

`caption.txt` is read like this: the `YouTube title:` and `YouTube tags:` lines
go to YouTube, and everything else is the Instagram caption and YouTube description.

## Comment-to-DM (follow first)

When someone comments a reel's keyword, the **Comment to DM** workflow runs
every 15 minutes and does this:

1. Replies under the comment, for example "Sent you a DM 📩".
2. DMs them: "Follow @the.hiddenstack, then reply DONE here and I will send you the link."
3. When they reply, it checks whether they follow. If they do, it sends the link.
   If not, it nudges them up to 2 times, then sends the link anyway so nobody is
   left angry. To change that, set `"max_nudges"` under `defaults` in `dm-config.json`.

To turn it on for a reel, add these lines to its `caption.txt` before queueing:

```
DM keyword: CHIPS
DM link: https://youtube.com/...
```

You can list several keywords separated by commas. Keywords match as whole
words in any case, so "chips", "CHIPS!" and "chips please" all count. The caption
or the voice should tell people which word to comment.

For reels posted before this, add them to `dm-config.json`:

```json
"posts": [
  { "permalink": "https://www.instagram.com/reel/XXXX/", "keyword": ["CHIPS"], "link": "https://..." }
]
```

Use `"mode": "soft"` on a post to send the link at once, with a follow ask.

**Needs:** In the Instagram app, go to Settings, then Messages and story replies,
then Message controls, then Connected tools, and turn on **Allow access to
messages**. The token must include `instagram_business_manage_comments` and
`instagram_business_manage_messages`.

**Limits:** Instagram allows one private DM per comment, within 7 days of the
comment. The follow check and link need the person to reply, which opens a
24-hour window.

### Instant replies: the Cloudflare worker

The bot runs on Cloudflare Workers (free plan), in `dm-worker/`. Instagram sends
it a webhook the moment someone comments or DMs, and it answers in about a
second. It reads the keywords from `dm-rules.json`, which the publish workflow
rebuilds from `published/*/post.json` and `dm-config.json`.

The GitHub workflow **Comment to DM (backup)** does the same job slowly. Run it
by hand only if the worker was down. Do not schedule it while the worker is live.

**One-time setup:**

1. Make a free account at dash.cloudflare.com.
2. In PowerShell, go to the `hiddenstack-media\dm-worker` folder, then run:

   ```
   npx wrangler login
   npx wrangler kv namespace create DM
   ```

   Paste the `id` it prints into `wrangler.toml` where it says `PASTE_KV_ID_HERE`.
3. Save 3 secrets. Each command asks for the value and hides it:

   ```
   npx wrangler secret put IG_ACCESS_TOKEN
   npx wrangler secret put APP_SECRET
   npx wrangler secret put VERIFY_TOKEN
   ```

   - `IG_ACCESS_TOKEN`: the same Instagram token as in GitHub.
   - `APP_SECRET`: in the Meta app, open **App settings**, then **Basic**, then
     **App secret**. Use the Instagram app secret if the Instagram setup page
     shows its own.
   - `VERIFY_TOKEN`: any long random word you make up. You type it again in step 5.
4. Run `npx wrangler deploy`. It prints the worker's address, like
   `https://hiddenstack-dm.<name>.workers.dev`.
5. In the Meta app's Instagram setup page, under **Configure webhooks**:
   - **Callback URL:** the worker address plus `/webhook`
   - **Verify token:** the same word as `VERIFY_TOKEN`
   - Click **Verify and save**, then subscribe to `comments` and `messages`.
   - Switch **Webhook Subscription** on for the account in step 2.
   - **Publish the app** (left menu, **Publish**). While it is unpublished, Meta
     only sends alerts for accounts with a role on the app.
6. Test: comment `HSTEST` on reel DgoHDFUBuUy from another account (a test
   rule in `dm-config.json`). The DM should arrive within seconds.

This was set up and tested live on 2026-12-07: the DM came in about 1 second,
and the link came after Done.

**Watch it live:** run `npx wrangler tail` in `dm-worker` to see each comment
and DM as it happens.

## Checking and fixing

- **Did it post?** Look at `published/<slug>/post.json`. It has the links.
- **A failure** turns the workflow run red, and GitHub emails you. The error is in
  `queue/<slug>/post.json` under `status`. Each platform gets 3 tries, then stops.
  After fixing the cause, set `attempts` back to `0` for that platform and push.
- **Test without posting:** Actions tab, then **Publish reels**, then **Run workflow**
  with "Only show what would be posted" ticked.
- **Post one now:** run it with the slug filled in, "force" ticked and dry run unticked.
- **Timing:** GitHub can start scheduled runs 5 to 20 minutes late.
- **Cancel a post:** delete `queue/<slug>/` and push.

## One-time setup (about 30 minutes)

You do these steps yourself. Keys go only into GitHub Secrets, never into files
or chat.

### 1. YouTube

1. Go to console.cloud.google.com and create a project, for example "hiddenstack-uploader".
2. Go to **APIs & Services**, then **Library**, and enable **YouTube Data API v3**.
3. Go to **OAuth consent screen**: pick **External**, fill in the app name and your
   email, and add yourself as a test user.
4. Click **Publish app** to move it to "In production". Without this, Google stops
   the sign-in working after 7 days. Google will show an "unverified app" warning
   when you sign in. That is fine for your own account.
5. Go to **Credentials**, then **Create credentials**, then **OAuth client ID**, and
   pick type **Desktop app**. Download the JSON file.
6. In this folder run:

   ```
   node scripts/youtube-auth.mjs "C:\Users\AK\Downloads\client_secret_XXXX.json"
   ```

   Sign in with the account that owns the channel. The script saves the three
   YouTube secrets to GitHub by itself and never prints them.
7. **Important:** Google keeps videos from a new, unaudited API project as
   **private**. Send the free audit form ("YouTube API Services - Audit and Quota
   Extension Form"). Approval can take a few weeks. Until then, each Short uploads
   as private, and you switch it to public in YouTube Studio with one tap.

### 2. Instagram (done 2026-12-06)

Needs a Creator or Business Instagram account. The token is the never-expiring
business kind from Meta's **Unified login**, so it needs no refresh.

1. At developers.facebook.com, create an app with the Instagram use case and
   connect a Business portfolio.
2. Under **App roles**, then **Roles**, add the Instagram account as an
   **Instagram Tester**, then accept the invite on instagram.com.
3. On the Instagram API setup page, create a configuration in step 1 (General,
   system-user token, never expires, Instagram account).
4. In step 2, add the account, click **Generate token**, and save it:

   ```
   & "C:Program FilesGitHub CLIgh.exe" secret set IG_ACCESS_TOKEN
   ```

5. Save the account ID shown under the name as the `IG_USER_ID` secret.

This token works on `graph.facebook.com`, which is what the scripts and the
worker use. If you ever switch to an Instagram-login token (starts with
`IGAA`), set `IG_GRAPH_HOST=graph.instagram.com` in the workflows and
`IG_HOST` in `dm-worker/wrangler.toml`, and run the **Refresh Instagram
token** workflow weekly. That needs a `GH_SECRETS_PAT` secret with
"Secrets: Read and write" on this repo.

### 3. Check the keys

Run the **Check keys** workflow in the Actions tab. It tests YouTube and
Instagram, posts nothing and shows no keys.

### 4. First test

Run **Publish reels** by hand with dry run ticked, then queue one real reel.

## Limits

- YouTube: about 6 uploads a day on the free quota.
- Instagram: up to 50 posts in 24 hours through the API.
- GitHub Actions: free for public repos.

## Files

- `scripts/publish.mjs` posts due reels (run by `.github/workflows/publish.yml`)
- `scripts/youtube.mjs`, `scripts/instagram.mjs` handle each platform's upload
- `scripts/add-post.mjs` queues a finished reel
- `scripts/youtube-auth.mjs` does the one-time YouTube sign-in
- `dm-worker/` answers keyword comments instantly on Cloudflare
- `scripts/dm-rules.mjs` builds `dm-rules.json` for the worker
- `scripts/comment-dm.mjs` is the slow backup bot (`.github/workflows/comment-dm.yml`, manual only)
- `.github/workflows/refresh-instagram-token.yml` renews the Instagram token weekly

### Reliable post times: the worker starts the publish job

GitHub's own `*/15` schedule often skips runs (on Dec 7 it ran only twice, and Reel 21 missed 7:30 PM).
So the Cloudflare worker also runs at minutes 2, 17, 32 and 47 of every hour and asks GitHub to start
"Publish reels" (a real run, `dry_run: false`). It needs one secret:

1. On GitHub: Settings > Developer settings > Fine-grained tokens > Generate new token.
   Repository access: only `hiddenstack-media`. Permissions: Actions: Read and write. Pick a long expiry.
2. In PowerShell, in `hiddenstack-media\dm-worker`, run `npx wrangler secret put GH_TOKEN` and paste the token.

Without the secret the worker logs "publish kick skipped" and nothing else changes. When the token
expires, make a new one and repeat step 2.
