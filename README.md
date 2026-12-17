# Evolvle

A daily logic puzzle in the spirit of Wordle, built on the polyomino puzzle **Evolmino**. Every day, everyone gets the same three boards (6×6, 7×7 and 8×8), each generated and proven to have exactly one solution.

**Play it at [evolvle.com](https://evolvle.com).**

You can also build your own puzzles in the editor and share them as a link. The share code contains the whole puzzle, so no database is needed.

## How to play

The board starts with some arrows and a few gray tiles. You draw shapes with blue tiles (they can merge with gray tiles) until all three rules hold:

1. Every shape has exactly one tile on an arrow.
2. Every arrow needs at least two shapes.
3. Following an arrow, each shape is a copy of the one before it plus one tile. No rotating or flipping.

Some tiles are removed from the board, and shapes can't cover them. On your first visit, a short interactive walkthrough explains the rules.

## How the puzzles are generated

Making a good daily puzzle means building a board that has **exactly one** solution, then removing as many clues as possible without breaking that. Most of the work in this project went into this pipeline (`backend/board.py`, `backend/generate.py`, `backend/solver.py`).

1. **Build a random solved board.** Arrows are placed with a biased random walk (they prefer to go straight), then shapes grow along each arrow, each one the previous shape plus a cell. This follows Algorithm 1 from Nikolaev & Myasnikov's paper on Evolmino (see [Credits](#credits)), with extra randomness in shape sizes and arrow lengths so boards don't all look alike.
2. **Reject boards that can never be unique.** Some boards stay ambiguous even when every legal cell is given as a clue (for example, a spare slot on an arrow path, where clues aren't allowed). Each board is checked once with all clues filled in, and if it isn't unique, the next seed is tried.
3. **Carve clues down.** Starting from every clue, clues are removed in random order. A removal is kept only if the solver proves no second solution exists. The puzzle rules are modelled as an integer program and solved with Google OR-Tools' CP-SAT solver. "Is it still unique?" is asked as "find a solution that differs from the known one in at least one cell". If no such solution exists, the puzzle is unique.
4. **Verify again.** An independent final check runs on the carved puzzle before it's accepted.

Carving asks the solver hundreds of questions about the same board, so it's built to avoid repeating work:

- **The model is built once per board.** Each query copies a prebuilt model and fixes the clued cells, instead of rebuilding every constraint.
- **Most queries never reach the solver.** If a second solution found earlier still fits the current clues, the answer is "not unique". If a set of clues was already proven unique and the current clues include all of them, the answer is "unique", because adding clues can't create new solutions.
- **Clues are removed in groups.** Several candidates are tested at once, and the group size adapts to how often removals succeed. A failed group is split in half and retried. Because uniqueness only gets easier with more clues, the result is identical to removing clues one at a time.

Together these cut generation time for a day's puzzles from about 5 minutes to about 1.

If the solver can't prove uniqueness within its time limit, the clue is kept. An unproven puzzle is never published.

### The daily schedule

- **Seeds come from the date.** Each day's seeds are a hash of the date and board size, so a given day always produces the same puzzles.
- **Puzzles are made ahead of time.** A nightly cron job fills a small JSON cache with today's puzzles and the next two days', so players never wait on generation. If a day is ever missing, the API starts generating it in the background.
- **Boards don't repeat.** Each board gets a fingerprint that ignores rotation and reflection, and a board can't come back for one to three years depending on size, even mirrored or rotated.
- **Big boards get more interesting layouts.** For the 8×8 board, layouts with more arrows and longer chains of shapes are preferred.

## Tech stack

| | |
|---|---|
| Frontend | React 18, TypeScript, Vite. Boards render with WebGL2 and spring-animated blocks, with a Canvas 2D fallback. |
| Backend | Python 3.12, Flask, gunicorn |
| Solver | Google OR-Tools (CP-SAT) |
| Infrastructure | Docker, GitHub Actions, GitHub Container Registry, AWS EC2, nginx |

## Running it locally

### With Docker

```bash
docker compose up --build
```

Then open http://localhost:8080. nginx serves the frontend and proxies `/api/` to the API container. The daily cache is stored in `backend/instance/daily_cache/` on your machine, so it survives rebuilds.

On the first visit, the site says the puzzle is being generated while the API makes today's puzzles. To generate them up front instead:

```bash
docker compose exec api python prewarm_daily.py --days 3
```

### Without Docker

Backend (Python 3.12):

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python run.py               # http://localhost:8000
```

Frontend (Node 20):

```bash
cd frontend
npm install
cp .env.example .env
npm run dev                 # http://localhost:5173
```

## Tests

```bash
cd backend
python -m unittest discover -s tests -v
```

The tests cover what has to hold for every puzzle:

- Generated puzzles have exactly one solution.
- Shapes match by translation only, so a rotated copy doesn't count.
- Daily seeds are deterministic.
- The repeat checker treats rotated and mirrored boards as the same board.

The suite generates real puzzles, so it takes about a minute.

## Generating puzzles from the command line

`generate.py` works without the web app. It writes puzzles in the pzprv3 format, which you can open on [puzz.link](https://puzz.link), plus a plain-text solution grid.

```bash
cd backend
python generate.py --size 8 --out puzzles/8x8.pzpr.txt
python generate.py --rows 6 --cols 9 --seed 3 --carve-passes 3 --out puzzles/6x9.pzpr.txt
```

`python generate.py --help` lists the rest of the options: board size, fill, arrow and shape parameters, and solver time limits.

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `GET` | `/api/puzzle/today?date=YYYY-MM-DD` | The day's three puzzles, from the cache |
| `POST` | `/api/puzzle/by-code` | Load a puzzle from a share code (`{"code": "..."}`) |
| `GET` | `/api/puzzle/solution/<code>` | Solution for a generated or daily puzzle |
| `POST` | `/api/puzzle/create-manual` | Turn a puzzle made in the editor into a share code |

Share codes are compressed, URL-safe encodings of the puzzle: `pz1_…` for editor puzzles, `pg1_…` for generated ones.

## Configuration

Backend settings come from environment variables (see `backend/.env.example`):

| Variable | Default | Description |
|---|---|---|
| `CORS_ORIGIN` | `http://localhost:5173,…` | Allowed origins, comma-separated |
| `DAILY_SIZES` | `6,7,8` | Board sizes for the daily stages |
| `DAILY_MIN_ARROWS` | `2` | Minimum arrows per daily board |
| `DAILY_VERIFY_TIME_LIMIT` | `10.0` | Solver time limit in seconds for each uniqueness check (each carving step is capped at 8) |
| `DAILY_CACHE_PATH` | `backend/instance/daily_cache/daily_cache.json` | Location of the daily cache |
| `EVOLMINO_SOLVER_WORKERS` | `2` | CP-SAT worker threads |

The frontend reads `VITE_API_BASE_URL`. Leave it empty in production so the frontend calls the API on the same domain.

## Deployment

Pushes to `main` run `.github/workflows/deploy-ec2.yml`:

1. Build the API and web images for `linux/amd64` and `linux/arm64`, then push them to GHCR, tagged with the commit SHA. Pull requests run this build step only.
2. SSH into the EC2 instance and run `deploy/ec2/deploy.sh`. The script pulls the new images, starts the API container, copies the built frontend into nginx's web root, and checks that both the API and the pages respond through nginx.

If a step fails after the running API has been stopped, the script restores the previous version, so a bad deploy leaves the old version serving instead of taking the site down. On the server, nginx (with Let's Encrypt TLS) serves the frontend and proxies the API. Cron runs `deploy/ec2/prewarm-docker.sh` nightly to generate upcoming puzzles.

## Project layout

```
backend/
  app/              Flask app, daily cache, share codes
  board.py          Random board generation
  generate.py       Clue carving, uniqueness checks, puzzle CLI
  solver.py         CP-SAT model of the Evolmino rules
  prewarm_daily.py  Fills the daily cache (run nightly)
  tests/
frontend/
  src/pages/        Daily, Create, Load, Home
  src/components/   Board, puzzle editor, rules walkthrough
  src/lib/          WebGL renderer, block physics, answer checking
deploy/ec2/         Deploy, bootstrap and cron scripts for EC2
docker-compose.yml
```

## Credits

The puzzle model and the base board-generation algorithm come from Andrei V. Nikolaev and Yuri A. Myasnikov, *An Integer Linear Programming Model for the Evolomino Puzzle* ([arXiv:2603.09483](https://arxiv.org/abs/2603.09483)). The carving speedups, daily scheduling, share codes and the web app are built on top of it.

## License

The code is released under the [MIT License](LICENSE). The paper credited above is not included in this repository. It's referenced for its model and algorithm, and its text and figures remain under the authors' own terms.
