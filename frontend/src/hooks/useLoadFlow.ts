import { useEffect, useRef, useState } from "react";
import type { NavigateFunction } from "react-router-dom";

import { fetchPuzzleByCode, fetchPuzzleSolution } from "../lib/api";
import { initialFilled, setsEqual, simplifyIssues } from "../lib/appUtils";
import { checkSubmission } from "../lib/boardValidation";
import type { PuzzlePayload, ValidationIssue } from "../lib/types";

type Params = {
  pathname: string;
  search: string;
  navigate: NavigateFunction;
  showError: (message: string) => void;
  showSuccess: (message: string) => void;
  pushErrorToast: (message: string) => void;
};

export function useLoadFlow(params: Params) {
  const { pathname, search, navigate, showError, showSuccess, pushErrorToast } = params;

  const [loadPuzzle, setLoadPuzzle] = useState<PuzzlePayload | null>(null);
  const [loadFilled, setLoadFilled] = useState<Set<number>>(new Set());
  const [loadResult, setLoadResult] = useState<string>("");
  const [loadIssues, setLoadIssues] = useState<ValidationIssue[]>([]);
  const [shareCode, setShareCode] = useState("");
  const [loadSolutionCells, setLoadSolutionCells] = useState<Set<number> | null>(null);
  const [loadSolutionReady, setLoadSolutionReady] = useState(false);
  const [loadBusy, setLoadBusy] = useState(false);
  // Mirrors loadBusy for the URL effect, whose closure can hold a stale value.
  const loadBusyRef = useRef(false);

  const lastLoadedCodeFromUrlRef = useRef<string | null>(null);
  const loadSolutionRequestTokenRef = useRef(0);

  function resetLoad(next: PuzzlePayload) {
    setLoadPuzzle(next);
    setLoadFilled(initialFilled(next));
    setLoadIssues([]);
    setLoadResult("");

    const requestToken = loadSolutionRequestTokenRef.current + 1;
    loadSolutionRequestTokenRef.current = requestToken;
    setLoadSolutionReady(false);
    setLoadSolutionCells(null);

    void (async () => {
      try {
        const response = await fetchPuzzleSolution(next.puzzleId);
        if (loadSolutionRequestTokenRef.current !== requestToken) {
          return;
        }
        setLoadSolutionCells(new Set(response.filledCells));
      } catch {
        if (loadSolutionRequestTokenRef.current !== requestToken) {
          return;
        }
        setLoadSolutionCells(null);
      } finally {
        if (loadSolutionRequestTokenRef.current !== requestToken) {
          return;
        }
        setLoadSolutionReady(true);
      }
    })();
  }

  function setLoadFilledWithFeedbackClear(next: Set<number>) {
    setLoadFilled((prev) => (setsEqual(prev, next) ? prev : next));
    setLoadIssues([]);
    setLoadResult("");
  }

  useEffect(() => {
    if (pathname !== "/load") {
      return;
    }
    const params = new URLSearchParams(search);
    const code = (params.get("code") || "").trim();
    if (!code) {
      return;
    }
    if (lastLoadedCodeFromUrlRef.current === code) {
      return;
    }
    lastLoadedCodeFromUrlRef.current = code;
    setShareCode(code);
    void loadByCodeValue(code, { skipUrlSync: true });
  }, [pathname, search]);

  useEffect(() => {
    if (!loadPuzzle || !loadSolutionReady) {
      return;
    }

    const timer = window.setTimeout(() => {
      const validation = checkSubmission({
        rows: loadPuzzle.rows,
        cols: loadPuzzle.cols,
        givenSquares: loadPuzzle.givenSquares,
        givenShaded: loadPuzzle.givenShaded,
        arrowPaths: loadPuzzle.arrowPaths,
      }, loadSolutionCells, Array.from(loadFilled));

      if (!validation.correct) {
        return;
      }

      setLoadIssues([]);
      setLoadResult("✅ Correct solution!");
    }, 100);

    return () => window.clearTimeout(timer);
  }, [loadPuzzle?.puzzleId, loadFilled, loadSolutionReady, loadSolutionCells]);

  async function ensureLoadSolutionCells(puzzle: PuzzlePayload): Promise<Set<number> | null> {
    if (loadSolutionReady) {
      return loadSolutionCells;
    }

    try {
      const response = await fetchPuzzleSolution(puzzle.puzzleId);
      const solved = new Set(response.filledCells);
      setLoadSolutionCells(solved);
      setLoadSolutionReady(true);
      return solved;
    } catch {
      setLoadSolutionCells(null);
      setLoadSolutionReady(true);
      return null;
    }
  }

  async function loadByCode() {
    const code = shareCode.trim();
    await loadByCodeValue(code);
  }

  async function loadByCodeValue(rawCode: string, options?: { skipUrlSync?: boolean }) {
    const code = rawCode.trim();
    if (!code || loadBusyRef.current) {
      return;
    }
    lastLoadedCodeFromUrlRef.current = code;
    loadBusyRef.current = true;
    setLoadBusy(true);
    try {
      const next = await fetchPuzzleByCode(code);
      setShareCode(code);
      resetLoad(next);
      if (pathname === "/load" && !options?.skipUrlSync) {
        navigate(`/load?code=${encodeURIComponent(code)}`, { replace: true });
      }
      showSuccess("Successfully loaded puzzle.");
    } catch (err) {
      pushErrorToast("Failed to load puzzle.");
      showError((err as Error).message);
    } finally {
      loadBusyRef.current = false;
      setLoadBusy(false);
    }
  }

  async function onCheckLoad() {
    if (!loadPuzzle) {
      return;
    }

    // Manual (create-screen) codes have no stored solution, so the server 404s.
    // With null, checkSubmission validates against the rules alone, the same
    // check the auto-solve effect above already runs for these puzzles.
    const solutionCells = await ensureLoadSolutionCells(loadPuzzle);

    const validation = checkSubmission({
      rows: loadPuzzle.rows,
      cols: loadPuzzle.cols,
      givenSquares: loadPuzzle.givenSquares,
      givenShaded: loadPuzzle.givenShaded,
      arrowPaths: loadPuzzle.arrowPaths,
    }, solutionCells, Array.from(loadFilled));

    if (validation.correct) {
      setLoadIssues([]);
      setLoadResult("✅ Correct solution!");
      return;
    }

    setLoadResult("❌ Not solved yet. Fix highlighted issue.");
    const simplified = simplifyIssues(
      validation.issues.length ? validation.issues : [{ code: "count_mismatch", message: "Incorrect square count.", cells: [] }]
    );
    setLoadIssues(simplified);
  }

  function onResetLoad() {
    if (!loadPuzzle) {
      return;
    }
    setLoadFilled(initialFilled(loadPuzzle));
    setLoadIssues([]);
    setLoadResult("");
  }

  return {
    loadBusy,
    shareCode,
    setShareCode,
    loadByCode,
    loadPuzzle,
    loadFilled,
    loadIssues,
    loadResult,
    setLoadFilledWithFeedbackClear,
    onCheckLoad,
    onResetLoad,
  };
}
