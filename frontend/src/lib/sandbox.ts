import type { SandboxSnapshot } from "./appTypes";

function remapIndexByCols(index: number, fromCols: number, toCols: number): number {
  const row = Math.floor(index / fromCols);
  const col = index % fromCols;
  return row * toCols + col;
}

function normalizeSnapshot(snapshot: SandboxSnapshot): SandboxSnapshot {
  return {
    blocks: [...snapshot.blocks].sort((a, b) => a - b),
    draftBlocks: [...snapshot.draftBlocks].sort((a, b) => a - b),
    shaded: [...snapshot.shaded].sort((a, b) => a - b),
    arrows: snapshot.arrows.map((path) => [...path]),
  };
}

export function snapshotsEqual(a: SandboxSnapshot, b: SandboxSnapshot): boolean {
  return JSON.stringify(normalizeSnapshot(a)) === JSON.stringify(normalizeSnapshot(b));
}

export function clampSnapshotToBoard(snapshot: SandboxSnapshot, maxIdx: number): SandboxSnapshot {
  return {
    blocks: snapshot.blocks.filter((index) => index >= 0 && index < maxIdx),
    draftBlocks: snapshot.draftBlocks.filter((index) => index >= 0 && index < maxIdx),
    shaded: snapshot.shaded.filter((index) => index >= 0 && index < maxIdx),
    arrows: snapshot.arrows
      .map((path) => path.filter((index) => index >= 0 && index < maxIdx))
      .filter((path) => path.length >= 2),
  };
}

export function remapSnapshotCols(snapshot: SandboxSnapshot, fromCols: number, toCols: number): SandboxSnapshot {
  if (fromCols === toCols) {
    return snapshot;
  }
  return {
    blocks: snapshot.blocks.map((index) => remapIndexByCols(index, fromCols, toCols)),
    draftBlocks: snapshot.draftBlocks.map((index) => remapIndexByCols(index, fromCols, toCols)),
    shaded: snapshot.shaded.map((index) => remapIndexByCols(index, fromCols, toCols)),
    arrows: snapshot.arrows.map((path) => path.map((index) => remapIndexByCols(index, fromCols, toCols))),
  };
}

export function snapshotExceedsRows(snapshot: SandboxSnapshot, cols: number, nextRows: number): boolean {
  const allCells = [...snapshot.blocks, ...snapshot.draftBlocks, ...snapshot.shaded, ...snapshot.arrows.flat()];
  return allCells.some((index) => Math.floor(index / cols) >= nextRows);
}

export function snapshotExceedsCols(snapshot: SandboxSnapshot, cols: number, nextCols: number): boolean {
  const allCells = [...snapshot.blocks, ...snapshot.draftBlocks, ...snapshot.shaded, ...snapshot.arrows.flat()];
  return allCells.some((index) => (index % cols) >= nextCols);
}
