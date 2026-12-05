# Guess the Gift 🎁

A Contexto-style Christmas game for kids. Each kid has a secret present and a PIN. Every day until Christmas they get a few guesses, and each guess gets a number: **#1 is the gift itself**, and smaller numbers are closer. The present on screen opens a little more as they get warmer, and the welcome screen charts who's getting closest.

The gifts and PINs stay on your server. The kids' browsers only ever see names, guesses and scores.

## Quick start

```bash
cp .env.example .env
nano .env                       # pick a scorer and add its API key (see below)
docker compose up -d --build
```

Open `http://<your-server>:8080` (or whatever `PORT` you set in `.env`), tap **⚙ Grown-ups**, pick a grown-up PIN, then add each kid with a name, a secret gift, and a PIN.

## Scoring options

Guesses are scored by an AI model, which judges how related each word is to the gift. Scores are saved, so the same word always gets the same number.

Pick one in `.env` with `SCORER`, and fill in that option's lines (`.env.example` has all of them):

| `SCORER` | Works with | You set |
|---|---|---|
| `anthropic` | Claude | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` (default `claude-haiku-5-5`) |
| `openai` | Any OpenAI-compatible API: OpenAI, OpenRouter, Groq, Mistral, DeepSeek, Together, LM Studio, vLLM… | `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL` |
| `gemini` | Google Gemini | `GEMINI_API_KEY`, `GEMINI_MODEL` |
| `ollama` | A local model, free and private | `OLLAMA_URL`, `OLLAMA_MODEL` |

If you leave `SCORER` out, the first API key it finds decides. A small, cheap model is plenty: a whole December of guessing for a few kids costs pennies on any of the paid APIs. The startup log (`docker compose logs guess-the-gift`) shows which scorer and model are in use, and scoring errors show up there too.

**Running Ollama in this stack:** set `SCORER=ollama`, then:

```bash
docker compose --profile ollama up -d --build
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

If you share it publicly, anyone with the link can see the kids' names and the progress chart. Gifts and the grown-up screen stay behind PINs, and repeated wrong PINs are paused for a minute.

## Everyday stuff

| Task | Command |
|---|---|
| Logs | `docker compose logs -f guess-the-gift` |
| Update after editing files | `docker compose up -d --build` |
| Back up the game | `docker compose cp guess-the-gift:/app/data/state.json ./state-backup.json` |
| Restore a backup | `docker compose cp ./state-backup.json guess-the-gift:/app/data/state.json && docker compose restart guess-the-gift` |
| Forgot the grown-up PIN | Add `RESET_ADMIN_PIN=1` to `.env`, run `docker compose up -d`, open the game and pick a new PIN under ⚙ Grown-ups, then remove that line and run `docker compose up -d` again. Kids and guesses are kept. |

The version number is in the `VERSION` file and shows when you hover over or tap the **?** button. Bump it when you change things.

Daily guesses reset at midnight in the `TZ` you set. From December 25 every kid's gift is revealed.

Resets are in the grown-up screen: reset one kid, clear everyone's guesses, or start over from scratch.

## Files

- `VERSION`: the version shown under the ? button
- `server.js`: the whole backend (Node 20, no dependencies)
- `public/index.html`: the game
- `docker-compose.yml`, `Dockerfile`, `.env.example`
