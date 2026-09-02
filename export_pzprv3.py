"""
export_pzprv3.py

Generates an Evolomino puzzle (reusing the generation/carving logic already
in board.py, solver.py, generate.py) and writes it out in the pzprv3 text
format that puzz.link expects, instead of the human-readable render that
generate.py normally produces.

Run it from the same directory as generate.py / board.py / solver.py:

    python3 export_pzprv3.py --size 12 --seed 3 --out puzzle_12x12.pzpr.txt

All the generation flags from generate.py (--fill, --skip-carve,
--carve-time-limit, etc.) work the same way here.
"""

from __future__ import annotations
import argparse
import sys
import time

from board import generate_board_with_retries, Board
from solver import SolveStatus
from generate import carve_to_unique, verify_unique


def format_grid(rows) -> str:
    """Space-separated tokens per row, trailing space, one row per line --
    matches the layout puzz.link's pzprv3 files use."""
    return "\n".join(" ".join(str(v) for v in row) + " " for row in rows)


def render_pzprv3(board: Board, given_squares: set[int], given_shaded: set[int]) -> str:
    m, n = board.m, board.n

    # Layer 1: the puzzle's given clues.
    #   '#' = given shaded (forced empty) cell
    #   '0' = given / pre-placed square
    #   '.' = ungiven, left for the solver
    # NOTE: the '0' marker for a given square is inferred from a single
    # hand-verified example, not from the pzprjs source for evolomino --
    # if puzz.link renders it oddly, this is the first thing to recheck.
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

    # Layers 2-3: the arrow path(s), encoded as directed borders between
    # adjacent cells (verified against a hand-traced example):
    #   vertical[r][c]   -> border between (r, c) and (r, c+1)
    #   horizontal[r][c] -> border between (r, c) and (r+1, c)
    #   0 = no arrow edge there
    #   2 = an arrow crosses it going right / down
    #   1 = an arrow crosses it going left / up
    # This works for any number of arrows: no two arrow paths ever share
    # or touch a cell, so each border unambiguously belongs to at most
    # one arrow's path -- no need to track which arrow it came from.
    vertical = [[0] * (n - 1) for _ in range(m)]
    horizontal = [[0] * n for _ in range(m - 1)]
    for arrow in board.arrows:
        path = arrow.path
        for a, b in zip(path, path[1:]):
            ra, ca = board.rc(a)
            rb, cb = board.rc(b)
            if ra == rb:
                col = min(ca, cb)
                vertical[ra][col] = 2 if cb > ca else 1
            else:
                row = min(ra, rb)
                horizontal[row][ca] = 2 if rb > ra else 1

    # Layer 4: blank answer/aux layer -- this is what the solver fills in
    # on puzz.link, so it starts empty for a freshly generated puzzle.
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", type=int, required=True)
    ap.add_argument("--rows", type=int, default=None)
    ap.add_argument("--cols", type=int, default=None)
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--fill", type=float, default=0.55)
    ap.add_argument("--skip-carve", action="store_true",
                     help="skip uniqueness carving -- every cell becomes a given, "
                          "useful as a quick sanity-check upload")
    ap.add_argument("--carve-time-limit", type=float, default=10.0)
    ap.add_argument("--verify-time-limit", type=float, default=60.0)
    ap.add_argument("--max-carve-checks", type=int, default=None)
    ap.add_argument("--min-arrows", type=int, default=1)
    ap.add_argument("--max-gen-retries", type=int, default=30)
    ap.add_argument("--out", type=str, required=True, help="path to write the .pzpr text file")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--allow-unproven", action="store_true")
    args = ap.parse_args()

    m = args.rows or args.size
    n = args.cols or args.size
    if m < 4 or n < 4:
        print(f"Board too small ({m}x{n}): need at least 4x4.", file=sys.stderr)
        sys.exit(1)

    t0 = time.time()
    try:
        board, used_seed = generate_board_with_retries(
            m, n, target_fill=args.fill, seed=args.seed,
            min_arrows=args.min_arrows, max_retries=args.max_gen_retries)
    except RuntimeError as e:
        print(f"Generation failed: {e}", file=sys.stderr)
        sys.exit(1)
    gen_time = time.time() - t0
    print(f"Generated {m}x{n} board: {len(board.arrows)} arrows, "
          f"{len(board.squares())} squares ({gen_time:.2f}s, seed={used_seed})",
          file=sys.stderr)

    if args.skip_carve:
        given_squares = board.squares()
        path_cells = {cell for arrow in board.arrows for cell in arrow.path}
        given_shaded = {
            i for i in range(board.size)
            if i not in given_squares and i not in path_cells
        }
    else:
        given_squares, given_shaded, unresolved = carve_to_unique(
            board, time_limit_per_check=args.carve_time_limit,
            max_checks=args.max_carve_checks, verbose=args.verbose)
        print(f"Carved to unique ({len(given_squares) + len(given_shaded)} "
              f"clues remain out of {board.size}, {unresolved} inconclusive)",
              file=sys.stderr)

        status = verify_unique(board, given_squares, given_shaded,
                                time_limit=args.verify_time_limit)
        if status == SolveStatus.INFEASIBLE:
            print("Uniqueness verified.", file=sys.stderr)
        elif status == SolveStatus.FEASIBLE:
            print("ERROR: alternate solution found -- carver bug, please report.",
                  file=sys.stderr)
            if not args.allow_unproven:
                sys.exit(1)
        else:
            msg = f"Could not prove uniqueness within {args.verify_time_limit}s."
            if args.allow_unproven:
                print(msg + " Writing anyway (--allow-unproven).", file=sys.stderr)
            else:
                print(msg + " Rerun with a higher --verify-time-limit or pass "
                      "--allow-unproven.", file=sys.stderr)
                sys.exit(1)

    pzprv3_text = render_pzprv3(board, given_squares, given_shaded)
    with open(args.out, "w") as f:
        f.write(pzprv3_text)
    print(f"Wrote {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()