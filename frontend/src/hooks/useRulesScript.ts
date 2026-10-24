import { useEffect, useState } from "react";
import type { RulesFrame, RulesScript } from "../lib/rulesScripts";

/** Loops through a script's frames, restarting from the first frame whenever the script changes. */
export function useRulesScript(script: RulesScript): RulesFrame {
  const [state, setState] = useState({ script, index: 0 });

  let { index } = state;
  if (state.script !== script) {
    index = 0;
    setState({ script, index });
  }

  const current = script[index];

  useEffect(() => {
    if (script.length < 2) {
      return;
    }
    const timer = window.setTimeout(() => {
      setState((prev) => (prev.script === script ? { script, index: (prev.index + 1) % script.length } : prev));
    }, current.holdMs);
    return () => window.clearTimeout(timer);
  }, [script, index, current.holdMs]);

  return current;
}
