import type { CheckResponse, ValidationIssue } from "./types";

type ValidationPayload = {
  rows: number;
  cols: number;
  givenSquares: number[];
  givenShaded: number[];
  arrowPaths: number[][];
};

function neighbors(idx: number, rows: number, cols: number): number[] {
  const row = Math.floor(idx / cols);
  const col = idx % cols;
  const out: number[] = [];
  if (row > 0) {
    out.push(idx - cols);
  }
  if (row + 1 < rows) {
    out.push(idx + cols);
  }
  if (col > 0) {
    out.push(idx - 1);
  }
  if (col + 1 < cols) {
    out.push(idx + 1);
  }
  return out;
}

function components(cells: Set<number>, rows: number, cols: number): Array<Set<number>> {
  const remaining = new Set(cells);
  const parts: Array<Set<number>> = [];
  while (remaining.size > 0) {
    const start = remaining.values().next().value as number;
    remaining.delete(start);
    const stack = [start];
    const component = new Set<number>([start]);

    while (stack.length > 0) {
      const current = stack.pop() as number;
      for (const neighbor of neighbors(current, rows, cols)) {
        if (remaining.has(neighbor)) {
          remaining.delete(neighbor);
          component.add(neighbor);
          stack.push(neighbor);
        }
      }
    }

    parts.push(component);
  }
  return parts;
}

function toCoords(cells: Set<number>, cols: number): Set<string> {
  return new Set(Array.from(cells, (idx) => `${Math.floor(idx / cols)},${idx % cols}`));
}

function isPrevPlusOneByTranslation(prevCells: Set<number>, currCells: Set<number>, cols: number): boolean {
  if (currCells.size !== prevCells.size + 1) {
    return false;
  }

  const prevCoords = toCoords(prevCells, cols);
  const currCoords = toCoords(currCells, cols);
  const prevList = Array.from(prevCoords, (token) => token.split(",").map((n) => Number.parseInt(n, 10)) as [number, number]);
  const currList = Array.from(currCoords, (token) => token.split(",").map((n) => Number.parseInt(n, 10)) as [number, number]);

  for (const [prevRow, prevCol] of prevList) {
    for (const [currRow, currCol] of currList) {
      const deltaRow = currRow - prevRow;
      const deltaCol = currCol - prevCol;
      let isSubset = true;
      for (const [row, col] of prevList) {
        const translated = `${row + deltaRow},${col + deltaCol}`;
        if (!currCoords.has(translated)) {
          isSubset = false;
          break;
        }
      }
      if (isSubset) {
        return true;
      }
    }
  }

  return false;
}

function dedupeIssues(issues: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  const out: ValidationIssue[] = [];

  for (const issue of issues) {
    const uniqueCells = Array.from(new Set((issue.cells ?? []).map((cell) => Number.parseInt(String(cell), 10)))).sort((a, b) => a - b);
    const uniqueArrows = Array.from(new Set(issue.arrows ?? [])).sort((a, b) => a - b);
    const key = `${issue.code}::${issue.message}::${uniqueCells.join(",")}::${uniqueArrows.join(",")}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push({
      code: issue.code,
      message: issue.message,
      cells: uniqueCells,
      ...(uniqueArrows.length > 0 ? { arrows: uniqueArrows } : {}),
    });
  }

  return out;
}

/** Issue groups, in the order validateSubmission reports them. */
export type RuleGroup = "clue" | "anchor" | "block_count" | "shape";

const RULE_GROUPS: RuleGroup[] = ["clue", "anchor", "block_count", "shape"];

function collectIssueGroups(payload: ValidationPayload, submitted: Set<number>): Record<RuleGroup, ValidationIssue[]> {
  const grouped: Record<RuleGroup, ValidationIssue[]> = {
    clue: [],
    anchor: [],
    block_count: [],
    shape: [],
  };

  const rows = Number.parseInt(String(payload.rows), 10);
  const cols = Number.parseInt(String(payload.cols), 10);
  const givenSquares = new Set((payload.givenSquares ?? []).map((x) => Number.parseInt(String(x), 10)));
  const givenShaded = new Set((payload.givenShaded ?? []).map((x) => Number.parseInt(String(x), 10)));
  const arrowPaths = (payload.arrowPaths ?? []).map((path) => path.map((x) => Number.parseInt(String(x), 10)));

  const missingForced = Array.from(givenSquares).filter((cell) => !submitted.has(cell)).sort((a, b) => a - b);
  if (missingForced.length > 0) {
    grouped.clue.push({
      code: "missing_given_square",
      message: `You removed ${missingForced.length} given square clue cell(s), which must stay filled.`,
      cells: missingForced,
    });
  }

  const forbiddenFilled = Array.from(givenShaded).filter((cell) => submitted.has(cell)).sort((a, b) => a - b);
  if (forbiddenFilled.length > 0) {
    grouped.clue.push({
      code: "filled_given_shaded",
      message: `You filled ${forbiddenFilled.length} shaded clue cell(s), which must stay empty.`,
      cells: forbiddenFilled,
    });
  }

  const pathOwner = new Map<number, number>();
  const pathPos: Array<Map<number, number>> = [];
  arrowPaths.forEach((path, arrowIndex) => {
    const pos = new Map<number, number>();
    path.forEach((cell, i) => {
      pos.set(cell, i);
      pathOwner.set(cell, arrowIndex);
    });
    pathPos.push(pos);
  });

  const connected = components(submitted, rows, cols);
  const arrowBlocks: Array<Array<[number, Set<number>]>> = arrowPaths.map(() => []);

  for (const component of connected) {
    const pathCells = Array.from(component).filter((cell) => pathOwner.has(cell));
    if (pathCells.length === 0) {
      grouped.anchor.push({
        code: "block_without_arrow",
        message: "A block is not on an arrow. Every block must include one arrow-path anchor cell.",
        cells: Array.from(component).sort((a, b) => a - b),
      });
      continue;
    }

    if (pathCells.length > 1) {
      grouped.anchor.push({
        code: "block_multiple_anchors",
        message: "A block touches multiple arrow cells. Each block must include exactly one arrow anchor.",
        cells: Array.from(component).sort((a, b) => a - b),
      });
      continue;
    }

    const anchor = pathCells[0];
    const arrowIndex = pathOwner.get(anchor) as number;
    const anchorOrder = pathPos[arrowIndex].get(anchor) as number;
    arrowBlocks[arrowIndex].push([anchorOrder, component]);
  }

  arrowBlocks.forEach((blocks, arrowIndex) => {
    if (blocks.length < 2) {
      grouped.block_count.push({
        code: "arrow_too_few_blocks",
        message: `Arrow ${arrowIndex + 1} has fewer than two blocks touching it.`,
        cells: [],
        arrows: [arrowIndex],
      });
      return;
    }

    blocks.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < blocks.length; i += 1) {
      const previous = blocks[i - 1][1];
      const current = blocks[i][1];
      if (!isPrevPlusOneByTranslation(previous, current, cols)) {
        grouped.shape.push({
          code: "shape_not_plus_one",
          message: `Arrow ${arrowIndex + 1}: block ${i + 1} is not the previous block shifted and grown by 1 cell.`,
          cells: Array.from(new Set([...previous, ...current])).sort((a, b) => a - b),
        });
        break;
      }
    }
  });

  return grouped;
}

/** Issues from the first group that has any; [] means the board follows every rule. */
export function validateSubmission(payload: ValidationPayload, submitted: Set<number>): ValidationIssue[] {
  const grouped = collectIssueGroups(payload, submitted);
  for (const key of RULE_GROUPS) {
    if (grouped[key].length > 0) {
      return dedupeIssues(grouped[key]);
    }
  }

  return [];
}

/**
 * Every issue from the given groups at once, ignoring the rest. The rules
 * walkthrough uses this to check only the rules taught so far.
 */
export function validateRuleGroups(payload: ValidationPayload, submitted: Set<number>, groups: RuleGroup[]): ValidationIssue[] {
  const grouped = collectIssueGroups(payload, submitted);
  return dedupeIssues(groups.flatMap((key) => grouped[key]));
}

export function validateCreateBoardContents(payload: ValidationPayload): ValidationIssue[] {
  const rows = Number.parseInt(String(payload.rows), 10);
  const cols = Number.parseInt(String(payload.cols), 10);
  const givenSquares = new Set((payload.givenSquares ?? []).map((x) => Number.parseInt(String(x), 10)));
  const arrowPaths = (payload.arrowPaths ?? []).map((path) => path.map((x) => Number.parseInt(String(x), 10)));

  const pathOwner = new Map<number, number>();
  arrowPaths.forEach((path, arrowIndex) => {
    path.forEach((cell) => {
      pathOwner.set(cell, arrowIndex);
    });
  });

  const issues: ValidationIssue[] = [];
  const connected = components(givenSquares, rows, cols);
  for (const component of connected) {
    const pathCells = Array.from(component).filter((cell) => pathOwner.has(cell));
    if (pathCells.length > 1) {
      issues.push({
        code: "block_multiple_anchors",
        message: "A block touches multiple arrow cells. Each block must include exactly one arrow anchor.",
        cells: Array.from(component).sort((a, b) => a - b),
      });
    }
  }

  return dedupeIssues(issues);
}

export function checkSubmission(payload: ValidationPayload, solutionCells: Set<number> | null, filledCells: number[]): CheckResponse {
  const submitted = new Set((filledCells ?? []).map((x) => Number.parseInt(String(x), 10)));
  const issues = validateSubmission(payload, submitted);
  const exactMatch = solutionCells === null ? true : setsEqual(submitted, solutionCells);
  return {
    correct: exactMatch && issues.length === 0,
    expectedCount: solutionCells === null ? submitted.size : solutionCells.size,
    submittedCount: submitted.size,
    issues,
  };
}

function setsEqual(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false;
    }
  }
  return true;
}
