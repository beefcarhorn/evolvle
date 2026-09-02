"""
Generate Evolomino puzzles at the sizes benchmarked in Nikolaev & Myasnikov
(arXiv:2603.09483): 5x5 up to 18x18.

Usage:
    python3 generate.py --size 8 --out puzzle_8x8.txt
    python3 generate.py --size 14 --skip-carve   # faster, no uniqueness carving
"""

from __future__ import annotations
import argparse
import random
import sys
import time

from board import generate_board, generate_board_with_retries, Board
from solver import EvolominoCP, SolveStatus

ARROW_GLYPHS = {
    "N": "^", "S": "v", "E": ">", "W": "<",
}
REVERSE_DIR = {"N": "S", "S": "N", "E": "W", "W": "E"}
CORNER_GLYPH = {
    frozenset({"N", "S"}): "\u2502",  # │
    frozenset({"E", "W"}): "\u2500",  # ─
    frozenset({"S", "E"}): "\u250c",  # ┌
    frozenset({"S", "W"}): "\u2510",  # ┐
    frozenset({"N", "E"}): "\u2514",  # └
    frozenset({"N", "W"}): "\u2518",  # ┘
}


def dir_between(board: Board, i: int, j: int) -> str:
    ri, ci = board.rc(i)
    rj, cj = board.rc(j)
    if rj == ri - 1:
        return "N"
    if rj == ri + 1:
        return "S"
    if cj == ci + 1:
        return "E"
    return "W"


def arrow_start_label(a_idx: int) -> str:
    """A, B, C, ... Z, then AA, AB, ... for arrow index a_idx (0-based)."""
    letters = []
    n = a_idx
    while True:
        n, r = divmod(n, 26)
        letters.append(chr(ord("A") + r))
        if n == 0:
            break
        n -= 1
    return "".join(reversed(letters))


def render(board: Board, given_squares: set[int], given_shaded: set[int]) -> str:
    """
    Render the puzzle as given to the player. Each cell is a 2-character
    token: [path glyph][clue status].

    Path glyph (always shown for every cell on an arrow's path, REGARDLESS
    of whether that cell also carries a clue -- the arrow line itself is
    always fully given, only the square/shaded status is what gets carved):
      A, B, C...  the cell where that arrow starts (letter = which arrow)
      -  |  (box-drawing corners: turns of the path)
      ^ v < >     the arrowhead -- direction of travel on the FINAL step
      (space)     this cell is not on any arrow's path

    Clue status (second character):
      #  a given square (must be a square in the solution)
      *  given shaded (forced empty -- no square here)
      .  blank -- not given; you must work out whether it's a square or not
    """
    path_glyph = {}
    for a_idx, arrow in enumerate(board.arrows):
        path = arrow.path
        if len(path) == 1:
            path_glyph[path[0]] = arrow_start_label(a_idx)
            continue
        for idx, cell in enumerate(path):
            if idx == 0:
                path_glyph[cell] = arrow_start_label(a_idx)
            elif idx == len(path) - 1:
                d = dir_between(board, path[idx - 1], path[idx])
                path_glyph[cell] = ARROW_GLYPHS[d]
            else:
                d_in = dir_between(board, path[idx - 1], path[idx])
                d_out = dir_between(board, path[idx], path[idx + 1])
                side1 = REVERSE_DIR[d_in]
                side2 = d_out
                if side1 == side2:
                    # shouldn't happen (path never doubles back), but be safe
                    path_glyph[cell] = "\u2502" if side1 in ("N", "S") else "\u2500"
                else:
                    path_glyph[cell] = CORNER_GLYPH[frozenset({side1, side2})]

    rows = []
    for r in range(board.m):
        tokens = []
        for c in range(board.n):
            i = board.idx(r, c)
            first = path_glyph.get(i, " ")
            if i in given_squares:
                second = "#"
            elif i in given_shaded:
                second = "*"
            else:
                second = "."
            tokens.append(first + second)
        rows.append(" ".join(tokens))

    legend = (
        "Each cell is [path glyph][clue]:\n"
        "  path glyph: A/B/C... = where that arrow starts | \u2500 \u2502 \u250c \u2510 \u2514 \u2518 = the path "
        "(straight or turning) | ^v<> = arrowhead, points in the final direction of travel | "
        "(blank) = not on any arrow's path\n"
        "  clue:       # = given square | * = given shaded (forced empty) | . = blank, solve it\n"
        "  A cell can be BOTH on a path and clued -- e.g. '\u2510#' is an arrow turning through a "
        "cell that is also a given square."
    )
    return "\n".join(rows) + "\n\n" + legend


def render_solution(board: Board) -> str:
    squares = board.squares()
    rows = []
    for r in range(board.m):
        row_chars = []
        for c in range(board.n):
            i = board.idx(r, c)
            row_chars.append("#" if i in squares else ".")
        rows.append(" ".join(row_chars))
    return "\n".join(rows)


def carve_to_unique(board: Board, time_limit_per_check: float = 10.0,
                     max_checks: int | None = None, verbose: bool = False):
    """
    Greedy clue removal preserving solution uniqueness (mirrors CarveToUnique
    in the paper). Starts from every cell being a clue (square or shaded) and
    removes clues one at a time in random order, keeping the removal only if
    the solver PROVES no alternate solution exists.

    Fail-closed: if the solver can't prove uniqueness within the time limit
    (SolveStatus.UNKNOWN), the removal is reverted rather than accepted --
    an unproven puzzle would silently ship as "unique" otherwise.
    """
    arrow_paths = [a.path for a in board.arrows]
    cp = EvolominoCP(board.m, board.n, arrow_paths)

    solution = [1 if i in board.squares() else 0 for i in range(board.size)]
    path_cells = {cell for arrow in board.arrows for cell in arrow.path}

    # Rule: arrow path cells can never be given as shaded clues ('*').
    # Any path cell that is not a square starts blank instead.
    clued = {
        i for i in range(board.size)
        if not (i in path_cells and solution[i] == 0)
    }

    cells = list(range(board.size))
    board.rng.shuffle(cells)
    if max_checks is not None:
        cells = cells[:max_checks]

    kept = 0
    unresolved = 0
    for idx, cell in enumerate(cells):
        clued.discard(cell)
        given = {i: solution[i] for i in clued}
        status = cp.has_alternate_solution(given, solution, time_limit=time_limit_per_check)
        if status != SolveStatus.INFEASIBLE:
            # either a genuine alternate solution exists (FEASIBLE) or we
            # couldn't prove uniqueness in time (UNKNOWN) -- revert either way
            clued.add(cell)
            if status == SolveStatus.UNKNOWN:
                unresolved += 1
        else:
            kept += 1
        if verbose and idx % 10 == 0:
            print(f"  carve {idx+1}/{len(cells)}, removed so far: {kept}", file=sys.stderr)

    if unresolved and verbose:
        print(f"  {unresolved} candidate removal(s) were inconclusive "
              f"(solver time limit) and were kept as clues to stay safe.",
              file=sys.stderr)

    given_squares = {i for i in clued if solution[i] == 1}
    given_shaded = {i for i in clued if solution[i] == 0}
    return given_squares, given_shaded, unresolved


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", type=int, required=True, help="board size N for an NxN board")
    ap.add_argument("--rows", type=int, default=None)
    ap.add_argument("--cols", type=int, default=None)
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--fill", type=float, default=0.55, help="target fraction of board filled by blocks/arrows")
    ap.add_argument("--skip-carve", action="store_true", help="skip uniqueness carving (fast, for large boards)")
    ap.add_argument("--carve-time-limit", type=float, default=10.0,
                     help="per-candidate-removal time limit during carving")
    ap.add_argument("--verify-time-limit", type=float, default=60.0,
                     help="time limit for the final independent uniqueness re-check")
    ap.add_argument("--max-carve-checks", type=int, default=None)
    ap.add_argument("--min-arrows", type=int, default=1,
                     help="regenerate (new seed) if generation produces fewer than this many arrows")
    ap.add_argument("--max-gen-retries", type=int, default=30)
    ap.add_argument("--out", type=str, default=None)
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--allow-unproven", action="store_true",
                     help="write the puzzle out even if final uniqueness could not be proven "
                          "in time (NOT recommended -- puzzle may have multiple solutions)")
    args = ap.parse_args()

    m = args.rows or args.size
    n = args.cols or args.size
    if m < 4 or n < 4:
        print(f"Board too small ({m}x{n}): need at least 4x4 for arrows/blocks to fit "
              f"(min arrow length 3, min 2 blocks).", file=sys.stderr)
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

    num_arrows = len(board.arrows)
    num_squares = len(board.squares())
    seed_note = f" (seed={used_seed})" if used_seed != args.seed else ""
    print(f"Generated {m}x{n} board: {num_arrows} arrows, {num_squares} squares "
          f"({gen_time:.2f}s){seed_note}", file=sys.stderr)

    if args.skip_carve:
          given_squares = board.squares()
          path_cells = {cell for arrow in board.arrows for cell in arrow.path}
          given_shaded = {
              i for i in range(board.size)
              if i not in given_squares and i not in path_cells
          }
          # (all cells given -- i.e. full solution shown; use only for a quick look,
          # except path cells that are empty, which are kept blank by rule.)
    else:
        t1 = time.time()
        given_squares, given_shaded, unresolved = carve_to_unique(
            board, time_limit_per_check=args.carve_time_limit,
            max_checks=args.max_carve_checks, verbose=args.verbose)
        carve_time = time.time() - t1
        print(f"Carved to unique in {carve_time:.2f}s "
              f"({len(given_squares) + len(given_shaded)} clues remain out of {board.size}, "
              f"{unresolved} inconclusive check(s) kept as clues to be safe)",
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
            print("ERROR: an alternate solution was found for the carved clue set -- "
                  "this should not happen with the fail-closed carver. Please report this.",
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

    puzzle_text = render(board, given_squares, given_shaded)
    solution_text = render_solution(board)

    output = (
        f"Evolomino puzzle {m}x{n}  (arrows={num_arrows}, seed={used_seed})\n\n"
        f"{puzzle_text}\n\n"
        f"--- solution ---\n{solution_text}\n"
    )

    if args.out:
        with open(args.out, "w") as f:
            f.write(output)
        print(f"Wrote {args.out}", file=sys.stderr)
    else:
        print(output)


if __name__ == "__main__":
    main()