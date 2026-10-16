"""
CP-SAT encoding of the Evolomino ILP model from Nikolaev & Myasnikov
(arXiv:2603.09483), constraints (1)-(21). Used both to solve a puzzle and,
via a no-good constraint on x, to check solution uniqueness during carving.
"""

from __future__ import annotations
import os
import enum
import math
from ortools.sat.python import cp_model

from memtrim import release_memory


# Time limits are applied as CP-SAT deterministic time (work units that don't
# depend on CPU speed or load), so whether a check finishes in budget is the
# same on every machine. The wall-clock limit is only a backstop against hangs.
WALL_CLOCK_BACKSTOP_FACTOR = 10.0

DEFAULT_WORKERS = int(os.environ.get("EVOLMINO_SOLVER_WORKERS", "2"))

def _new_solver(time_limit: float, num_workers: int | None = None) -> cp_model.CpSolver:
    solver = cp_model.CpSolver()
    solver.parameters.max_deterministic_time = time_limit
    solver.parameters.max_time_in_seconds = time_limit * WALL_CLOCK_BACKSTOP_FACTOR
    solver.parameters.num_workers = num_workers or DEFAULT_WORKERS
    return solver


class SolveStatus(enum.Enum):
    FEASIBLE = "feasible"       # a solution was found
    INFEASIBLE = "infeasible"   # proven no solution exists
    UNKNOWN = "unknown"         # solver hit the time limit without proving either way


class EvolominoCP:
    def __init__(self, m: int, n: int, arrow_paths: list[list[int]]):
        self.m = m
        self.n = n
        self.size = m * n
        self.arrow_paths = arrow_paths
        self.num_arrows = len(arrow_paths)
        self._build_static_structures()

    # ------------------------------------------------------------------
    def _neighbors(self, i):
        r, c = divmod(i, self.n)
        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            nr, nc = r + dr, c + dc
            if 0 <= nr < self.m and 0 <= nc < self.n:
                yield nr * self.n + nc

    def _build_static_structures(self):
        n = self.n
        m = self.m
        # K_a and per-arrow reachable region C_a.
        # Region: BFS from arrow cells, blocked by cells on OTHER arrows' paths.
        other_path_cells = [set() for _ in self.arrow_paths]
        all_path_cells = [set(p) for p in self.arrow_paths]
        for a in range(self.num_arrows):
            union_others = set()
            for b in range(self.num_arrows):
                if b != a:
                    union_others |= all_path_cells[b]
            other_path_cells[a] = union_others

        self.K = []
        self.C = []  # C[a] = set of cells reachable for arrow a
        self.next_cell = []  # next_cell[a][i] -> next cell after i on path a (or None)
        self.prev_cells = []  # prev_cells[a][i] -> set of cells preceding i on path a

        for a, path in enumerate(self.arrow_paths):
            self.K.append(math.ceil(len(path) / 2))
            seen = set(path)
            frontier = list(path)
            blocked = other_path_cells[a]
            while frontier:
                cur = frontier.pop()
                for nb in self._neighbors(cur):
                    if nb in seen or nb in blocked:
                        continue
                    seen.add(nb)
                    frontier.append(nb)
            self.C.append(seen)

            nxt = {}
            for idx in range(len(path) - 1):
                nxt[path[idx]] = path[idx + 1]
            self.next_cell.append(nxt)

            prevs = {}
            for idx, cell in enumerate(path):
                prevs[cell] = set(path[:idx])
            self.prev_cells.append(prevs)

        # translations set T (shared across arrows, bounded by board size)
        self.T = []
        for p in range(-(m - 1), m):
            for q in range(-(n - 1), n):
                if abs(p) + abs(q) > 1:
                    self.T.append((p, q))

    def _shift(self, i, p, q):
        r, c = divmod(i, self.n)
        nr, nc = r + p, c + q
        if 0 <= nr < self.m and 0 <= nc < self.n:
            return nr * self.n + nc
        return None

    def admissible_translations_from(self, a, i):
        """T_i^a: admissible (p,q) from cell i staying inside C_a."""
        out = []
        for (p, q) in self.T:
            j = self._shift(i, p, q)
            if j is not None and j in self.C[a]:
                out.append((p, q))
        return out

    # ------------------------------------------------------------------
    def build_model(self, given: dict[int, int] | None = None, compact: bool = False):
        """
        Build the CP-SAT model. `given` maps cell index -> 0/1 for clued cells
        (fixes x_i). Cells not in `given` are free variables.
        Returns (model, x_vars).

        compact=True swaps in smaller encodings of (7)-(8) and (19)-(21) with
        the same set of feasible x assignments (see the comments at each).
        compact=False is the paper's encoding verbatim.
        """
        model = cp_model.CpModel()
        M = self.size

        x = [model.NewBoolVar(f"x_{i}") for i in range(self.size)]
        if given:
            for i, v in given.items():
                model.Add(x[i] == v)

        y = {}   # y[(a,k,i)]
        b = {}   # b[(a,k)]
        N = {}   # N[(a,k)]
        for a, path in enumerate(self.arrow_paths):
            Ka = self.K[a]
            for k in range(1, Ka + 1):
                b[(a, k)] = model.NewBoolVar(f"b_{a}_{k}")
                N[(a, k)] = model.NewIntVar(0, M, f"N_{a}_{k}")
                for i in self.C[a]:
                    y[(a, k, i)] = model.NewBoolVar(f"y_{a}_{k}_{i}")

            # every arrow passes through >= 2 blocks
            model.Add(b[(a, 1)] == 1)
            if Ka >= 2:
                model.Add(b[(a, 2)] == 1)

        # (1) each square assigned to exactly one block (sum over arrows/blocks
        # whose region contains i)
        cell_terms = {i: [] for i in range(self.size)}
        for a, path in enumerate(self.arrow_paths):
            for k in range(1, self.K[a] + 1):
                for i in self.C[a]:
                    cell_terms[i].append(y[(a, k, i)])
        for i in range(self.size):
            if cell_terms[i]:
                model.Add(sum(cell_terms[i]) == x[i])
            else:
                model.Add(x[i] == 0)

        # (2) no two consecutive squares along an arrow
        for a, path in enumerate(self.arrow_paths):
            for idx in range(len(path) - 1):
                model.Add(x[path[idx]] + x[path[idx + 1]] <= 1)

        # (3)-(4) block activation <-> exactly one square on arrow path for block k
        for a, path in enumerate(self.arrow_paths):
            for k in range(1, self.K[a] + 1):
                total_cells = sum(y[(a, k, i)] for i in self.C[a])
                model.Add(total_cells <= M * b[(a, k)])
                total_on_path = sum(y[(a, k, i)] for i in path)
                model.Add(total_on_path == b[(a, k)])

        # (5) subsequent block cannot activate before previous
        for a in range(self.num_arrows):
            for k in range(2, self.K[a] + 1):
                model.Add(b[(a, k)] <= b[(a, k - 1)])

        # (6) block order follows arrow direction
        for a, path in enumerate(self.arrow_paths):
            prevs = self.prev_cells[a]
            for k in range(2, self.K[a] + 1):
                for i in path:
                    pre = prevs[i]
                    if not pre:
                        continue
                    model.Add(sum(y[(a, k, j)] for j in pre) <= 1 - y[(a, k - 1, i)])

        # (7)-(8) adjacent cells cannot belong to different blocks
        all_y_at = {i: [] for i in range(self.size)}
        for a, path in enumerate(self.arrow_paths):
            for k in range(1, self.K[a] + 1):
                for i in self.C[a]:
                    all_y_at[i].append((a, k, y[(a, k, i)]))

        for i in range(self.size):
            r, c = divmod(i, self.n)
            neighbor_ids = []
            if c < self.n - 1:
                neighbor_ids.append(i + 1)
            if r < self.m - 1:
                neighbor_ids.append(i + self.n)
            for j in neighbor_ids:
                if compact:
                    # By (1) a square is in exactly one block, so "i in block B
                    # and j a square => j in B" forbids the same pairs as the
                    # pairwise form, with one constraint per block instead of per pair.
                    for (a1, k1, yv1) in all_y_at[i]:
                        yj = y.get((a1, k1, j))
                        if yj is None:
                            model.Add(yv1 + x[j] <= 1)
                        else:
                            model.Add(yv1 + x[j] - yj <= 1)
                    continue
                for (a1, k1, yv1) in all_y_at[i]:
                    for (a2, k2, yv2) in all_y_at[j]:
                        if a1 == a2 and k1 == k2:
                            continue
                        model.Add(yv1 + yv2 <= 1)

        # (9) block size definition
        for a in range(self.num_arrows):
            for k in range(1, self.K[a] + 1):
                model.Add(N[(a, k)] == sum(y[(a, k, i)] for i in self.C[a]))

        # (10)-(11) block size grows by exactly 1
        for a in range(self.num_arrows):
            for k in range(2, self.K[a] + 1):
                model.Add(N[(a, k)] >= N[(a, k - 1)] + 1 - M * (1 - b[(a, k)]))
                model.Add(N[(a, k)] <= N[(a, k - 1)] + 1 + M * (1 - b[(a, k)]))

        # -- connectivity (flow-based, constraints 12-18) --
        f = {}
        F = {}
        for a, path in enumerate(self.arrow_paths):
            Ka = self.K[a]
            region = self.C[a]
            edges = set()
            for i in region:
                for j in self._neighbors(i):
                    if j in region:
                        edges.add((i, j))
            for k in range(1, Ka + 1):
                for i in path:
                    F[(a, k, i)] = model.NewIntVar(0, M, f"F_{a}_{k}_{i}")
                for (i, j) in edges:
                    f[(a, k, i, j)] = model.NewIntVar(0, M, f"f_{a}_{k}_{i}_{j}")

                # (12)
                model.Add(sum(F[(a, k, i)] for i in path) == N[(a, k)])
                # (13)
                for i in path:
                    model.Add(F[(a, k, i)] <= M * y[(a, k, i)])
                # (14)-(16)
                for (i, j) in edges:
                    model.Add(f[(a, k, i, j)] <= M * y[(a, k, i)])
                    model.Add(f[(a, k, i, j)] <= M * y[(a, k, j)])
                # (17) flow conservation for consumer cells (not on arrow path)
                path_set = set(path)
                for i in region:
                    if i in path_set:
                        continue
                    inflow = sum(f[(a, k, j, i)] for j in self._neighbors(i) if (j, i) in edges)
                    outflow = sum(f[(a, k, i, j)] for j in self._neighbors(i) if (i, j) in edges)
                    model.Add(inflow - outflow == y[(a, k, i)])
                # (18) flow conservation for arrow-path cells (possible sources)
                for i in path:
                    others = [j for j in self._neighbors(i) if j in region and j not in path_set]
                    inflow = sum(f[(a, k, j, i)] for j in others if (j, i) in edges)
                    outflow = sum(f[(a, k, i, j)] for j in others if (i, j) in edges)
                    model.Add(inflow - outflow == y[(a, k, i)] - F[(a, k, i)])

        # -- evolution (translation) constraints 19-21 --
        if compact:
            self._add_compact_translation_constraints(model, y, b)
            return model, x
        t = {}
        for a, path in enumerate(self.arrow_paths):
            Ka = self.K[a]
            region = self.C[a]
            # gather all admissible (p,q) usable from any cell in region for this arrow
            used_pq = set()
            pq_from_cell = {}
            for i in region:
                tlist = self.admissible_translations_from(a, i)
                pq_from_cell[i] = [(p, q, self._shift(i, p, q)) for (p, q) in tlist]
                used_pq.update(tlist)
            for k in range(2, Ka + 1):
                for (p, q) in used_pq:
                    t[(a, k, p, q)] = model.NewBoolVar(f"t_{a}_{k}_{p}_{q}")
                
                # (19) exactly one translation per activated block
                model.Add(sum(t[(a, k, p, q)] for (p, q) in used_pq) == b[(a, k)])

                # (20)+(21)
                for i in region:
                    tlist = pq_from_cell[i]
                    if tlist:
                        model.Add(
                            sum(t[(a, k, p, q)] for (p, q, _) in tlist)
                            >= y[(a, k - 1, i)] + b[(a, k)] - 1
                        )
                    for (p, q, j) in tlist:
                        model.Add(y[(a, k, j)] >= y[(a, k - 1, i)] - (1 - t[(a, k, p, q)]))

        return model, x

    def _add_compact_translation_constraints(self, model, y, b):
        """
        Same meaning as (19)-(21): when block k is active, there is one
        translation (p,q) with |p|+|q| > 1 that moves every cell of block k-1
        to a cell of C_a that is in block k. Instead of a variable per (p,q),
        pick a row shift tr[p] and column shift tc[q] (one each), and route the
        shift through an intermediate grid z (block k-1 moved by rows only):
            y[k-1,(r,c)] & tr[p]  =>  z[(r+p,c)]           (r+p must be on board)
            z[(r,c)]     & tc[q]  =>  y[k,(r,c+q)]         ((r,c+q) must be in C_a)
        Any solution of (19)-(21) extends to this by setting z to exactly the
        row-shifted block; conversely any solution here has z covering that
        row-shifted block, so the combined shift satisfies (19)-(21).
        Translation only -- no rotation or reflection is representable.
        """
        m, n = self.m, self.n
        for a in range(self.num_arrows):
            region = self.C[a]
            for k in range(2, self.K[a] + 1):
                tr = {p: model.NewBoolVar(f"tr_{a}_{k}_{p}") for p in range(-(m - 1), m)}
                tc = {q: model.NewBoolVar(f"tc_{a}_{k}_{q}") for q in range(-(n - 1), n)}
                model.Add(sum(tr.values()) == b[(a, k)])
                model.Add(sum(tc.values()) == b[(a, k)])
                for p, q in ((0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)):
                    if p in tr and q in tc:
                        model.AddBoolOr([tr[p].Not(), tc[q].Not()])
                z = [model.NewBoolVar(f"z_{a}_{k}_{g}") for g in range(self.size)]
                for i in region:
                    r, c = divmod(i, n)
                    prev = y[(a, k - 1, i)]
                    for p, trp in tr.items():
                        if 0 <= r + p < m:
                            model.AddBoolOr([prev.Not(), trp.Not(), z[(r + p) * n + c]])
                        else:
                            model.AddBoolOr([prev.Not(), trp.Not()])
                for g in range(self.size):
                    r, c = divmod(g, n)
                    for q, tcq in tc.items():
                        target = r * n + c + q if 0 <= c + q < n else None
                        if target is not None and target in region:
                            model.AddBoolOr([z[g].Not(), tcq.Not(), y[(a, k, target)]])
                        else:
                            model.AddBoolOr([z[g].Not(), tcq.Not()])

    # ------------------------------------------------------------------
    def solve(self, given: dict[int, int] | None = None, time_limit: float = 30.0):
        try:
            return self._solve_impl(given, time_limit)
        finally:
            release_memory()

    def _solve_impl(self, given: dict[int, int] | None = None, time_limit: float = 30.0):
        """Returns (SolveStatus, x_values_or_None)."""
        model, x = self.build_model(given)
        solver = _new_solver(time_limit)
        status = solver.Solve(model)
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return SolveStatus.FEASIBLE, [solver.Value(xi) for xi in x]
        if status == cp_model.INFEASIBLE:
            return SolveStatus.INFEASIBLE, None
        return SolveStatus.UNKNOWN, None

    def has_alternate_solution(self, given: dict[int, int], reference: list[int],
                                time_limit: float = 15.0) -> SolveStatus:
        try:
            return self._has_alternate_solution_impl(given, reference, time_limit)
        finally:
            release_memory()

    def _has_alternate_solution_impl(self, given: dict[int, int], reference: list[int],
                                time_limit: float = 15.0) -> SolveStatus:
        """
        Checks for a feasible x != reference consistent with `given`.
        Returns SolveStatus.FEASIBLE if an alternate exists (puzzle is NOT
        unique), SolveStatus.INFEASIBLE if proven no alternate exists (puzzle
        IS unique), or SolveStatus.UNKNOWN if the solver hit its time limit
        without proving either way -- callers must NOT treat UNKNOWN as a
        proof of uniqueness.
        """
        model, x = self.build_model(given)
        diff_terms = []
        for i in range(self.size):
            d = model.NewBoolVar(f"diff_{i}")
            # d == 1 iff x[i] != reference[i]
            if reference[i] == 1:
                model.Add(x[i] == 0).OnlyEnforceIf(d)
            else:
                model.Add(x[i] == 1).OnlyEnforceIf(d)
            diff_terms.append(d)
        model.Add(sum(diff_terms) >= 1)

        solver = _new_solver(time_limit)
        status = solver.Solve(model)
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return SolveStatus.FEASIBLE
        if status == cp_model.INFEASIBLE:
            return SolveStatus.INFEASIBLE
        return SolveStatus.UNKNOWN


class UniquenessChecker:
    """
    Repeated "is there a solution other than `reference` under these clues?"
    queries against one board. The rules model is built once; each query
    clones it and pins the clued x variables, so the solved model is the
    same as building from scratch with those clues.

    Two exact shortcuts skip the solver entirely:
      - A previously found alternate solution that agrees with every clue in
        the query is itself a second solution -> FEASIBLE.
      - If a clue set U was proven unique and the query's clues contain U
        (all with reference values), adding clues can't add solutions
        -> INFEASIBLE.
    """

    def __init__(self, cp: EvolominoCP, reference: list[int], num_workers: int | None = None):
        self.reference = list(reference)
        self.num_workers = num_workers
        model, x = cp.build_model(None, compact=True)
        diff_terms = []
        for i in range(cp.size):
            d = model.NewBoolVar(f"diff_{i}")
            # d == 1 implies x[i] != reference[i]
            model.Add(x[i] == 1 - self.reference[i]).OnlyEnforceIf(d)
            diff_terms.append(d)
        model.Add(sum(diff_terms) >= 1)
        self._model = model
        self._x = x
        self._witnesses: list[list[int]] = []
        self._unique_clue_sets: list[frozenset[int]] = []
        self.solver_calls = 0
        self.cache_hits = 0

    def check(self, given: dict[int, int], time_limit: float = 15.0) -> SolveStatus:
        calls_before = self.solver_calls
        try:
            return self._check_impl(given, time_limit)
        finally:
            if self.solver_calls != calls_before:
                release_memory()

    def _check_impl(self, given: dict[int, int], time_limit: float = 15.0) -> SolveStatus:
        matches_reference = all(self.reference[i] == v for i, v in given.items())
        if matches_reference:
            for clues in self._unique_clue_sets:
                if clues.issubset(given):
                    self.cache_hits += 1
                    return SolveStatus.INFEASIBLE
        for w in self._witnesses:
            if all(w[i] == v for i, v in given.items()):
                self.cache_hits += 1
                return SolveStatus.FEASIBLE

        model = self._model.clone()
        variables = model.proto.variables
        for i, v in given.items():
            domain = variables[self._x[i].index].domain
            domain[0] = v
            domain[1] = v

        solver = _new_solver(time_limit, self.num_workers)
        self.solver_calls += 1
        status = solver.Solve(model)
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            self._witnesses.append([solver.Value(xi) for xi in self._x])
            return SolveStatus.FEASIBLE
        if status == cp_model.INFEASIBLE:
            if matches_reference:
                self._unique_clue_sets.append(frozenset(given))
            return SolveStatus.INFEASIBLE
        return SolveStatus.UNKNOWN