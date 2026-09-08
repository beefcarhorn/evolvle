"""
Core board representation + randomized puzzle-instance generation for Evolomino,
following the generation algorithm (Algorithm 1) in:
 
Nikolaev & Myasnikov, "An Integer Linear Programming Model for the Evolomino
Puzzle" (arXiv:2603.09483, May 2026).
 
Cells are indexed row-major: cell(r, c) = r * n + c.
"""
 
from __future__ import annotations
import random
from dataclasses import dataclass, field
 
DIRS = {
    "N": (-1, 0),
    "S": (1, 0),
    "E": (0, 1),
    "W": (0, -1),
}
DIR_LIST = list(DIRS.values())
 
 
@dataclass
class Arrow:
    path: list[int]           # ordered cell indices, start -> end
    blocks: list[list[int]] = field(default_factory=list)  # list of block cell-lists, in order
 
    @property
    def anchors(self) -> list[int]:
        """The single arrow-path cell belonging to each block, in block order."""
        return [b[0] for b in getattr(self, "_anchors", [])] if False else self._anchor_list()
 
    def _anchor_list(self):
        return getattr(self, "_anchors", [])
 
 
class Board:
    """
    Mutable board state used during generation.
 
    self.owner[i]  -> None (free), ('arrow', a_idx) if i is on an arrow path but
                       not yet claimed by a block, or ('block', a_idx, k) if cell i
                       belongs to block k of arrow a_idx.
    self.on_path[i] -> arrow index if i lies on some arrow's path, else None.
    """
 
    def __init__(self, m: int, n: int, rng: random.Random | None = None):
        self.m = m
        self.n = n
        self.size = m * n
        self.rng = rng or random.Random()
        self.owner: list[tuple | None] = [None] * self.size
        self.on_path: list[int | None] = [None] * self.size
        self.arrows: list[Arrow] = []
 
    # -- geometry helpers -------------------------------------------------
    def rc(self, i: int) -> tuple[int, int]:
        return divmod(i, self.n)
 
    def idx(self, r: int, c: int) -> int:
        return r * self.n + c
 
    def in_bounds(self, r: int, c: int) -> bool:
        return 0 <= r < self.m and 0 <= c < self.n
 
    def neighbors(self, i: int):
        r, c = self.rc(i)
        for dr, dc in DIR_LIST:
            nr, nc = r + dr, c + dc
            if self.in_bounds(nr, nc):
                yield self.idx(nr, nc)
 
    def is_free(self, i: int) -> bool:
        """Free = not already claimed by any arrow path or block."""
        return self.owner[i] is None and self.on_path[i] is None
 
    # -- reachable region C_a ---------------------------------------------
    def reachable_region(self, path_cells: set[int], exclude: set[int] = frozenset()) -> set[int]:
        """
        BFS from the arrow's path cells across free cells (cells not on any
        OTHER arrow's path and not owned by any block), mirroring C_a in the paper.
        Cells already on this arrow's own path are included as seeds.
        """
        seen = set(path_cells)
        frontier = list(path_cells)
        while frontier:
            cur = frontier.pop()
            for nb in self.neighbors(cur):
                if nb in seen or nb in exclude:
                    continue
                if nb in path_cells:
                    seen.add(nb)
                    frontier.append(nb)
                    continue
                if self.is_free(nb):
                    seen.add(nb)
                    frontier.append(nb)
        return seen
 
    # -- summary for downstream use ----------------------------------------
    def squares(self) -> set[int]:
        return {i for i, o in enumerate(self.owner) if o is not None and o[0] == "block"}
 
    def to_dict(self) -> dict:
        return {
            "m": self.m,
            "n": self.n,
            "arrows": [a.path for a in self.arrows],
            "blocks": [a.blocks for a in self.arrows],
        }
 
 
# --------------------------------------------------------------------------
# Arrow-path generation: biased random walk (prefers going straight)
# --------------------------------------------------------------------------
 
def try_grow_arrow_path(board: Board, min_len: int, p_stop: float, p_turn: float) -> list[int] | None:
    rng = board.rng
    start = rng.randrange(board.size)
    if not board.is_free(start):
        return None
 
    dirs = list(DIR_LIST)
    rng.shuffle(dirs)
    cur_dir = dirs[0]
    r, c = board.rc(start)
    path = [start]
    visited = {start}
 
    while True:
        if rng.random() < p_stop and len(path) >= min_len:
            break
 
        # decide direction: usually keep going straight, sometimes turn
        candidates = [cur_dir]
        if rng.random() < p_turn:
            candidates = dirs[:]
            rng.shuffle(candidates)
        else:
            candidates = [cur_dir] + [d for d in dirs if d != cur_dir]
 
        moved = False
        for d in candidates:
            nr, nc = r + d[0], c + d[1]
            if not board.in_bounds(nr, nc):
                continue
            ni = board.idx(nr, nc)
            if ni in visited or not board.is_free(ni):
                continue
            r, c = nr, nc
            cur_dir = d
            path.append(ni)
            visited.add(ni)
            moved = True
            break
 
        if not moved:
            break  # stuck
 
    if len(path) < min_len:
        return None
    return path
 
 
# --------------------------------------------------------------------------
# Block placement (backtracking), following PlaceBlocks in Algorithm 1
# --------------------------------------------------------------------------
 
TRANSLATIONS_CACHE: dict[tuple[int, int], list[tuple[int, int]]] = {}
 
 
def all_translations(m: int, n: int):
    key = (m, n)
    if key not in TRANSLATIONS_CACHE:
        out = []
        for p in range(-(m - 1), m):
            for q in range(-(n - 1), n):
                if abs(p) + abs(q) > 1:
                    out.append((p, q))
        TRANSLATIONS_CACHE[key] = out
    return TRANSLATIONS_CACHE[key]


def sample_first_block_size(rng: random.Random, max_block_size: int,
                             p_single: float = 0.15) -> int:
    """
    Randomized starting-shape size for an arrow's first block.

    Previously this was `1 if rng.random() < 0.35 else rng.randint(1, min(3, max_block_size))`,
    which (a) capped starting shapes at 3 cells regardless of max_block_size, and
    (b) forced a single square roughly 55-60% of the time once you account for
    randint(1,3) also landing on 1. That's why puzzles kept opening with the same
    "one square -> domino" shape.

    Now: only a small, explicit chance of a single-square start, and otherwise a
    high-biased draw from 3..max_block_size when possible (or 2..max on tiny caps).
    `place_blocks` then tries that size
    first and falls back downward, which keeps generation robust while making
    larger first shapes more likely when they fit.
    """
    if max_block_size <= 1:
        return 1
    if rng.random() < p_single:
        return 1
    lower = 3 if max_block_size >= 3 else 2
    return max(rng.randint(lower, max_block_size), rng.randint(lower, max_block_size))
 
 
def grow_random_polyomino(board: Board, region: set[int], anchor: int, size: int) -> list[int] | None:
    """Randomly grow a connected polyomino of exactly `size` cells inside
    `region`, starting from `anchor`."""
    rng = board.rng
    cells = [anchor]
    frontier = set()
    frontier_owned = {c for c in board.neighbors(anchor) if c in region and c not in cells}
    frontier = list(frontier_owned)
    tries = 0
    while len(cells) < size:
        if not frontier:
            return None
        rng.shuffle(frontier)
        nxt = frontier.pop()
        if nxt in cells:
            continue
        cells.append(nxt)
        for nb in board.neighbors(nxt):
            if nb in region and nb not in cells and nb not in frontier:
                frontier.append(nb)
        tries += 1
        if tries > size * 50:
            return None
    return cells
 
 
def translate(cells: list[int], p: int, q: int, board: Board) -> list[int] | None:
    out = []
    for i in cells:
        r, c = board.rc(i)
        nr, nc = r + p, c + q
        if not board.in_bounds(nr, nc):
            return None
        out.append(board.idx(nr, nc))
    return out
 
 
def _touches_other_block(board: Board, new_block: list[int], extra_occupied: set[int]) -> bool:
    """True if any cell of new_block is grid-adjacent to a cell belonging to a
    DIFFERENT block -- either already committed on the board (other arrows) or
    already placed earlier in this same arrow's chain (extra_occupied)."""
    s = set(new_block)
    for c in new_block:
        for nb in board.neighbors(c):
            if nb in s:
                continue
            owner = board.owner[nb]
            if owner is not None and owner[0] == "block":
                return True
            if nb in extra_occupied:
                return True
    return False
 
 
def place_blocks(board: Board, path: list[int], min_blocks: int, p_stop_blocks: float,
                  max_block_size: int, max_attempts_per_level: int = 40,
                  p_single_first_block: float = 0.15):
    """
    Backtracking placement of a sequence of evolving blocks along `path`,
    mirroring PlaceBlocks/CarveToUnique's sibling in Algorithm 1.
    Returns (blocks, region) on success, or None on failure.
    """
    rng = board.rng
    region = board.reachable_region(set(path))
    path_set = set(path)
    trans = all_translations(board.m, board.n)
 
    def recurse(blocks: list[list[int]], used: set[int], last_path_idx: int):
        if len(blocks) >= min_blocks and rng.random() < p_stop_blocks:
            return blocks
 
        # candidate anchor positions further along the path than the last block
        candidates = list(range(last_path_idx + 1, len(path)))
        rng.shuffle(candidates)
 
        for cand_idx in candidates[:max_attempts_per_level]:
            anchor = path[cand_idx]
            if anchor in used:
                continue
 
            if not blocks:
                preferred_size = sample_first_block_size(rng, max_block_size, p_single_first_block)
                # a block may contain exactly one path cell (its anchor) -- exclude
                # all other path cells from the growable region
                free_region = {c for c in region if c not in used and (c == anchor or c not in path_set)}

                size_candidates = [preferred_size]
                fallback_floor = 3 if max_block_size >= 3 else 2
                if preferred_size > fallback_floor:
                    size_candidates.extend(range(preferred_size - 1, fallback_floor - 1, -1))

                for size in size_candidates:
                    new_block = grow_random_polyomino(board, free_region, anchor, size)
                    if new_block is None:
                        continue
                    if any(b in used for b in new_block):
                        continue
                    if sum(1 for cc in new_block if cc in path_set) != 1:
                        continue
                    if _touches_other_block(board, new_block, used):
                        continue
                    blocks.append(new_block)
                    used2 = used | set(new_block)
                    res = recurse(blocks, used2, cand_idx)
                    if res is not None:
                        return res
                    blocks.pop()
                # If larger starts fail downstream, keep trying smaller starts
                # at the same anchor before giving up on this candidate.
                continue
 
            prev = blocks[-1]
            if len(prev) + 1 > max_block_size:
                continue
            trs = trans[:]
            rng.shuffle(trs)
            found = False
            for (p, q) in trs[:max(60, max_attempts_per_level * 2)]:
                shifted = translate(prev, p, q, board)
                if shifted is None:
                    continue
                if any(s in used or s not in region for s in shifted):
                    continue
                # exactly one cell of shifted block must be `anchor` (on path, later index),
                # and no OTHER path cell may be swept up into this block
                if anchor not in shifted:
                    continue
                if any(s in path_set and s != anchor for s in shifted):
                    continue
                # find a new cell adjacent to shifted block to grow by one (not on
                # any other path cell of this arrow)
                shifted_set = set(shifted)
                growth_candidates = set()
                for s in shifted:
                    for nb in board.neighbors(s):
                        if nb in region and nb not in used and nb not in shifted_set \
                                and nb not in path_set:
                            growth_candidates.add(nb)
                if not growth_candidates:
                    continue
                growth_candidates = list(growth_candidates)
                rng.shuffle(growth_candidates)
                placed_ok = False
                for new_cell in growth_candidates:
                    new_block = shifted + [new_cell]
                    if any(bc in used for bc in new_block):
                        continue
                    if _touches_other_block(board, new_block, used):
                        continue
                    blocks.append(new_block)
                    used2 = used | set(new_block)
                    res = recurse(blocks, used2, cand_idx)
                    if res is not None:
                        return res
                    blocks.pop()
                    placed_ok = True
                    break
                if not placed_ok:
                    continue
                found = True
                break
            if found:
                continue
 
        if len(blocks) >= min_blocks:
            return blocks
        return None
 
    result = recurse([], set(), -1)
    if result is None or len(result) < min_blocks:
        return None
    return result, region
 
 
def try_add_arrow(board: Board, min_len: int, min_blocks: int, max_block_size: int,
                   p_stop_arrow: float, p_turn: float, p_stop_blocks: float,
                   p_single_first_block: float = 0.15,
                   max_attempts_per_level: int = 40) -> bool:
    path = try_grow_arrow_path(board, min_len, p_stop_arrow, p_turn)
    if path is None:
        return False
 
    result = place_blocks(board, path, min_blocks, p_stop_blocks, max_block_size,
                           max_attempts_per_level=max_attempts_per_level,
                           p_single_first_block=p_single_first_block)
    if result is None:
        return False
    blocks, region = result
 
    a_idx = len(board.arrows)
    arrow = Arrow(path=path)
    arrow.blocks = blocks
    arrow._anchors = [None] * len(blocks)  # not strictly needed downstream
    board.arrows.append(arrow)
 
    for i in path:
        if board.on_path[i] is None:
            board.on_path[i] = a_idx
    for k, blk in enumerate(blocks):
        for cell in blk:
            board.owner[cell] = ("block", a_idx, k)
    return True


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))
 
 
def generate_board(m: int, n: int, target_fill: float, rng: random.Random,
                    min_len: int = 3, min_blocks: int = 2, max_block_size: int = 5,
                    max_tries: int = 400, p_stop_arrow: float = 0.28,
                    p_turn: float = 0.25, p_stop_blocks: float = 0.45,
                    p_single_first_block: float = 0.15,
                    max_attempts_per_level: int = 40,
                    block_count_noise: bool = True, max_extra_blocks: int = 2,
                    param_noise: bool = True) -> Board:
    """
    block_count_noise: when True, each arrow independently requires somewhere
    between `min_blocks` and `min_blocks + max_extra_blocks` blocks (instead of
    every arrow settling for exactly `min_blocks`, which previously showed up
    as "always two polyominoes per arrow" -- that was min_blocks=2 combined
    with p_stop_blocks usually winning, or the translation/growth backtracking
    for a 3rd+ block failing and silently falling back to 2).

    param_noise: when True, each arrow also gets a small random jitter on
    p_stop_arrow / p_turn / p_stop_blocks so arrow shapes and chain lengths
    vary arrow-to-arrow instead of every arrow being drawn from identical
    probabilities.
    """
    board = Board(m, n, rng)
    target = int(m * n * target_fill)
    tries = 0
    filled = lambda: sum(1 for o in board.owner if o is not None) + sum(
        1 for op in board.on_path if op is not None
    )
    while filled() < target and tries < max_tries:
        arrow_min_blocks = min_blocks
        if block_count_noise and max_extra_blocks > 0:
            arrow_min_blocks = min_blocks + rng.randint(0, max_extra_blocks)

        arrow_p_stop_arrow = p_stop_arrow
        arrow_p_turn = p_turn
        arrow_p_stop_blocks = p_stop_blocks
        if param_noise:
            arrow_p_stop_arrow = _clamp(p_stop_arrow + rng.uniform(-0.08, 0.08), 0.05, 0.9)
            arrow_p_turn = _clamp(p_turn + rng.uniform(-0.1, 0.1), 0.05, 0.9)
            arrow_p_stop_blocks = _clamp(p_stop_blocks + rng.uniform(-0.2, 0.2), 0.05, 0.9)

        ok = try_add_arrow(board, min_len, arrow_min_blocks, max_block_size,
                            arrow_p_stop_arrow, arrow_p_turn, arrow_p_stop_blocks,
                            p_single_first_block=p_single_first_block,
                            max_attempts_per_level=max_attempts_per_level)
        tries += 1 if not ok else 0
        if ok:
            tries = 0  # reset stagnation counter on success
        if tries >= max_tries:
            break
    return board
 
 
def generate_board_with_retries(m: int, n: int, target_fill: float, seed: int | None,
                                 min_arrows: int = 1, max_retries: int = 30,
                                 **kwargs) -> tuple[Board, int]:
    """
    Repeatedly calls generate_board with incrementing seeds (starting from
    `seed`, or a random one if None) until it produces a board with at least
    `min_arrows` arrows. Raises RuntimeError if max_retries is exhausted --
    this should be rare (empirically <2% per attempt at boards >=6x6) but
    generation is randomized and CAN legitimately come back empty, especially
    on small/oddly-shaped boards or with an aggressive --fill target.
 
    Returns (board, seed_used) so the caller can log/reproduce the result.
    """
    base_seed = seed if seed is not None else random.SystemRandom().randrange(2**31)
    last_arrows = -1
    for attempt in range(max_retries):
        trial_seed = base_seed + attempt
        rng = random.Random(trial_seed)
        board = generate_board(m, n, target_fill=target_fill, rng=rng, **kwargs)
        last_arrows = len(board.arrows)
        if last_arrows >= min_arrows:
            return board, trial_seed
    raise RuntimeError(
        f"generate_board_with_retries: gave up after {max_retries} attempts "
        f"(seeds {base_seed}..{base_seed + max_retries - 1}) on a {m}x{n} board "
        f"at fill={target_fill}; last attempt produced {last_arrows} arrow(s), "
        f"needed >={min_arrows}. Try lowering --fill or --min-arrows."
    )
