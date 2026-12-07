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
2. DMs them: "Follow @hiddenstack.tech, then reply DONE here and I will send you the link."
3. When they reply, it checks whether they follow. If they do, it sends the link.
   If not, it nudges them up to 2 times, then sends the link anyway so nobody is
   left angry. To change that, edit `max_nudges` in `scripts/comment-dm.mjs`.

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
24-hour window. Who was answered is saved in `dm-state.json`, so nobody gets
the same DM twice.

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

### 2. Instagram

Needs a Creator or Business Instagram account.

1. Go to developers.facebook.com, then **My Apps**, then **Create app**, and pick
   the use case for managing messaging and content on Instagram.
2. In the app, open **Instagram**, then **API setup with Instagram login**.
3. Under **Generate access tokens**, add @hiddenstack.tech and click **Generate token**.
   You get a long-lived token that lasts 60 days.
4. Save it to GitHub yourself. The command asks for the value and hides it:

   ```
   & "C:\Program Files\GitHub CLI\gh.exe" secret set IG_ACCESS_TOKEN
   ```

You do not need App Review: the app is in development mode and posts only to
your own account.

### 3. Auto-refresh for the Instagram token

1. On github.com go to **Settings**, then **Developer settings**, then
   **Fine-grained tokens**, and create a token for only the `hiddenstack-media`
   repo with **Secrets: Read and write**.
2. Save it:

   ```
   & "C:\Program Files\GitHub CLI\gh.exe" secret set GH_SECRETS_PAT
   ```

The **Refresh Instagram token** workflow then renews the Instagram token every
Monday, so it never expires.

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
- `scripts/comment-dm.mjs` answers keyword comments (run by `.github/workflows/comment-dm.yml`)
- `.github/workflows/refresh-instagram-token.yml` renews the Instagram token weekly
