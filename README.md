# Guess the Gift 🎁

**Play it:** [guessthegift.joesgamingserver.com](https://guessthegift.joesgamingserver.com) (new families need an invite code)

<p align="center">
  <img src="docs/play.png" width="290" alt="A kid's game: the calendar shows 12 sleeps until Christmas, a wrapped present, the guess box and an icy 'Brrr, cold!' reaction">
  &nbsp;
  <img src="docs/closest.png" width="290" alt="Who's playing screen with a colored bar for each child showing who is getting closest to their gift">
</p>

A Contexto-style Christmas game for kids. Any number of families can share one site: each family signs in with its own name and password and only ever sees its own kids and progress. Inside a family, each kid has a secret present and a PIN. Every day until Christmas they get a few guesses, and each guess gets a number: **#1 is the gift itself**, and smaller numbers are closer. The present on screen opens a little more as they get warmer, and the welcome screen charts who's getting closest.

The gifts and PINs stay on your server. The kids' browsers only ever see their own family's names, guesses and scores.

## Quick start

```bash
cp .env.example .env
nano .env                       # set SIGNUP_CODE, pick a scorer and add its API key (see below)
docker compose up -d
```

The image is built by GitHub Actions on every push and published to `ghcr.io/jrl1644/guessthegift`. The compose file uses `:latest` with `pull_policy: always`, so every redeploy (including from Arcane, Portainer or Dockge) runs the newest version. You only need `docker-compose.yml` and `.env` on the server. To build from source instead: `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

Open `http://<your-server>:8080` (or whatever `PORT` you set in `.env`), tap **Create a new family**, and enter a family name, a password, a grown-up PIN and your `SIGNUP_CODE`. Then add each kid with a name, a secret gift, and a PIN.

## Families

- **Signing up:** new families need the `SIGNUP_CODE` from `.env`. Give it only to families you invite. With no code set, sign-up is off.
- **Signing in:** once per device with the family name and password. It stays signed in for 60 days. Then each kid taps their name and types their own PIN.
- **Grown-up screen** (⚙ Grown-ups, behind the grown-up PIN): kids, gifts, PINs, guesses per day, resets, change the family password, sign this device out, or delete the family.
- **Kids' PINs:** a grown-up can type each kid's PIN, or leave it blank so the kid makes up their own the first time they tap their name (they type it twice, and can't guess until it's set). While playing, kids can tap **Change PIN**: they type their current PIN, then the new one twice. Grown-ups always see the PINs under **Show gifts & PINs**, and can clear one so the kid picks again.
- **Bonus guesses for good kids:** in the grown-up screen, tap **+1 bonus** under a kid's name (or **−1** to take one back). Bonus guesses are saved up and never expire. They only kick in once that day's regular guesses are used, and show as gold stars next to the guess counter. The kid gets a "⭐ You earned a bonus guess!" celebration the next time they play. Devices with reminders also get a notification, such as *"⭐ Ava earned 2 bonus guesses! Tap to use them."* Several taps in a row become one notification about 15 seconds later, and nothing is sent if the bonus was taken back or the kid already opened the game.
- **Privacy:** a family can only reach its own kids, even through the API. Passwords are stored hashed. Gifts and kid PINs are stored in plain text in `state.json` on your server so grown-ups can view them, so treat that file as private.
- **Upgrading from 1.x:** on first start your existing game moves into a family called `home`. Sign in with `home` and your old grown-up PIN as the password, then change the password under ⚙ Grown-ups.


## Scoring options

Guesses are scored by an AI model, which judges how related each word is to the gift. Scores are saved, so the same word always gets the same number.

Pick one in `.env` with `SCORER`, and fill in that option's lines (`.env.example` has all of them):

| `SCORER` | Works with | You set |
|---|---|---|
| `anthropic` | Claude | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` (default `claude-haiku-5-5`) |
| `groq` | Groq (groq.com, keys start `gsk_`) | `GROQ_API_KEY`, `GROQ_MODEL` (default `openai/gpt-oss-20b`) |
| `grok` | Grok from xAI (keys start `xai-`; a different company from Groq) | `XAI_API_KEY`, `XAI_MODEL` (base URL defaults to `https://api.x.ai/v1`) |
| `openai` | Any OpenAI-compatible API: OpenAI, OpenRouter, Mistral, DeepSeek, Together, LM Studio, vLLM… | `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL` |
| `gemini` | Google Gemini | `GEMINI_API_KEY`, `GEMINI_MODEL` |
| `ollama` | A local model, free and private | `OLLAMA_URL`, `OLLAMA_MODEL` |

If you leave `SCORER` out, the first API key it finds decides.

**Checking it works:** open ⚙ Grown-ups and tap **Test the AI scorer**. It scores a test guess and shows the exact problem if something's wrong, such as a bad key, a wrong model name or a wrong URL. Missing settings are also listed as `WARNING` lines when the server starts. A small, cheap model is plenty: a whole December of guessing for a few kids costs pennies on any of the paid APIs. The startup log (`docker compose logs guess-the-gift`) shows which scorer and model are in use, and scoring errors show up there too.

**Running Ollama in this stack:** set `SCORER=ollama`, then:

```bash
docker compose --profile ollama up -d
docker compose exec ollama ollama pull llama3.1:8b
```

If Ollama already runs elsewhere on your network, skip the profile and set `OLLAMA_URL=http://<that-host>:11434`. Smaller models give rougher scores; 8B and up works well.

## Putting it online

Pick one:

- **Tailscale** (private, easiest): if your family's devices are on your tailnet, just open `http://<server-tailscale-name>:8080` (your `PORT`).
- **Cloudflare Tunnel** (public link, no port forwarding): in the Cloudflare dashboard go to *Zero Trust → Networks → Tunnels*, create a tunnel, add a public hostname such as `gifts.yourdomain.com` pointing to `http://guess-the-gift:8080` (use your `PORT` if you changed it), and copy the token into `TUNNEL_TOKEN` in `.env`. Then:
  ```bash
  docker compose --profile tunnel up -d
  ```
  Also set `TRUST_PROXY=1` in `.env` so the wrong-PIN pause applies per visitor.
- **Your existing reverse proxy** (Caddy, Traefik, Nginx Proxy Manager): point it at your `PORT` (8080 by default), use HTTPS, and set `TRUST_PROXY=1`.

**Link previews:** set `PUBLIC_URL` in `.env` to the address people use, such as `PUBLIC_URL=https://guessthegift.example.com`. Shared links in Messages and chat apps then show a picture of the game. Without it, the server works the address out from each request.

Nothing is visible without a family sign-in. After 5 wrong passwords or PINs in a row, that visitor has to wait a minute.

## Everyday stuff

| Task | Command |
|---|---|
| Logs | `docker compose logs -f guess-the-gift` |
| Update to the newest version | `docker compose pull && docker compose up -d` (or just redeploy) |
| Build from your own edits | `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build` |
| Back up the game | `docker compose cp guess-the-gift:/app/data/state.json ./state-backup.json` |
| Restore a backup | `docker compose cp ./state-backup.json guess-the-gift:/app/data/state.json && docker compose restart guess-the-gift` |
| A family forgot its grown-up PIN | Add `RESET_ADMIN_PIN=<family name>` to `.env`, run `docker compose up -d`, have them pick a new PIN under ⚙ Grown-ups, then remove the line and run `docker compose up -d` again. |
| A family forgot its password | Add `RESET_PASSWORD=<family name>:<new password>` to `.env`, run `docker compose up -d`, then remove the line and run `docker compose up -d` again. |

The version number is in the `VERSION` file and shows when you hover over or tap the **?** button. Bump it when you change things.

Daily guesses reset at midnight in the `TZ` you set. From December 25 every kid's gift is revealed.

Resets are in each family's grown-up screen: reset one kid, clear everyone's guesses, or start over from scratch (the family account stays).

## Install it as an app

The game is a progressive web app (PWA), so it installs like an app, with no app store needed. Tap **Install app** in the bottom-left of the banner:

- **iPhone and iPad:** it shows the steps: Share → **Add to Home Screen** → Add. Then open **Guess the Gift** from the home screen. It runs full screen, with its own icon and launch screen, and stays signed in to the family.
- **Android, Chrome and Edge:** it opens the browser's own install prompt.
- **Mac Safari:** File → Add to Dock.

The button hides itself once the game is installed. The installed app always runs the newest version from your server. It also keeps the game's look on the device, so it opens quickly and still shows up on a bad connection; guesses need the server.

Installing needs HTTPS (a Cloudflare Tunnel or reverse proxy, see above), except on `localhost`.

## Daily reminders

Each family can get a push notification once a day, such as *"Ava and Leo still have guesses today. 12 sleeps until Christmas!"*

- **Automatic on every installed device:** no setup needed. In the installed app, the first tap (a kid tapping their name, say) shows the browser's *Allow notifications?* question. One tap on **Allow** and that device gets reminders from then on. Browsers only let a page ask from a tap, so this is as automatic as it can be. A plain browser tab doesn't get them.
- **Grown-ups:** ⚙ Grown-ups → **Daily reminder** sets the family's reminder time (default 4:00 PM), sends a test to this device, or turns reminders off for one device (and back on). Signing a device out of the family stops its reminders too.
- **Only when it's useful:** nothing is sent once every kid has used their guesses or found their gift. On Christmas morning it says it's time to see the presents, and then reminders stop.
- **iPhone and iPad:** reminders need the **installed app** (iOS 16.4 or newer). Install it with the **Install app** button and open it from the home screen.
- **Times** use the server's `TZ`. If the server restarts around reminder time, the reminder still goes out within 2 hours.
- **Push keys** are created on first start and stored in `state.json`. Optionally set `PUSH_CONTACT` to a `mailto:` address or website so push services can reach you. Reminders need HTTPS, like installing does.

## Developing

No dependencies, just Node 22 or newer.

```bash
npm run dev     # http://localhost:8080 with a fake scorer and open sign-up, restarts on file changes
npm test        # end-to-end API tests (also run by GitHub Actions before every image build)
```

## Files

- `server.js`: HTTP server, routes and the API
- `lib/store.js`: saved data (families, sessions, score cache) in `data/state.json`
- `lib/scorer.js`: asks the AI model how close a guess is
- `lib/push.js`: sends encrypted push notifications (no dependencies)
- `public/`: the page (`index.html`, `app.css`, `app.js`), icons, banner art, `site.webmanifest`, `sw.js` (offline support) and `splash/` (iPhone/iPad launch screens)
- `test/`: end-to-end tests, including a stand-in push service that decrypts reminders
- `VERSION`: the version shown under the ? button
- `docker-compose.yml`, `docker-compose.build.yml`, `Dockerfile`, `.env.example`
- `.github/workflows/docker.yml`: tests, then builds and publishes the image
