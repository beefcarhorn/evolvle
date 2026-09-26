"""
CP-SAT encoding of the Evolomino ILP model from Nikolaev & Myasnikov
(arXiv:2603.09483), constraints (1)-(21). Used both to solve a puzzle and,
via a no-good constraint on x, to check solution uniqueness during carving.
"""

from __future__ import annotations
import enum
import math
from ortools.sat.python import cp_model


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
    def build_model(self, given: dict[int, int] | None = None):
        """
        Build the CP-SAT model. `given` maps cell index -> 0/1 for clued cells
        (fixes x_i). Cells not in `given` are free variables.
        Returns (model, x_vars).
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
        t = {}
        for a, path in enumerate(self.arrow_paths):
            Ka = self.K[a]
            region = self.C[a]
            for k in range(2, Ka + 1):
                trans_here = self.admissible_translations_from  # helper alias
                # gather all admissible (p,q) usable from any cell in region for this arrow
                used_pq = set()
                pq_from_cell = {}
                for i in region:
                    tlist = self.admissible_translations_from(a, i)
                    pq_from_cell[i] = tlist
                    used_pq.update(tlist)
                for (p, q) in used_pq:
                    t[(a, k, p, q)] = model.NewBoolVar(f"t_{a}_{k}_{p}_{q}")
                
                # (19) exactly one translation per activated block
                model.Add(sum(t[(a, k, p, q)] for (p, q) in used_pq) == b[(a, k)])

                # (20)+(21)
                for i in region:
                    tlist = pq_from_cell[i]
                    if tlist:
                        model.Add(
                            sum(t[(a, k, p, q)] for (p, q) in tlist)
                            >= y[(a, k - 1, i)] + b[(a, k)] - 1
                        )
                    for (p, q) in tlist:
                        j = self._shift(i, p, q)
                        if j is None or j not in self.C[a]:
                            continue
                        model.Add(y[(a, k, j)] >= y[(a, k - 1, i)] - (1 - t[(a, k, p, q)]))

        return model, x

    # ------------------------------------------------------------------
    def solve(self, given: dict[int, int] | None = None, time_limit: float = 30.0):
        """Returns (SolveStatus, x_values_or_None)."""
        model, x = self.build_model(given)
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = time_limit
        solver.parameters.num_search_workers = 8
        status = solver.Solve(model)
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return SolveStatus.FEASIBLE, [solver.Value(xi) for xi in x]
        if status == cp_model.INFEASIBLE:
            return SolveStatus.INFEASIBLE, None
        return SolveStatus.UNKNOWN, None

    def has_alternate_solution(self, given: dict[int, int], reference: list[int],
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

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = time_limit
        solver.parameters.num_search_workers = 8
        status = solver.Solve(model)
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return SolveStatus.FEASIBLE
        if status == cp_model.INFEASIBLE:
            return SolveStatus.INFEASIBLE
        return SolveStatus.UNKNOWN