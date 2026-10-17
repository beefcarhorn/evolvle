from __future__ import annotations

from datetime import date, timedelta
import logging
import random
import threading

from flask import Flask, request
from flask_cors import CORS

from .config import load_settings
from .daily_cache import (
    cached_daily_dates,
    find_cached_daily_entry_by_puzzle_id,
    load_cached_daily_entries,
    prewarm_cached_daily_entries,
)
from .evolmino_service import (
    check_submission,
    decode_generated_puzzle_code,
    decode_manual_puzzle_code,
    encode_generated_puzzle_code,
    encode_manual_puzzle_code,
    generate_puzzle,
    puzzle_to_payload,
)
from .time_utils import today_et, today_et_iso


def create_app() -> Flask:
    settings = load_settings()

    logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s %(name)s: %(message)s")
    logger = logging.getLogger("evolmino")

    app = Flask(__name__)
    app.config["SECRET_KEY"] = settings.secret_key

    CORS(
        app,
        resources={
            r"/api/*": {
                "origins": settings.cors_origins,
                "allow_headers": ["Content-Type"],
                "methods": ["GET", "POST", "OPTIONS"],
            }
        },
    )

    daily_cache_path = settings.daily_cache_path
    prewarm_cached_daily_entries(
        daily_cache_path,
        start_date=today_et(),
        days=3,
        daily_sizes=settings.daily_sizes,
        daily_min_arrows=settings.daily_min_arrows,
        verify_time_limit=settings.daily_verify_time_limit,
    )
    warmed_dates = cached_daily_dates(daily_cache_path)
    logger.info(
        "[daily-cache] loaded %s day(s) from %s: %s",
        len(warmed_dates),
        daily_cache_path,
        ", ".join(warmed_dates),
    )

    inflight_lock = threading.Lock()
    inflight_daily_dates: set[str] = set()

    def daily_code_puzzles_for_date(puzzle_date: str) -> list[dict] | None:
        return load_cached_daily_entries(daily_cache_path, puzzle_date)

    def ensure_daily_cache_background(base_date: str, days_ahead: int = 2) -> None:
        try:
            base = date.fromisoformat(base_date)
        except ValueError:
            return

        targets = [
            (base + timedelta(days=offset)).isoformat()
            for offset in range(max(1, days_ahead + 1))
        ]

        with inflight_lock:
            pending = [target for target in targets if target not in inflight_daily_dates]
            for target in pending:
                inflight_daily_dates.add(target)

        if not pending:
            return

        def _worker() -> None:
            try:
                generated = prewarm_cached_daily_entries(
                    daily_cache_path,
                    start_date=base,
                    days=max(3, days_ahead + 1),
                    daily_sizes=settings.daily_sizes,
                    daily_min_arrows=settings.daily_min_arrows,
                    verify_time_limit=settings.daily_verify_time_limit,
                )
                for target in pending:
                    logger.info("[daily-cache %s] ready", target)
                logger.info("[daily-cache] prewarm run complete (generated_days=%s)", generated)
            except Exception as exc:  # noqa: BLE001
                logger.info("[daily-cache] prewarm generation failed: %s", exc)
            finally:
                with inflight_lock:
                    for target in pending:
                        inflight_daily_dates.discard(target)

        thread = threading.Thread(target=_worker, daemon=True)
        thread.start()

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.get("/api/puzzle/today")
    def puzzle_today():
        puzzle_date = request.args.get("date") or today_et_iso()
        entries = daily_code_puzzles_for_date(puzzle_date)
        if entries is None:
            ensure_daily_cache_background(puzzle_date, days_ahead=2)
            return {"error": "Daily puzzle is currently being generated, come back soon!"}, 503

        if puzzle_date == today_et_iso():
            ensure_daily_cache_background(puzzle_date, days_ahead=2)

        stages = [entry["payload"] for entry in entries]
        return {
            "date": puzzle_date,
            "challengeId": f"daily:{puzzle_date}:triple",
            "stages": stages,
        }

    def build_generated_code_puzzle(code: str, *, log_tag: str):
        params = decode_generated_puzzle_code(code)
        if params is None:
            return None
        if params.get("has_embedded_puzzle"):
            return None
        return generate_puzzle(
            puzzle_date=None,
            rows=params["rows"],
            cols=params["cols"],
            min_arrows=params["min_arrows"],
            verify_time_limit=settings.daily_verify_time_limit,
            seed=params["seed"],
            log_prefix=f"[{log_tag} {code}]",
        )

    def decode_embedded_generated_code_payload(code: str) -> tuple[dict, set[int]] | None:
        decoded = decode_generated_puzzle_code(code)
        if decoded is None or not decoded.get("has_embedded_puzzle"):
            return None

        out_payload = {
            "puzzleId": code,
            "source": "custom",
            "date": None,
            "seed": int(decoded["seed"]),
            "rows": int(decoded["rows"]),
            "cols": int(decoded["cols"]),
            "givenSquares": [int(x) for x in decoded.get("given_squares", [])],
            "givenShaded": [int(x) for x in decoded.get("given_shaded", [])],
            "arrowPaths": [[int(x) for x in path] for path in decoded.get("arrow_paths", [])],
        }
        return out_payload, set(int(x) for x in decoded.get("solution_cells", []))

    def decode_or_generate_code_payload(code: str):
        decoded = decode_manual_puzzle_code(code)
        if decoded is not None:
            return decoded

        embedded_generated = decode_embedded_generated_code_payload(code)
        if embedded_generated is not None:
            return embedded_generated[0]

        cached_entry = find_cached_daily_entry_by_puzzle_id(daily_cache_path, code)
        if cached_entry is not None:
            return cached_entry["payload"]

        generated = build_generated_code_puzzle(code, log_tag="code")
        if generated is not None:
            return puzzle_to_payload(generated, puzzle_id=code, source="custom")

        return None

    @app.get("/api/puzzle/by-code/<code>")
    def puzzle_by_code(code: str):
        payload = decode_or_generate_code_payload(code)
        if payload is None:
            return {"error": "puzzle not found"}, 404
        return payload

    @app.post("/api/puzzle/by-code")
    def puzzle_by_code_post():
        payload = request.get_json(silent=True) or {}
        code = str(payload.get("code") or "").strip()
        if not code:
            return {"error": "missing code"}, 400
        decoded_payload = decode_or_generate_code_payload(code)
        if decoded_payload is None:
            return {"error": "puzzle not found"}, 404
        return decoded_payload

    @app.get("/api/puzzle/solution/<code>")
    def puzzle_solution(code: str):
        decoded = decode_manual_puzzle_code(code)
        if decoded is not None:
            return {"error": "manual encoded puzzles do not include stored solutions"}, 404

        embedded_generated = decode_embedded_generated_code_payload(code)
        if embedded_generated is not None:
            _, embedded_solution = embedded_generated
            if embedded_solution:
                return {
                    "puzzleId": code,
                    "filledCells": sorted(embedded_solution),
                }

        cached_entry = find_cached_daily_entry_by_puzzle_id(daily_cache_path, code)
        if cached_entry is not None:
            return {
                "puzzleId": code,
                "filledCells": sorted(cached_entry["solution"]),
            }

        puzzle = build_generated_code_puzzle(code, log_tag="solution")
        if puzzle is None:
            return {"error": "puzzle not found"}, 404
        return {
            "puzzleId": code,
            "filledCells": sorted(puzzle.solution_cells),
        }

    @app.post("/api/puzzle/generate")
    def puzzle_generate():
        payload = request.get_json(silent=True) or {}

        size_raw = payload.get("size")
        rows_raw = payload.get("rows")
        cols_raw = payload.get("cols")
        min_arrows = int(payload.get("minArrows") or 2)

        if size_raw not in (None, ""):
            size = int(size_raw)
            rows = size
            cols = size
        else:
            if rows_raw in (None, "") or cols_raw in (None, ""):
                return {"error": "Provide either size, or both rows and cols."}, 400
            rows = int(rows_raw)
            cols = int(cols_raw)

        if rows < 4 or cols < 4:
            return {"error": "rows/cols must be at least 4."}, 400
        if min_arrows < 1:
            return {"error": "minArrows must be >= 1."}, 400

        seed = random.SystemRandom().randrange(2**31)
        logger.info("[custom pending] requested rows=%s cols=%s min_arrows=%s", rows, cols, min_arrows)
        puzzle = generate_puzzle(
            puzzle_date=None,
            rows=rows,
            cols=cols,
            min_arrows=min_arrows,
            verify_time_limit=settings.daily_verify_time_limit,
            seed=seed,
            log_prefix="[custom pending]",
        )
        puzzle_id = encode_generated_puzzle_code(
            rows=puzzle.rows,
            cols=puzzle.cols,
            min_arrows=min_arrows,
            seed=puzzle.seed,
            given_squares=puzzle.given_squares,
            given_shaded=puzzle.given_shaded,
            arrow_paths=puzzle.arrow_paths,
            solution_cells=sorted(puzzle.solution_cells),
        )
        logger.info("[custom %s] encoded stateless generated puzzle", puzzle_id)
        return puzzle_to_payload(puzzle, puzzle_id=puzzle_id, source="custom")

    @app.post("/api/puzzle/create-manual")
    def puzzle_create_manual():
        payload = request.get_json(silent=True) or {}

        rows = int(payload.get("rows") or 0)
        cols = int(payload.get("cols") or 0)
        if rows < 4 or cols < 4:
            return {"error": "rows/cols must be at least 4."}, 400

        given_squares = sorted({int(x) for x in payload.get("givenSquares", []) if 0 <= int(x) < rows * cols})
        given_shaded = sorted({int(x) for x in payload.get("givenShaded", []) if 0 <= int(x) < rows * cols})
        has_solution = "solutionCells" in payload and payload.get("solutionCells") is not None
        solution_cells = sorted({int(x) for x in payload.get("solutionCells", []) if 0 <= int(x) < rows * cols})

        if set(given_squares) & set(given_shaded):
            return {"error": "givenSquares and givenShaded cannot overlap."}, 400

        arrow_paths_raw = payload.get("arrowPaths", [])
        arrow_paths: list[list[int]] = []
        for raw_path in arrow_paths_raw:
            path = [int(x) for x in raw_path]
            if len(path) < 2:
                continue
            if any(cell < 0 or cell >= rows * cols for cell in path):
                return {"error": "arrow path contains out-of-bounds cell."}, 400
            arrow_paths.append(path)

        puzzle_id = encode_manual_puzzle_code(
            rows=rows,
            cols=cols,
            given_squares=given_squares,
            given_shaded=given_shaded,
            arrow_paths=arrow_paths,
        )
        out_payload = {
            "puzzleId": puzzle_id,
            "source": "custom",
            "date": None,
            "seed": 0,
            "rows": rows,
            "cols": cols,
            "givenSquares": given_squares,
            "givenShaded": given_shaded,
            "arrowPaths": arrow_paths,
        }

        if has_solution and solution_cells:
            logger.info("[manual %s] client sent solution cells but manual codes are now stateless", puzzle_id)

        logger.info("[manual %s] encoded authored puzzle rows=%s cols=%s arrows=%s (stateless)", puzzle_id, rows, cols, len(arrow_paths))
        return out_payload

    @app.post("/api/puzzle/check")
    def puzzle_check():
        payload = request.get_json(silent=True) or {}
        puzzle_id = str(payload.get("puzzleId") or "").strip()
        filled_cells = [int(x) for x in payload.get("filledCells", [])]

        code_driven = bool(puzzle_id) and (
            puzzle_id.startswith("pz1_")
            or puzzle_id.startswith("pg1_")
            or ":" not in puzzle_id
        )

        decoded_payload = decode_manual_puzzle_code(puzzle_id) if code_driven else None
        generated_payload: dict | None = None
        generated_solution_cells: set[int] = set()

        if code_driven and decoded_payload is None and puzzle_id:
            embedded_generated = decode_embedded_generated_code_payload(puzzle_id)
            if embedded_generated is not None:
                generated_payload, generated_solution_cells = embedded_generated

        if code_driven and decoded_payload is None and generated_payload is None and puzzle_id:
            requested_date = str(payload.get("date") or "").strip() or None
            cached_entry = find_cached_daily_entry_by_puzzle_id(
                daily_cache_path,
                puzzle_id,
                puzzle_date=requested_date,
            )
            if cached_entry is not None:
                generated_payload = cached_entry["payload"]
                generated_solution_cells = set(cached_entry["solution"])
            else:
                code_puzzle = build_generated_code_puzzle(puzzle_id, log_tag="check")
                if code_puzzle is not None:
                    generated_payload = puzzle_to_payload(code_puzzle, puzzle_id=puzzle_id, source="custom")
                    generated_solution_cells = set(code_puzzle.solution_cells)

        if decoded_payload is None and generated_payload is None:
            puzzle_date = str(payload.get("date") or today_et_iso())
            fallback_stages = daily_code_puzzles_for_date(puzzle_date)
            if fallback_stages is None:
                ensure_daily_cache_background(puzzle_date, days_ahead=2)
                return {"error": "Daily puzzle is currently being generated, come back soon!"}, 503
            if fallback_stages:
                generated_payload = fallback_stages[min(1, len(fallback_stages) - 1)]["payload"]
                generated_solution_cells = fallback_stages[min(1, len(fallback_stages) - 1)]["solution"]

        if decoded_payload is None and generated_payload is None:
            return {"error": "puzzle not found"}, 404

        if generated_payload is not None:
            puzzle_payload = generated_payload
            solution_cells = generated_solution_cells
            uses_rule_only_validation = not bool(solution_cells)
        else:
            puzzle_payload = decoded_payload
            solution_cells = set()
            uses_rule_only_validation = True

        return check_submission(
            puzzle_payload,
            None if uses_rule_only_validation else solution_cells,
            filled_cells,
        )

    return app


app = create_app()
