"""
Generate Evolomino puzzles at the sizes benchmarked in Nikolaev & Myasnikov
(arXiv:2603.09483): 5x5 up to 18x18.

Usage:
    python3 generate.py --size 8 --out puzzle_8x8.pzpr.txt
    python3 generate.py --size 14 --skip-carve --out puzzle_14x14.pzpr.txt

Diversity knobs (see --help for the full list):
    --max-extra-blocks   how far above --min-blocks an individual arrow may be
                          pushed (each arrow samples its own target independently)
    --no-block-count-noise / --no-param-noise
                          turn the above (and the per-arrow p_stop_arrow / p_turn /
                          p_stop_blocks jitter) back off, for the old deterministic-ish behavior
    --first-block-single-chance
                          how often an arrow's first block is forced to a single
                          square, vs. drawn from larger starting sizes up to
                          --max-block-size
    --carve-passes        run carving N times with fresh random removal orders and
                          keep a random one, so the same board doesn't always carve
                          down to the same clue pattern
"""

from __future__ import annotations
import argparse
from pathlib import Path
import random
import sys
import time

from board import Board, generate_board_with_retries as generate_board_with_arrow_retries
from solver import EvolominoCP, SolveStatus, UniquenessChecker


def format_grid(rows) -> str:
    """Space-separated tokens per row, trailing space, one row per line --
    matches the layout puzz.link's pzprv3 files use."""
    return "\n".join(" ".join(str(v) for v in row) + " " for row in rows)


def render_pzprv3(board: Board, given_squares: set[int], given_shaded: set[int]) -> str:
    m, n = board.m, board.n

    # Layer 1: clues (# shaded, 0 square, . blank)
    given_grid = []
    for r in range(m):
        row = []
        for c in range(n):
            i = board.idx(r, c)
            if i in given_shaded:
                row.append("#")
            elif i in given_squares:
                row.append("0")
            else:
                row.append(".")
        given_grid.append(row)

    # Layers 2-3: directed path borders
    vertical = [[0] * (n - 1) for _ in range(m)]
    horizontal = [[0] * n for _ in range(m - 1)]
    for arrow in board.arrows:
        for a, b in zip(arrow.path, arrow.path[1:]):
            ra, ca = board.rc(a)
            rb, cb = board.rc(b)
            if ra == rb:
                col = min(ca, cb)
                vertical[ra][col] = 2 if cb > ca else 1
            else:
                row = min(ra, rb)
                horizontal[row][ca] = 2 if rb > ra else 1

    # Layer 4: blank answer layer
    blank_grid = [["." for _ in range(n)] for _ in range(m)]

    parts = [
        "pzprv3",
        "evolmino",
        str(m),
        str(n),
        format_grid(given_grid),
        format_grid(vertical),
        format_grid(horizontal),
        format_grid(blank_grid),
    ]
    return "\n".join(parts)


def render_solution_grid(board: Board) -> str:
    """Plain text answer grid: X for block cells, . for empty cells."""
    squares = board.squares()
    rows = []
    for r in range(board.m):
        row = []
        for c in range(board.n):
            i = board.idx(r, c)
            row.append("X" if i in squares else ".")
        rows.append(" ".join(row))
    return "\n".join(rows)


def default_solution_path(puzzle_out_path: str) -> str:
    path = Path(puzzle_out_path)
    name = path.name
    if name.endswith(".pzpr.txt"):
        base = name[:-len(".pzpr.txt")]
    elif path.suffix:
        base = path.stem
    else:
        base = name
    return str(path.with_name(f"{base}.solution.txt"))


def carve_to_unique(board: Board, time_limit_per_check: float = 10.0,
                     max_checks: int | None = None, verbose: bool = False,
                     checker: UniquenessChecker | None = None): 
    """
    Greedy clue removal preserving solution uniqueness (mirrors CarveToUnique
    in the paper). Starts from every cell being a clue (square or shaded) and
    removes clues in random order, keeping a removal only if the solver PROVES
    no alternate solution exists. Consecutive candidates are tested in small
    adaptive groups (see try_remove); the result is identical to testing them
    one at a time.

    Fail-closed: if the solver can't prove uniqueness within the time limit
    (SolveStatus.UNKNOWN), the removal is reverted rather than accepted --
    an unproven puzzle would silently ship as "unique" otherwise.
    """
    solution = [1 if i in board.squares() else 0 for i in range(board.size)]
    if checker is None:
        checker = make_checker(board)
    path_cells = {cell for arrow in board.arrows for cell in arrow.path}

    # Rule: arrow path cells can never be given as shaded clues ('*').
    # Any path cell that is not a square starts blank instead.
    clued = {
        i for i in range(board.size)
        if not (i in path_cells and solution[i] == 0)
    }

    # BUG FIX: this used to be `cells = list(range(board.size))`, which walks
    # every cell on the board -- including the non-square path cells excluded
    # from `clued` above. When one of those excluded cells came up for its
    # "turn", `clued.discard(cell)` was a silent no-op (it was never in
    # `clued`), but the code still ran a uniqueness check on the unrelated,
    # unchanged `given` set. If THAT check happened to time out (UNKNOWN),
    # the fail-closed revert (`clued.add(cell)`) would wrongly INSERT the
    # excluded path cell into `clued` for the first time -- later rendered as
    # a shaded clue sitting on an arrow path. Only ever loop over cells that
    # are actually eligible to be removed.
    cells = list(clued)
    board.rng.shuffle(cells)
    if max_checks is not None:
        cells = cells[:max_checks]

    kept = 0
    unresolved = 0

    def try_remove(group: list[int], known_not_unique: bool = False) -> bool:
        nonlocal kept, unresolved
        # Removing a whole group at once is accepted only if uniqueness is proven
        # for all of it; by monotonicity that matches removing them one by one.
        # On failure, split and recurse in order so each decision is the same
        # one the one-at-a-time loop would make.
        status = SolveStatus.FEASIBLE
        if not known_not_unique:
            clued.difference_update(group)
            given = {i: solution[i] for i in clued}
            status = checker.check(given, time_limit=time_limit_per_check)
            if status == SolveStatus.INFEASIBLE:
                kept += len(group)
                return True
            clued.update(group)
        if len(group) == 1:
            if status == SolveStatus.UNKNOWN:
                unresolved += 1
            return False
        mid = len(group) // 2
        left_ok = try_remove(group[:mid])
        # If the whole group had an alternate and the left half was removed,
        # removing the right half recreates that exact clue set.
        try_remove(group[mid:], known_not_unique=left_ok and status == SolveStatus.FEASIBLE)
        return False

    pos = 0
    chunk = 2
    while pos < len(cells):
        group = cells[pos:pos + chunk]
        pos += len(group)
        chunk = min(chunk * 2, 8) if try_remove(group) else max(1, chunk // 2)
        if verbose:
            print(f"  carve {pos}/{len(cells)}, removed so far: {kept}", file=sys.stderr)

    if unresolved and verbose:
        print(f"  {unresolved} candidate removal(s) were inconclusive "
              f"(solver time limit) and were kept as clues to stay safe.",
              file=sys.stderr)

    given_squares = {i for i in clued if solution[i] == 1}
    given_shaded = {i for i in clued if solution[i] == 0}
    assert_no_shaded_path_cells(board, given_shaded)
    return given_squares, given_shaded, unresolved


def make_checker(board: Board) -> UniquenessChecker:
    cp = EvolominoCP(board.m, board.n, [a.path for a in board.arrows])
    solution = [1 if i in board.squares() else 0 for i in range(board.size)]
    return UniquenessChecker(cp, solution)


def assert_no_shaded_path_cells(board: Board, given_shaded: set[int]) -> None:
    """
    Safety net: no cell that lies on any arrow's path may ever be a shaded
    clue. Called after every clue-computation path (carve or --skip-carve),
    so if this invariant is ever violated -- by a future bug in carving,
    generation, or a new code path that forgets the rule -- we fail loudly
    at generation time instead of silently writing out a broken puzzle.
    """
    path_cells = {cell for arrow in board.arrows for cell in arrow.path}
    violating = given_shaded & path_cells
    if violating:
        raise AssertionError(
            f"invariant violated: {sorted(violating)} are shaded clues sitting "
            f"on an arrow path (arrow path cells must never be given as shaded). "
            f"This should be impossible -- please report this as a bug."
        )


def carve_to_unique_diverse(board: Board, time_limit_per_check: float = 10.0,
                             max_checks: int | None = None, passes: int = 1,
                             verbose: bool = False):
    """
    Runs carve_to_unique `passes` times -- each pass reshuffles the removal
    order internally, so different passes tend to keep different clue sets --
    and then picks ONE of those results at random.

    Without this, carving always converges toward a similarly-shaped
    greedy-minimal clue set for a given board, which made puzzles feel
    repetitive even when the underlying board differed. Picking randomly
    among several independently-carved clue sets adds noise to which cells
    end up given vs. blank, while every candidate is still individually
    proven unique (carve_to_unique itself is fail-closed).
    """
    passes = max(1, passes)
    # Shared across passes so later passes reuse earlier proofs/counterexamples.
    checker = make_checker(board)
    candidates = []
    total_unresolved = 0
    for p in range(passes):
        given_squares, given_shaded, unresolved = carve_to_unique(
            board, time_limit_per_check=time_limit_per_check,
            max_checks=max_checks, verbose=verbose, checker=checker)
        candidates.append((given_squares, given_shaded))
        total_unresolved += unresolved
        if verbose:
            print(f"  carve pass {p + 1}/{passes}: "
                  f"{len(given_squares) + len(given_shaded)} clues kept",
                  file=sys.stderr)
    given_squares, given_shaded = board.rng.choice(candidates)
    return given_squares, given_shaded, total_unresolved


def maximal_clues(board: Board) -> tuple[set[int], set[int]]:
    """
    Returns the largest legal clue set for this board:
      - every square is given as a square clue
      - every non-square, non-path cell is given as shaded
      - non-square path cells remain unclued by puzzle rule
    """
    given_squares = board.squares()
    path_cells = {cell for arrow in board.arrows for cell in arrow.path}
    given_shaded = {
        i for i in range(board.size)
        if i not in given_squares and i not in path_cells
    }
    assert_no_shaded_path_cells(board, given_shaded)
    return given_squares, given_shaded


def generate_board_with_baseline_uniqueness_retries(
    m: int, n: int, target_fill: float, seed: int | None,
    min_arrows: int, max_retries: int, verify_time_limit: float,
    verbose: bool = False, board_filter=None, **kwargs
) -> tuple[Board, int]:
    """
    Generates boards with incrementing seeds until BOTH conditions hold:
      1) generation yields at least `min_arrows`
      2) the maximal legal clue set is already uniquely solvable

    This catches structural ambiguities (e.g., extra unconstrained block slots
    along arrow paths) that carving can never remove, because those path cells
    are not legally clueable in the first place.

    board_filter: optional callable(board) -> bool. Boards it rejects are
    skipped (counted as a used attempt) before the baseline uniqueness solve,
    e.g. to avoid re-serving a recently used daily board.
    """
    base_seed = seed if seed is not None else random.SystemRandom().randrange(2**31)
    last_status = None
    for attempt in range(max_retries):
        trial_seed = base_seed + attempt
        try:
            board, used_seed = generate_board_with_arrow_retries(
                m, n, target_fill=target_fill, seed=trial_seed,
                min_arrows=min_arrows, max_retries=1, **kwargs)
        except RuntimeError:
            continue

        if board_filter is not None and not board_filter(board):
            if verbose:
                print(f"  rejected seed {used_seed} before carving: filtered out",
                      file=sys.stderr)
            continue

        given_squares, given_shaded = maximal_clues(board)
        status = verify_unique(board, given_squares, given_shaded,
                               time_limit=verify_time_limit)
        last_status = status
        if status == SolveStatus.INFEASIBLE:
            return board, used_seed

        if verbose:
            if status == SolveStatus.FEASIBLE:
                reason = "alternate solution exists"
            else:
                reason = f"could not prove uniqueness within {verify_time_limit}s"
            print(f"  rejected seed {used_seed} before carving: {reason}",
                  file=sys.stderr)

    status_note = ""
    if last_status is not None:
        status_note = f" Last baseline-check status: {last_status.name}."
    raise RuntimeError(
        f"Generation failed after {max_retries} seed(s): could not find a board "
        f"that satisfied min_arrows>={min_arrows} AND had a unique maximal clue set."
        f"{status_note}"
    )


def verify_unique(board: Board, given_squares: set[int], given_shaded: set[int],
                   time_limit: float = 60.0) -> SolveStatus:
    """
    Independent final check, run once after carving, on top of carve_to_unique's
    own fail-closed behavior. Re-proves that the given clue set has exactly the
    generated solution and no other. Returns the SolveStatus of the
    has_alternate_solution check -- callers should only trust the puzzle as
    unique if this is SolveStatus.INFEASIBLE.
    """
    arrow_paths = [a.path for a in board.arrows]
    cp = EvolominoCP(board.m, board.n, arrow_paths)
    solution = [1 if i in board.squares() else 0 for i in range(board.size)]
    given = {i: 1 for i in given_squares}
    given.update({i: 0 for i in given_shaded})
    return cp.has_alternate_solution(given, solution, time_limit=time_limit)


def min_block_footprint(min_blocks: int, first_block_size: int = 3) -> int:
    """Lower bound on occupied block cells for one arrow with `min_blocks`.

    In board.py, each successive block must be exactly +1 cell larger than the
    previous block, so sizes are:
      first_block_size, first_block_size+1, ..., first_block_size+min_blocks-1
    """
    return min_blocks * (2 * first_block_size + min_blocks - 1) // 2


def min_filled_budget_for_arrow(min_blocks: int, min_len: int = 3,
                                first_block_size: int = 3) -> int:
    """Lower bound for the generator's internal `filled()` counter per arrow.

    `filled()` counts both block-owner cells and path cells (with anchor cells
    effectively counted in both components). For a successful arrow with B
    blocks, path length must be at least max(min_len, B).
    """
    return min_block_footprint(min_blocks, first_block_size) + max(min_len, min_blocks)


def floor_for_fill_target(min_filled: int, board_cells: int) -> float:
    """Smallest fill ratio whose int(board_cells * fill) reaches min_filled."""
    return (min_filled + 1e-6) / board_cells


def apply_geometry_relaxation(args: argparse.Namespace, m: int, n: int,
                              user_set: dict[str, bool], ap: argparse.ArgumentParser) -> list[str]:
    """Make auto-tuned knobs geometry-aware, and fail loudly if fixed knobs are impossible."""
    notes: list[str] = []
    cells = m * n

    if args.min_arrows < 1:
        ap.error("--min-arrows must be >= 1")
    if args.min_blocks < 2:
        ap.error("--min-blocks must be >= 2")
    if args.max_extra_blocks < 0:
        ap.error("--max-extra-blocks must be >= 0")
    if args.max_block_size < 1:
        ap.error("--max-block-size must be >= 1")

    extra_high = args.max_extra_blocks if not args.no_block_count_noise else 0
    required_max_block_size = args.min_blocks + extra_high + 2
    if args.max_block_size < required_max_block_size:
        if user_set["max_block_size"]:
            extra_note = f" and --max-extra-blocks={args.max_extra_blocks}" if not args.no_block_count_noise else ""
            ap.error(
                f"--max-block-size={args.max_block_size} is incompatible with "
                f"--min-blocks={args.min_blocks}{extra_note}. "
                f"Need at least {required_max_block_size} because block sizes must grow by +1 each step."
            )
        old = args.max_block_size
        args.max_block_size = required_max_block_size
        notes.append(
            f"raised max_block_size {old}→{args.max_block_size} to satisfy +1 block-growth constraints"
        )

    def compact_cap_for_current() -> int:
        noise_extra = args.max_extra_blocks if not args.no_block_count_noise else 0
        return args.min_blocks + noise_extra + 2

    if not user_set["max_block_size"] and user_set["min_arrows"]:
        compact_cap = compact_cap_for_current()
        if args.max_block_size > compact_cap:
            old = args.max_block_size
            args.max_block_size = compact_cap
            notes.append(
                f"lowered max_block_size {old}→{args.max_block_size} to keep arrows compact for requested arrow count"
            )

    def geometry_ok(extra: int) -> bool:
        blocks_high = args.min_blocks + extra
        # Structural feasibility for the largest sampled block count.
        if args.max_block_size < blocks_high + 2:
            return False
        # Budget feasibility if all required arrows hit the largest sampled count.
        min_total_filled = args.min_arrows * min_filled_budget_for_arrow(blocks_high)
        return min_total_filled <= cells

    if not args.no_block_count_noise and args.max_extra_blocks > 0 and not geometry_ok(args.max_extra_blocks):
        if user_set["max_extra_blocks"]:
            ap.error(
                f"--max-extra-blocks={args.max_extra_blocks} makes the request geometrically impossible on {m}x{n} "
                f"with --min-arrows={args.min_arrows} and --min-blocks={args.min_blocks}. "
                f"Try lowering --max-extra-blocks and/or --min-blocks."
            )
        old = args.max_extra_blocks
        for extra in range(args.max_extra_blocks - 1, -1, -1):
            if geometry_ok(extra):
                args.max_extra_blocks = extra
                notes.append(
                    f"lowered max_extra_blocks {old}→{args.max_extra_blocks} so sampled block-count noise fits board geometry"
                )
                break
        else:
            if user_set["min_blocks"]:
                ap.error(
                    f"Even --max-extra-blocks=0 is impossible for --min-blocks={args.min_blocks}, "
                    f"--min-arrows={args.min_arrows} on {m}x{n}. Lower --min-blocks or --min-arrows."
                )

            old = args.min_blocks
            found = None
            for candidate_min_blocks in range(args.min_blocks - 1, 1, -1):
                candidate_required_max = candidate_min_blocks + 2
                if args.max_block_size < candidate_required_max and user_set["max_block_size"]:
                    continue
                if args.max_block_size < candidate_required_max:
                    args.max_block_size = candidate_required_max
                candidate_total = args.min_arrows * min_filled_budget_for_arrow(candidate_min_blocks)
                if candidate_total <= cells:
                    found = candidate_min_blocks
                    break
            if found is None:
                ap.error(
                    f"Could not find feasible auto-relaxation for {m}x{n} with --min-arrows={args.min_arrows}. "
                    f"Try lowering --min-arrows."
                )
            args.min_blocks = found
            args.max_extra_blocks = 0
            notes.append(
                f"lowered min_blocks {old}→{args.min_blocks} and max_extra_blocks→0 to restore feasibility"
            )

    if user_set["min_arrows"] and not user_set["min_blocks"] and not user_set["fill"]:
        # On smaller boards with higher arrow targets, huge block chains force
        # `fill` so high that generation stalls in practice. Relax min_blocks
        # down toward 2 to keep a reasonable arrow budget.
        practical_fill_cap = 0.62
        while args.min_blocks > 2:
            effective_extra = args.max_extra_blocks if not args.no_block_count_noise else 0
            min_total = args.min_arrows * min_filled_budget_for_arrow(args.min_blocks + effective_extra)
            required_fill_now = floor_for_fill_target(min_total, cells)
            if required_fill_now <= practical_fill_cap:
                break
            old = args.min_blocks
            args.min_blocks -= 1
            notes.append(
                f"lowered min_blocks {old}→{args.min_blocks} to keep required fill in a practical range"
            )

    if not user_set["max_block_size"] and user_set["min_arrows"]:
        compact_cap = compact_cap_for_current()
        if args.max_block_size > compact_cap:
            old = args.max_block_size
            args.max_block_size = compact_cap
            notes.append(
                f"lowered max_block_size {old}→{args.max_block_size} after block-count relaxation"
            )

    min_total_filled = args.min_arrows * min_filled_budget_for_arrow(args.min_blocks)
    required_fill = floor_for_fill_target(min_total_filled, cells)
    if args.fill < required_fill:
        if user_set["fill"]:
            ap.error(
                f"--fill={args.fill} is too low for --min-arrows={args.min_arrows} with current block settings "
                f"on {m}x{n}. Need fill >= {required_fill:.3f} to avoid stopping before enough arrows are placed."
            )
        old = args.fill
        args.fill = required_fill
        notes.append(
            f"raised fill {old:.3f}→{args.fill:.3f} so generator budget can place at least {args.min_arrows} arrows"
        )

    return notes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", type=int, default=None,
                    help="board size N for an NxN board; optional if both --rows and --cols are provided")
    ap.add_argument("--rows", type=int, default=None)
    ap.add_argument("--cols", type=int, default=None)
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--fill", type=float, default=None,
                    help="target fraction of board filled by blocks/arrows; "
                         "if omitted, auto-tuned from board dimensions")
    ap.add_argument("--skip-carve", action="store_true", help="skip uniqueness carving (fast, for large boards)")
    ap.add_argument("--carve-time-limit", type=float, default=10.0,
                     help="per-candidate-removal time limit during carving")
    ap.add_argument("--verify-time-limit", type=float, default=60.0,
                     help="time limit for the final independent uniqueness re-check")
    ap.add_argument("--max-carve-checks", type=int, default=None)
    ap.add_argument("--carve-passes", type=int, default=1,
                     help="carve this many independent times and keep a random result, "
                          "instead of always the single greedy-minimal clue set")
    ap.add_argument("--min-arrows", type=int, default=None,
                     help="regenerate (new seed) if generation produces fewer than this many arrows; "
                          "if omitted, auto-tuned from board dimensions")
    ap.add_argument("--max-gen-retries", type=int, default=30)

    # -- shape / block-count diversity knobs --
    ap.add_argument("--min-blocks", type=int, default=None,
                     help="minimum number of blocks (polyominoes) an arrow must gather; "
                          "if omitted, auto-tuned from board dimensions")
    ap.add_argument("--max-block-size", type=int, default=None,
                     help="largest a single block is allowed to grow to; "
                          "if omitted, auto-tuned from board dimensions")
    ap.add_argument("--max-extra-blocks", type=int, default=None,
                     help="each arrow independently samples its own block-count target between "
                          "--min-blocks and --min-blocks + this value, so arrows aren't all "
                          "stuck at exactly --min-blocks blocks")
    ap.add_argument("--first-block-single-chance", type=float, default=None,
                     help="probability an arrow's first block is forced to a single square; "
                          "otherwise its size is biased toward larger starts up to --max-block-size")
    ap.add_argument("--p-stop-arrow", type=float, default=None,
                     help="base per-step probability an arrow path stops growing; "
                          "if omitted, auto-tuned from board dimensions")
    ap.add_argument("--p-turn", type=float, default=None,
                     help="base probability an arrow path considers turning instead of going straight; "
                          "if omitted, auto-tuned from board dimensions")
    ap.add_argument("--p-stop-blocks", type=float, default=None,
                     help="base probability an arrow stops gathering more blocks once past --min-blocks")
    ap.add_argument("--no-block-count-noise", action="store_true",
                     help="disable per-arrow randomized block-count targets (always use --min-blocks)")
    ap.add_argument("--no-param-noise", action="store_true",
                     help="disable per-arrow jitter on p-stop-arrow / p-turn / p-stop-blocks")

    ap.add_argument("--out", type=str, required=True,
                    help="path to write the pzprv3 puzzle text (recommended suffix: .pzpr.txt)")
    ap.add_argument("--solution-out", type=str, default=None,
                    help="optional path for the plain-text solution grid; defaults to <out basename>.solution.txt")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--allow-unproven", action="store_true",
                     help="write the puzzle out even if final uniqueness could not be proven "
                          "in time (NOT recommended -- puzzle may have multiple solutions)")
    args = ap.parse_args()

    user_set = {
        "min_arrows": args.min_arrows is not None,
        "fill": args.fill is not None,
        "min_blocks": args.min_blocks is not None,
        "max_block_size": args.max_block_size is not None,
        "max_extra_blocks": args.max_extra_blocks is not None,
    }

    if args.size is None and (args.rows is None or args.cols is None):
        ap.error("provide either --size or both --rows and --cols")

    m = args.rows if args.rows is not None else args.size
    n = args.cols if args.cols is not None else args.size
    if m < 4 or n < 4:
        print(f"Board too small ({m}x{n}): need at least 4x4 for arrows/blocks to fit "
              f"(min arrow length 3, min 2 blocks).", file=sys.stderr)
        sys.exit(1)

    shortest_side = min(m, n)
    if shortest_side <= 5:
        auto = {
            "fill": 0.48,
            "min_arrows": 2,
            "min_blocks": 3,
            "max_block_size": 6,
            "max_extra_blocks": 2,
            "first_block_single_chance": 0.03,
            "p_stop_arrow": 0.20,
            "p_turn": 0.28,
            "p_stop_blocks": 0.12,
        }
    elif shortest_side <= 8:
        auto = {
            "fill": 0.50,
            "min_arrows": 2,
            "min_blocks": 3,
            "max_block_size": 8,
            "max_extra_blocks": 2,
            "first_block_single_chance": 0.00,
            "p_stop_arrow": 0.20,
            "p_turn": 0.24,
            "p_stop_blocks": 0.14,
        }
    elif shortest_side <= 12:
        auto = {
            "fill": 0.52,
            "min_arrows": 1,
            "min_blocks": 5,
            "max_block_size": 10,
            "max_extra_blocks": 6,
            "first_block_single_chance": 0.00,
            "p_stop_arrow": 0.13,
            "p_turn": 0.22,
            "p_stop_blocks": 0.05,
        }
    else:
        auto = {
            "fill": 0.54,
            "min_arrows": 1,
            "min_blocks": 6,
            "max_block_size": 12,
            "max_extra_blocks": 8,
            "first_block_single_chance": 0.00,
            "p_stop_arrow": 0.11,
            "p_turn": 0.20,
            "p_stop_blocks": 0.03,
        }

    args.min_arrows = auto["min_arrows"] if args.min_arrows is None else args.min_arrows
    args.fill = auto["fill"] if args.fill is None else args.fill
    args.min_blocks = auto["min_blocks"] if args.min_blocks is None else args.min_blocks
    args.max_block_size = auto["max_block_size"] if args.max_block_size is None else args.max_block_size
    args.max_extra_blocks = auto["max_extra_blocks"] if args.max_extra_blocks is None else args.max_extra_blocks
    args.first_block_single_chance = (
        auto["first_block_single_chance"]
        if args.first_block_single_chance is None
        else args.first_block_single_chance
    )
    args.p_stop_arrow = auto["p_stop_arrow"] if args.p_stop_arrow is None else args.p_stop_arrow
    args.p_turn = auto["p_turn"] if args.p_turn is None else args.p_turn
    args.p_stop_blocks = auto["p_stop_blocks"] if args.p_stop_blocks is None else args.p_stop_blocks

    relaxation_notes = apply_geometry_relaxation(args, m, n, user_set, ap)
    for note in relaxation_notes:
        print(f"Auto-relax: {note}", file=sys.stderr)

    if args.verbose:
        print(
            "Auto-tuned generation knobs: "
            f"min_arrows={args.min_arrows}, fill={args.fill}, "
            f"min_blocks={args.min_blocks}, max_block_size={args.max_block_size}, "
            f"max_extra_blocks={args.max_extra_blocks}, first_block_single_chance={args.first_block_single_chance}, "
            f"p_stop_arrow={args.p_stop_arrow}, p_turn={args.p_turn}, p_stop_blocks={args.p_stop_blocks}",
            file=sys.stderr,
        )

    t0 = time.time()
    try:
        board, used_seed = generate_board_with_baseline_uniqueness_retries(
            m, n, target_fill=args.fill, seed=args.seed,
            min_arrows=args.min_arrows, max_retries=args.max_gen_retries,
            verify_time_limit=args.verify_time_limit, verbose=args.verbose,
            min_blocks=args.min_blocks, max_block_size=args.max_block_size,
            p_stop_arrow=args.p_stop_arrow, p_turn=args.p_turn,
            p_stop_blocks=args.p_stop_blocks,
            p_single_first_block=args.first_block_single_chance,
            max_extra_blocks=args.max_extra_blocks,
            block_count_noise=not args.no_block_count_noise,
            param_noise=not args.no_param_noise)
    except RuntimeError as e:
        print(f"Generation failed: {e}", file=sys.stderr)
        sys.exit(1)
    gen_time = time.time() - t0

    num_arrows = len(board.arrows)
    num_squares = len(board.squares())
    block_counts = [len(a.blocks) for a in board.arrows]
    seed_note = f" (seed={used_seed})" if used_seed != args.seed else ""
    print(f"Generated {m}x{n} board: {num_arrows} arrows, {num_squares} squares, "
          f"blocks/arrow={block_counts} ({gen_time:.2f}s){seed_note}", file=sys.stderr)

    if args.skip_carve:
        given_squares, given_shaded = maximal_clues(board)
        # (all cells given -- i.e. full solution shown; use only for a quick look,
        # except path cells that are empty, which are kept blank by rule.)
    else:
        t1 = time.time()
        given_squares, given_shaded, unresolved = carve_to_unique_diverse(
            board, time_limit_per_check=args.carve_time_limit,
            max_checks=args.max_carve_checks, passes=args.carve_passes,
            verbose=args.verbose)
        carve_time = time.time() - t1
        print(f"Carved to unique in {carve_time:.2f}s "
              f"({len(given_squares) + len(given_shaded)} clues remain out of {board.size}, "
              f"{unresolved} inconclusive check(s) kept as clues to be safe, "
              f"{args.carve_passes} carve pass(es))",
              file=sys.stderr)

        # Independent final proof: re-check the whole clue set from scratch. This
        # is the guarantee the "carve to unique if possible" request needs --
        # carve_to_unique already fails closed per-removal, but this is a cheap
        # extra confirmation before anything gets written out.
        status = verify_unique(board, given_squares, given_shaded,
                                time_limit=args.verify_time_limit)
        if status == SolveStatus.INFEASIBLE:
            print("Uniqueness verified: no alternate solution exists.", file=sys.stderr)
        elif status == SolveStatus.FEASIBLE:
            print("ERROR: an alternate solution was found for the carved clue set. "
                  "This indicates baseline ambiguity that should have been rejected "
                  "during generation retries.",
                  file=sys.stderr)
            if not args.allow_unproven:
                sys.exit(1)
        else:  # UNKNOWN
            msg = (f"Could not PROVE uniqueness within {args.verify_time_limit}s "
                   f"(status: unknown). ")
            if args.allow_unproven:
                print(msg + "Writing puzzle anyway (--allow-unproven set).", file=sys.stderr)
            else:
                print(msg + "Refusing to write an unproven puzzle -- rerun with a higher "
                      "--verify-time-limit, or pass --allow-unproven to accept the risk.",
                      file=sys.stderr)
                sys.exit(1)

    output = render_pzprv3(board, given_squares, given_shaded)
    with open(args.out, "w") as f:
        f.write(output)
    print(f"Wrote {args.out}", file=sys.stderr)

    solution_out = args.solution_out or default_solution_path(args.out)
    solution_text = render_solution_grid(board)
    with open(solution_out, "w") as f:
        f.write(solution_text + "\n")
    print(f"Wrote {solution_out}", file=sys.stderr)


if __name__ == "__main__":
    main()
