import { useEffect, useRef, useState } from "react";
import type { NavigateFunction } from "react-router-dom";

import { checkPuzzle, fetchPuzzleByCode } from "../lib/api";
import { initialFilled, setsEqual, simplifyIssues } from "../lib/appUtils";
import type { PuzzlePayload, ValidationIssue } from "../lib/types";

type Params = {
  pathname: string;
  search: string;
  navigate: NavigateFunction;
  setLoading: (next: boolean) => void;
  setBusyMessage: (message: string) => void;
  showError: (message: string) => void;
  showSuccess: (message: string) => void;
  pushErrorToast: (message: string) => void;
};

export function useLoadFlow(params: Params) {
  const { pathname, search, navigate, setLoading, setBusyMessage, showError, showSuccess, pushErrorToast } = params;

  const [loadPuzzle, setLoadPuzzle] = useState<PuzzlePayload | null>(null);
  const [loadFilled, setLoadFilled] = useState<Set<number>>(new Set());
  const [loadResult, setLoadResult] = useState<string>("");
  const [loadIssues, setLoadIssues] = useState<ValidationIssue[]>([]);
  const [shareCode, setShareCode] = useState("");

  const lastLoadedCodeFromUrlRef = useRef<string | null>(null);

  function resetLoad(next: PuzzlePayload) {
    setLoadPuzzle(next);
    setLoadFilled(initialFilled(next));
    setLoadIssues([]);
    setLoadResult("");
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

  async function loadByCode() {
    const code = shareCode.trim();
    await loadByCodeValue(code);
  }

  async function loadByCodeValue(rawCode: string, options?: { skipUrlSync?: boolean }) {
    const code = rawCode.trim();
    if (!code) {
      return;
    }
    lastLoadedCodeFromUrlRef.current = code;
    setLoading(true);
    setBusyMessage("Loading puzzle by code...");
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
      setLoading(false);
    }
  }

  async function onCheckLoad() {
    if (!loadPuzzle) {
      return;
    }
    try {
      const res = await checkPuzzle(loadPuzzle.puzzleId, Array.from(loadFilled));
      if (res.correct) {
        setLoadIssues([]);
        setLoadResult("✅ Correct solution!");
      } else {
        setLoadResult("❌ Not solved yet. Fix highlighted issue.");
        const simplified = simplifyIssues(
          res.issues.length ? res.issues : [{ code: "count_mismatch", message: "Incorrect square count.", cells: [] }]
        );
        setLoadIssues(simplified);
      }
    } catch (err) {
      showError((err as Error).message);
    }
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
