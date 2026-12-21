# Painsmith

*Workouts forged to hurt.*

An invite-only web app that builds creative bike and run workouts with Claude.
Bike workouts go to Zwift (via an Intervals.icu push or a `.zwo` download). Run workouts get VDOT paces and can go to a watch through Intervals.icu.

- **Front end:** plain HTML, CSS and JavaScript in `web/` with no build step. It works on phones and computers and can be added to a home screen.
- **Back end:** Supabase (free tier) handles sign-in, the database and three edge functions.
- **AI:** the Anthropic API. This is the only part that costs money, usually a few cents per workout.

```
web/                      Static site (host anywhere)
  config.js               <- put your Supabase URL + anon key here
  js/vdot.js              VDOT + training paces (Daniels formulas)
  js/workout.js           Totals, fitting the workout to the requested length
  js/export.js            .zwo and Intervals.icu text
  js/app.js               The app
  js/fx.js                Sparkles, waves, page transitions and spark bursts
  vendor/                 tsParticles confetti bundle (MIT), served locally
supabase/
  migrations/001_init.sql Tables + row level security
  migrations/002_grants.sql Table privileges for the API roles
  functions/
    generate-workout/     Calls Claude, enforces a daily cap
    push-intervals/       Sends a workout to the user's Intervals.icu calendar
    admin-users/          Lets you add, reset and remove users
tests/test.mjs            node tests/test.mjs (Node 22.18+)
```

## Setup (about 20 minutes)

### 1. Supabase project
1. Create a free project at supabase.com.
2. In **Authentication → Sign In / Providers**, turn **off** "Allow new users to sign up". Leave the Email provider enabled. With signups off, only you can create accounts.
3. In **SQL Editor**, paste in `supabase/migrations/001_init.sql` and run it, then do the same with `supabase/migrations/002_grants.sql`. Both are safe to run again.

### 2. Make yourself the admin
1. In **Authentication → Users → Add user → Create new user**, enter `russell@workouts.example.com` (or a real email) and a password. Tick **Auto confirm**.
   You can then sign in with just `russell`, because the app adds `@workouts.example.com` to usernames. Change `USERNAME_DOMAIN` in `config.js` if you want a different domain.
2. In the SQL Editor, run:
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'russell@workouts.example.com';
   ```

### 3. Anthropic API key
Create a key at console.anthropic.com and add a few dollars of credit.

### 4. Deploy the edge functions (from this folder)
```bash
npx supabase login
npx supabase link --project-ref YOUR-PROJECT-REF
npx supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
# optional:
npx supabase secrets set DAILY_LIMIT=30 ANTHROPIC_MODEL=claude-sonnet-5-5
npx supabase functions deploy generate-workout
npx supabase functions deploy push-intervals
npx supabase functions deploy admin-users
```
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to functions automatically.

### 5. Point the site at Supabase
Edit `web/config.js` with the project URL and the **anon** (or **publishable**) key from **Project Settings → API**.
Never put the service role key in `web/`.

### 6. Host the site (free)
You can use any of these:
- **Netlify Drop:** drag the `web` folder onto app.netlify.com/drop.
- **Cloudflare Pages / Vercel:** connect a GitHub repo and set the output directory to `web` with no build command.
- **GitHub Pages:** publish the `web` folder.

To try it locally, run `npx serve web` and open the URL it prints.

### 7. Add friends
Sign in, open **Users** and choose **Add a friend**. The app creates the account and copies the link, username and password to your clipboard so you can text them. Friends can change their password in **Settings**.

## Zwift and watch sync (each user does this once)
1. Make a free Intervals.icu account.
2. On its **Connections** page, connect Zwift. For runs, also connect Garmin, Coros or another watch platform and turn on uploading planned workouts.
3. In Intervals.icu go to **Settings → Developer Settings** and copy the Athlete ID and API key into this app's **Settings**, then tap **Test connection**.

After that, **Send to Zwift** puts the ride on their Intervals.icu calendar. Intervals.icu forwards it to Zwift, where it appears under "For You" or **Workouts → Custom → Intervals.icu**.

Without Intervals.icu, use **Download .zwo** and put the file in `Documents/Zwift/Workouts/<Zwift ID>/` on a Mac or PC.

## How workouts are generated
- The coaching knowledge lives in `supabase/functions/generate-workout/coaching-guide.ts`. It covers philosophy, recovery rules, warmups and a playbook for each focus. Edit that file to change how sessions are designed, then redeploy. It's sent as a cached system prompt, so the length adds little cost.
- Claude fills in a `plan` field (purpose, recovery logic, arithmetic) before building the steps. The plan is saved with each workout.
- The app sends the sport, focus, length, the runner's paces and any note to `generate-workout`.
- Claude replies through a strict JSON tool schema with steps, repeats (one level of nesting is allowed) and targets.
  - Bike targets are fractions of FTP.
  - Run targets are named paces: easy, marathon, threshold, interval, repetition, fast_rep, sprint, jog or walk.
- Each request includes a random "creative spark", your 700/500/300/100 workout as a style example, and the user's last 8 workout titles so Claude avoids repeats.
- Claude designs the session to the requested total. The app only fine-tunes:
  - Runs: it adjusts warmup (0.75–3 mi) and cooldown (0.5–2.5 mi) first, then changes the main set by at most about 50%.
  - Bikes: it adjusts sets, then warmup and cooldown, then interval length. Sprint efforts are never stretched.
  - If a run can't reach the total without cutting recoveries, it shows a note instead of padding with easy miles.
- Bike sprints are exported as ERG-off free-ride blocks so riders can go all out.
- "Surprise me" lets Claude choose the focus and length. Choosing it for the sport picks bike or run at random.

## Costs and limits
- **Supabase free tier:** plenty for a group of friends. Free projects pause after a week with no use, and you can unpause them from the dashboard.
- **Claude:** usually a few cents per workout on Sonnet. `DAILY_LIMIT` caps generations per user per day (default 30).
- **Intervals.icu API:** free. Each user's own key allows 5,000 calls a day.

## Security notes
- Every table uses row level security, so users only see their own workouts and settings.
- Each user's Intervals.icu API key is stored in their profile row. Only they and the server functions can read it.
- Only users in the `admins` table can use the Users page or the `admin-users` function.
