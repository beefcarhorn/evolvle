import { useEffect, useRef, useState } from "react";

import { createManualPuzzle } from "../lib/api";
import type { SandboxSnapshot, SandboxTool } from "../lib/appTypes";
import { arrowPathsEqual, parseGridDimensionStrict, setsEqual } from "../lib/appUtils";
import { copyTextToClipboard } from "../lib/clipboard";
import {
  clampSnapshotToBoard,
  remapSnapshotCols,
  snapshotExceedsCols,
  snapshotExceedsRows,
  snapshotsEqual,
} from "../lib/sandbox";

type Params = {
  pathname: string;
  setLoading: (next: boolean) => void;
  setBusyMessage: (message: string) => void;
  showError: (message: string) => void;
  showSuccess: (message: string) => void;
};

export function useCreateFlow(params: Params) {
  const { pathname, setLoading, setBusyMessage, showError, showSuccess } = params;

  const [sandboxRows, setSandboxRows] = useState("8");
  const [sandboxCols, setSandboxCols] = useState("8");
  const [sandboxRowsError, setSandboxRowsError] = useState<string | null>(null);
  const [sandboxColsError, setSandboxColsError] = useState<string | null>(null);
  const [sandboxTool, setSandboxTool] = useState<SandboxTool>("block");
  const [sandboxBlocks, setSandboxBlocks] = useState<Set<number>>(new Set());
  const [sandboxShaded, setSandboxShaded] = useState<Set<number>>(new Set());
  const [sandboxArrows, setSandboxArrows] = useState<number[][]>([]);
  const [latestCreateCode, setLatestCreateCode] = useState("");

  const [sandboxHistory, setSandboxHistory] = useState<SandboxSnapshot[]>([{ blocks: [], shaded: [], arrows: [] }]);
  const [sandboxHistoryIndex, setSandboxHistoryIndex] = useState(0);
  const sandboxHistoryIndexRef = useRef(0);
  const sandboxRowsRef = useRef(8);
  const sandboxColsRef = useRef(8);

  const sandboxRef = useRef<{ blocks: Set<number>; shaded: Set<number>; arrows: number[][] }>({
    blocks: new Set(),
    shaded: new Set(),
    arrows: [],
  });

  const sandboxRowsValue = sandboxRowsRef.current;
  const sandboxColsValue = sandboxColsRef.current;
  const canSandboxUndo = sandboxHistoryIndex > 0;
  const canSandboxRedo = sandboxHistoryIndex < sandboxHistory.length - 1;

  useEffect(() => {
    sandboxRef.current = {
      blocks: sandboxBlocks,
      shaded: sandboxShaded,
      arrows: sandboxArrows,
    };
  }, [sandboxBlocks, sandboxShaded, sandboxArrows]);

  useEffect(() => {
    sandboxHistoryIndexRef.current = sandboxHistoryIndex;
  }, [sandboxHistoryIndex]);

  function snapshotFromCurrent(): SandboxSnapshot {
    return {
      blocks: Array.from(sandboxRef.current.blocks),
      shaded: Array.from(sandboxRef.current.shaded),
      arrows: sandboxRef.current.arrows.map((path) => [...path]),
    };
  }

  function commitSandboxSnapshot() {
    requestAnimationFrame(() => {
      const rows = sandboxRowsRef.current;
      const cols = sandboxColsRef.current;
      const nextSnapshot = clampSnapshotToBoard(snapshotFromCurrent(), rows * cols);
      setSandboxHistory((prev) => {
        const trimmed = prev.slice(0, sandboxHistoryIndexRef.current + 1);
        const last = trimmed[trimmed.length - 1];
        if (last && snapshotsEqual(last, nextSnapshot)) {
          return prev;
        }
        const appended = [...trimmed, nextSnapshot];
        sandboxHistoryIndexRef.current = appended.length - 1;
        setSandboxHistoryIndex(appended.length - 1);
        return appended;
      });
    });
  }

  function updateSandboxRows(nextValue: string) {
    if (nextValue !== "" && !/^\d+$/.test(nextValue)) {
      return;
    }
    setSandboxRows(nextValue);
    if (sandboxRowsError !== null) {
      setSandboxRowsError(null);
    }
  }

  function applySandboxRowsResize(nextRows: number) {
    const currentRows = sandboxRowsRef.current;
    const currentCols = sandboxColsRef.current;
    if (nextRows === currentRows) {
      setSandboxRows(String(nextRows));
      return;
    }

    const currentSnapshot = snapshotFromCurrent();
    if (nextRows < currentRows && snapshotExceedsRows(currentSnapshot, currentCols, nextRows)) {
      setSandboxRowsError("Rows must be 4-2048, and cannot cut off existing content.");
      setSandboxRows(String(currentRows));
      return;
    }

    const nextSnapshot = clampSnapshotToBoard(currentSnapshot, nextRows * currentCols);
    setSandboxBlocks(new Set(nextSnapshot.blocks));
    setSandboxShaded(new Set(nextSnapshot.shaded));
    setSandboxArrows(nextSnapshot.arrows.map((path) => [...path]));
    setSandboxHistory((prev) => prev.map((snapshot) => clampSnapshotToBoard(snapshot, nextRows * currentCols)));

    sandboxRowsRef.current = nextRows;
    setSandboxRowsError(null);
    setSandboxRows(String(nextRows));
  }

  function updateSandboxCols(nextValue: string) {
    if (nextValue !== "" && !/^\d+$/.test(nextValue)) {
      return;
    }
    setSandboxCols(nextValue);
    if (sandboxColsError !== null) {
      setSandboxColsError(null);
    }
  }

  function applySandboxColsResize(nextCols: number) {
    const currentRows = sandboxRowsRef.current;
    const currentCols = sandboxColsRef.current;
    if (nextCols === currentCols) {
      setSandboxCols(String(nextCols));
      return;
    }

    const currentSnapshot = snapshotFromCurrent();
    if (nextCols < currentCols && snapshotExceedsCols(currentSnapshot, currentCols, nextCols)) {
      setSandboxColsError("Cols must be 4-2048, and cannot cut off existing content.");
      setSandboxCols(String(currentCols));
      return;
    }

    const remappedCurrent = clampSnapshotToBoard(remapSnapshotCols(currentSnapshot, currentCols, nextCols), currentRows * nextCols);
    setSandboxBlocks(new Set(remappedCurrent.blocks));
    setSandboxShaded(new Set(remappedCurrent.shaded));
    setSandboxArrows(remappedCurrent.arrows.map((path) => [...path]));
    setSandboxHistory((prev) => prev.map((snapshot) => (
      clampSnapshotToBoard(remapSnapshotCols(snapshot, currentCols, nextCols), currentRows * nextCols)
    )));

    sandboxColsRef.current = nextCols;
    setSandboxColsError(null);
    setSandboxCols(String(nextCols));
  }

  function normalizeSandboxRowsInput() {
    const parsed = parseGridDimensionStrict(sandboxRows.trim());
    if (parsed === null) {
      setSandboxRowsError("Rows must be 4-2048.");
      return;
    }
    applySandboxRowsResize(parsed);
  }

  function normalizeSandboxColsInput() {
    const parsed = parseGridDimensionStrict(sandboxCols.trim());
    if (parsed === null) {
      setSandboxColsError("Cols must be 4-2048.");
      return;
    }
    applySandboxColsResize(parsed);
  }

  function applySandboxSnapshot(snapshot: SandboxSnapshot, index: number) {
    const rows = sandboxRowsRef.current;
    const cols = sandboxColsRef.current;
    const clamped = clampSnapshotToBoard(snapshot, rows * cols);
    setSandboxBlocks(new Set(clamped.blocks));
    setSandboxShaded(new Set(clamped.shaded));
    setSandboxArrows(clamped.arrows.map((path) => [...path]));
    sandboxHistoryIndexRef.current = index;
    setSandboxHistoryIndex(index);
  }

  function applySandboxUndo() {
    if (!canSandboxUndo) {
      return;
    }
    const nextIndex = sandboxHistoryIndex - 1;
    applySandboxSnapshot(sandboxHistory[nextIndex], nextIndex);
  }

  function applySandboxRedo() {
    if (!canSandboxRedo) {
      return;
    }
    const nextIndex = sandboxHistoryIndex + 1;
    applySandboxSnapshot(sandboxHistory[nextIndex], nextIndex);
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (pathname !== "/create") {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      const key = event.key.toLowerCase();
      const ctrlOrMeta = event.ctrlKey || event.metaKey;

      if (!ctrlOrMeta) {
        if (key === "b") {
          event.preventDefault();
          setSandboxTool("block");
          return;
        }
        if (key === "s") {
          event.preventDefault();
          setSandboxTool("shaded");
          return;
        }
        if (key === "a") {
          event.preventDefault();
          setSandboxTool("arrow");
          return;
        }
        if (key === "e") {
          event.preventDefault();
          setSandboxTool("erase");
          return;
        }
      }

      if (!ctrlOrMeta) {
        return;
      }

      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        applySandboxUndo();
        return;
      }
      if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        applySandboxRedo();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pathname, sandboxHistoryIndex, sandboxHistory]);

  useEffect(() => {
    const rows = sandboxRowsValue;
    const cols = sandboxColsValue;
    const maxIdx = rows * cols;

    const currentBlocks = sandboxRef.current.blocks;
    const currentShaded = sandboxRef.current.shaded;
    const currentArrows = sandboxRef.current.arrows;

    const nextBlocks = new Set([...currentBlocks].filter((index) => index < maxIdx));
    const nextShaded = new Set([...currentShaded].filter((index) => index < maxIdx));
    const nextArrows = currentArrows.map((path) => path.filter((index) => index < maxIdx)).filter((path) => path.length >= 2);

    const blocksChanged = !setsEqual(currentBlocks, nextBlocks);
    const shadedChanged = !setsEqual(currentShaded, nextShaded);
    const arrowsChanged = !arrowPathsEqual(currentArrows, nextArrows);

    setSandboxHistory((prev) => {
      let changed = false;
      const next = prev.map((snapshot) => {
        const clamped = clampSnapshotToBoard(snapshot, maxIdx);
        if (!snapshotsEqual(snapshot, clamped)) {
          changed = true;
        }
        return clamped;
      });
      return changed ? next : prev;
    });

    if (!blocksChanged && !shadedChanged && !arrowsChanged) {
      return;
    }

    if (blocksChanged) {
      setSandboxBlocks(nextBlocks);
    }
    if (shadedChanged) {
      setSandboxShaded(nextShaded);
    }
    if (arrowsChanged) {
      setSandboxArrows(nextArrows);
    }

    commitSandboxSnapshot();
  }, [sandboxRows, sandboxCols, sandboxRowsValue, sandboxColsValue]);

  async function createSandboxPuzzle() {
    const rows = sandboxRowsValue;
    const cols = sandboxColsValue;

    setLoading(true);
    setBusyMessage("Saving sandbox puzzle...");
    try {
      const next = await createManualPuzzle({
        rows,
        cols,
        givenSquares: Array.from(sandboxBlocks),
        givenShaded: Array.from(sandboxShaded),
        arrowPaths: sandboxArrows,
      });
      setLatestCreateCode(next.puzzleId);
      await copyTextToClipboard(next.puzzleId);
      showSuccess("Puzzle code copied to clipboard.");
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function copyCreateCodeToClipboard() {
    if (!latestCreateCode) {
      return;
    }
    try {
      await copyTextToClipboard(latestCreateCode);
      showSuccess("Puzzle code copied to clipboard.");
    } catch {
      showError("Could not copy code to clipboard.");
    }
  }

  async function copyCreateLinkToClipboard() {
    if (!latestCreateCode) {
      return;
    }
    try {
      const origin = window.location.origin;
      const url = `${origin}/load?code=${encodeURIComponent(latestCreateCode)}`;
      await copyTextToClipboard(url);
      showSuccess("Puzzle link copied to clipboard.");
    } catch {
      showError("Could not copy puzzle link.");
    }
  }

  return {
    sandboxRows,
    sandboxRowsValue,
    updateSandboxRows,
    normalizeSandboxRowsInput,
    sandboxRowsError,
    sandboxCols,
    sandboxColsValue,
    updateSandboxCols,
    normalizeSandboxColsInput,
    sandboxColsError,
    sandboxTool,
    setSandboxTool,
    sandboxBlocks,
    setSandboxBlocks,
    sandboxShaded,
    setSandboxShaded,
    sandboxArrows,
    setSandboxArrows,
    createSandboxPuzzle,
    latestCreateCode,
    copyCreateCodeToClipboard,
    copyCreateLinkToClipboard,
    commitSandboxSnapshot,
  };
}
