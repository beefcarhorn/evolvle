generate puzzle (pzpr): `python3 generate.py --size 12 --seed 3 --out outputs/puzzle_12x12.pzpr.txt`
generate rectangular puzzle (pzpr): `python3 generate.py --rows 6 --cols 9 --out outputs/puzzle_6x9.pzpr.txt`

Each run now also writes a plain-text solution grid with `X` for block cells and `.` for empty cells.
Default solution path: `<out basename>.solution.txt` (example: `outputs/puzzle_12x12.solution.txt`).
Override it with: `--solution-out outputs/my_solution.txt`

## Web App Framework (React + TypeScript + Flask)

This repo now includes a full starter framework for a Wordle-style daily Evolvle website:

- `backend/` Flask API with stateless puzzle endpoints and persisted JSON daily cache.
- `frontend/` React + TypeScript app with an interactive board and check-answer flow.

### Backend setup

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python run.py
```

Backend runs at `http://localhost:8000`.

Optional prewarm (cron-friendly) to ensure upcoming daily puzzles exist:

```bash
cd backend
python prewarm_daily.py --days 3
```

This generates/stores today + the next N-1 days in the persisted daily cache file.
Each daily now prewarms three challenge boards: `6x6`, `8x8`, and `10x10`.

You can also run the included cron helper script:

```bash
cd backend
./prewarm_daily_cron.sh
```

Sample cron (runs at 00:03 daily server time):

```cron
3 0 * * * /path/to/repo/backend/prewarm_daily_cron.sh
```

### Frontend setup

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

Frontend runs at `http://localhost:5173`.

### Key API endpoints

- `GET /api/puzzle/today` daily puzzle payload (served from persisted JSON cache)
- `GET /api/puzzle/by-code/<code>` load a stored puzzle by share code
- `POST /api/puzzle/generate` generate/store a custom random puzzle (`size` or `rows`+`cols`, `minArrows`)
- `POST /api/puzzle/check` validates current filled-cell submission (`puzzleId` + `filledCells`)

### Notes

- The backend reuses generator/solver flow from your existing Python code to produce and validate daily puzzles.
- Backend logs generation/cache events in the terminal (cache hit/miss, generation timing, carve timing).
- On today's request, backend asynchronously prewarms the next couple daily puzzles if missing.
- No database is required for puzzle serving/checking in the current backend.

### Frontend notes

- The UI now has section navigation (Daily / Create / Load / Friends / Account), puzzle-share code loading, and friend daily comparison.
- The landing page uses a full-screen CSS animated Evolvle hero background before the daily puzzle panel.
- Created puzzle codes are now deterministic encoded payloads (not random IDs), so `/load?code=...` links can be shared and loaded without requiring a DB row.
- Recent-solve stats graph has been removed; daily progress and history are local to the browser.

### Stateless puzzle code pipeline

- `POST /api/puzzle/create-manual` returns a `pz1_...` code that encodes board details (`rows`, `cols`, clues, arrows).
- `GET /api/puzzle/by-code/<code>` decodes `pz1_...` directly, or deterministically derives a generated puzzle from any other code string.
- `POST /api/puzzle/check` validates stateless codes without requiring puzzle DB lookup.
- `POST /api/puzzle/generate` returns `pg1_...` codes that encode generation params (`rows`, `cols`, `minArrows`, `seed`).
- `GET /api/puzzle/today` is now date-seeded and stateless (no DB daily cache lookup path required).

### File-based daily cache (no DB)

- Daily puzzles are cached in one persisted JSON file at `backend/instance/daily_cache/daily_cache.json` by default.
- Set `DAILY_CACHE_PATH` to store this file elsewhere (recommended for EC2 if you want a custom EBS-backed path).
- `GET /api/puzzle/today` serves from this JSON cache only.
- If a requested day is missing, API returns a friendly `503` message and triggers background generation for that day + next 2 days.
- `backend/prewarm_daily.py` prewarms/refreshes the same JSON cache for cron usage.

## EC2 deploy on push to `main`

This repo now includes a GitHub Actions workflow for EC2 deploys:

- Workflow: `.github/workflows/deploy-ec2.yml`
- Deploy script (runs on EC2): `deploy/ec2/deploy.sh`
- One-time server bootstrap script: `deploy/ec2/bootstrap-ec2.sh`
- Templates: `deploy/ec2/evolvle-backend.service`, `deploy/ec2/evolvle-nginx.conf`

### 1) Configure GitHub secrets

Set these in GitHub repo settings → Secrets and variables → Actions:

- `EC2_HOST` (public IP/DNS)
- `EC2_USER` (example `ubuntu`)
- `EC2_SSH_KEY` (private key contents)
- `EC2_PORT` (optional, defaults to `22`)
- `EC2_APP_DIR` (optional, defaults to `$HOME/evolvle`)

### 1b) Configure git access on EC2

The deploy workflow SSHes into EC2 and runs `git fetch origin main`, so EC2 must be able to read your GitHub repo.

- For a private repo, add an SSH deploy key on EC2 and attach the public key as a GitHub deploy key.
- For a public repo, unauthenticated clone/fetch is sufficient.
- Confirm on EC2 that this works from your app dir:

```bash
cd /path/to/evolvle
git fetch origin main
```

### 2) One-time setup on EC2

After cloning repo on EC2, run:

```bash
cd /path/to/evolvle
APP_DIR=/path/to/evolvle SERVER_NAME=your-domain.com ./deploy/ec2/bootstrap-ec2.sh
```

If no domain yet, leave `SERVER_NAME` unset and it will use `_`.
Optional: set `SERVICE_USER` if the backend service should run as a user other than the current SSH user.

Then create production backend env values before first deploy:

```bash
cd /path/to/evolvle/backend
cp .env.example .env
# edit .env with production values
```

At minimum set:

- `EVOLMINO_SECRET_KEY` to a strong random string
- `CORS_ORIGIN` to your production frontend origin
- `DAILY_CACHE_PATH` to a persistent path (for example on your EC2 EBS volume)

Example:

```bash
DAILY_CACHE_PATH=/path/to/evolvle/backend/instance/daily_cache/daily_cache.json
```

Optional: run one manual deploy on EC2 to validate service permissions:

```bash
cd /path/to/evolvle
./deploy/ec2/deploy.sh
```

### 3) Auto deploy

Every push/merge into `main` triggers `.github/workflows/deploy-ec2.yml`, which SSHes to EC2 and runs `deploy/ec2/deploy.sh`.

Deployment now fails fast if:

- `backend/.env` is missing
- backend health check fails at `http://127.0.0.1:8000/api/health`
- nginx proxy health check fails at `http://127.0.0.1/api/health`
