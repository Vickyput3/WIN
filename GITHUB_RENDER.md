# Deploy with GitHub + Render (permanent, free, no PC needed)

The site is plain static files, so GitHub stores the code and Render serves it on a permanent `*.onrender.com` URL that auto-updates whenever you push.

## 1. Create the GitHub repo
1. Sign in at https://github.com/new (create a free account if needed).
2. Repository name: `uno-lado` (public or private — Render works with both), leave everything else default, click **Create repository**.
3. Click **uploading an existing file** (or **Add file → Upload files**).
4. Drag in **everything inside this `uno-web` folder** — `index.html`, `styles.css`, `app.js`, `engine.js`, `favicon.svg`, `mqtt.min.js`, `render.yaml`, `README.md`, and `GITHUB_RENDER.md`. All files go at the repo root.
5. Click **Commit changes**.

## 2. Create the Render static site
1. Sign in at https://dashboard.render.com (you can use **GitHub** to sign in with the same account).
2. Click **New + → Static Site**.
3. Connect your `uno-lado` repository → **Connect**.
4. Render detects `render.yaml` automatically. Confirm:
   - **Build Command:** (blank)
   - **Publish Directory:** `.` (root)
5. Click **Create Static Site**. In ~1 minute you get a permanent link like `https://uno-lado.onrender.com`.

## 3. Play on two phones
Open that `onrender.com` link on both phones. Phone 1 creates a room and taps **Copy invite link**; Phone 2 opens the link, enters their name, and taps **Join**.

Any future edits committed to GitHub redeploy automatically on Render.
