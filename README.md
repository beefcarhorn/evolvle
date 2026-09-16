generate puzzle (pzpr): `python3 generate.py --size 12 --seed 3 --out outputs/puzzle_12x12.pzpr.txt`
generate rectangular puzzle (pzpr): `python3 generate.py --rows 6 --cols 9 --out outputs/puzzle_6x9.pzpr.txt`

Each run now also writes a plain-text solution grid with `X` for block cells and `.` for empty cells.
Default solution path: `<out basename>.solution.txt` (example: `outputs/puzzle_12x12.solution.txt`).
Override it with: `--solution-out outputs/my_solution.txt`

## Web App Framework (React + TypeScript + Flask)

This repo now includes a full starter framework for a Wordle-style daily Evolvle website:

- `backend/` Flask API, auth/session, SQLite stats database, daily puzzle/check endpoints.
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

This generates/stores today + the next N-1 days if missing.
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

- `GET /api/puzzle/today` daily puzzle payload (generated once, then served from DB cache)
- `GET /api/puzzle/by-code/<code>` load a stored puzzle by share code
- `POST /api/puzzle/generate` generate/store a custom random puzzle (`size` or `rows`+`cols`, `minArrows`)
- `POST /api/puzzle/check` validates current filled-cell submission (`puzzleId` + `filledCells`)
- `POST /api/auth/register` / `POST /api/auth/login`
- `POST /api/auth/resend-verification` / `POST /api/auth/verify-email`
- `GET /api/me` returns user + stats
- `POST /api/puzzle/submit` records an authenticated attempt and updates stats
- `POST /api/friends/add`, `GET /api/friends/list`, `GET /api/friends/daily?date=YYYY-MM-DD`

### Notes

- The backend reuses generator/solver flow from your existing Python code to produce and validate daily puzzles.
- Backend logs generation/cache events in the terminal (cache hit/miss, generation timing, carve timing).
- On today's request, backend asynchronously prewarms the next couple daily puzzles if missing.
- DB defaults to SQLite for local use (`backend/evolmino.db`); can swap to Postgres later via `DATABASE_URL`.

### Frontend notes

- The UI now has section navigation (Daily / Create / Load / Friends / Account), puzzle-share code loading, and friend daily comparison.
- The landing page uses a full-screen CSS animated Evolvle hero background before the daily puzzle panel.
