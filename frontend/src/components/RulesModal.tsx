import { useRef, useState } from "react";
import RulesBoard from "./RulesBoard";
import RulesPuzzle, { isRulesPuzzleSolved } from "./RulesPuzzle";
import { useRulesScript } from "../hooks/useRulesScript";
import type { RuleGroup } from "../lib/boardValidation";
import {
  CONFUSED_BOARD,
  FINAL_PRACTICE_BOARD,
  RULE_1_PRACTICE_BOARD,
  RULE_2_PRACTICE_BOARD,
  type RulesBoardSpec,
} from "../lib/rulesBoard";
import {
  CONFUSED_SCRIPT,
  DOODLE_RING_SCRIPT,
  GROWTH_SCRIPT,
  ONE_ARROW_TILE_SCRIPT,
  STATIC_EMPTY_SCRIPT,
  TWO_SHAPES_PER_ARROW_SCRIPT,
  type RulesScript,
} from "../lib/rulesScripts";

type Props = {
  onClose: () => void;
};

type PageId =
  | "board"
  | "shapes"
  | "rules-intro"
  | "rule-1"
  | "rule-1-practice"
  | "rule-2"
  | "rule-2-practice"
  | "rule-3-intro"
  | "rule-3"
  | "confused"
  | "final-practice";

type PageBase = {
  id: PageId;
  /** Small heading above the text, e.g. "Rule 1". */
  label?: string;
  text?: string;
  nextLabel: string;
  /** Where "Next" goes; defaults to the following page. */
  next?: PageId;
  /** Where "Previous" goes; defaults to the page before. */
  previous?: PageId;
  /** "Next" closes the modal instead of advancing. */
  closes?: boolean;
};

type InfoPage = PageBase & {
  kind: "info";
  /** null hides the board for this page. */
  script: RulesScript | null;
  /** Defaults to the 5x5 rules board. */
  board?: RulesBoardSpec;
  /** Shows the "I'm confused" button, which jumps to the confused page. */
  offersConfused?: boolean;
};

type PuzzlePage = PageBase & {
  kind: "puzzle";
  board: RulesBoardSpec;
  /** The rules taught so far; "Next" stays locked until the board passes them. */
  rules: RuleGroup[];
  /** How many of RULE_SUMMARIES to list under the board. */
  activeRules: number;
};

type RulesPage = InfoPage | PuzzlePage;

const RULE_1_GROUPS: RuleGroup[] = ["clue", "anchor"];
const RULE_2_GROUPS: RuleGroup[] = [...RULE_1_GROUPS, "block_count"];
const ALL_RULE_GROUPS: RuleGroup[] = [...RULE_2_GROUPS, "shape"];

/** Short reminders listed on practice pages, in the order the rules are taught. */
const RULE_SUMMARIES = [
  "One arrow tile per shape.",
  "At least two shapes per arrow.",
  "Along the arrow, each shape is the one before it plus one tile.",
];

const RULES_PAGES: RulesPage[] = [
  { kind: "info", id: "board", text: "The board starts with arrows and gray tiles.", script: STATIC_EMPTY_SCRIPT, nextLabel: "Next" },
  {
    kind: "info",
    id: "shapes",
    text: "Draw shapes with blue tiles. They can merge with gray tiles.",
    script: DOODLE_RING_SCRIPT,
    nextLabel: "Next",
  },
  { kind: "info", id: "rules-intro", text: "Evolvle has three rules.", script: null, nextLabel: "Show me" },
  {
    kind: "info",
    id: "rule-1",
    label: "Rule 1",
    text: "Every shape has exactly one tile on an arrow.",
    script: ONE_ARROW_TILE_SCRIPT,
    nextLabel: "Try it",
  },
  {
    kind: "puzzle",
    id: "rule-1-practice",
    label: "Rule 1 · Practice",
    board: RULE_1_PRACTICE_BOARD,
    rules: RULE_1_GROUPS,
    activeRules: 1,
    nextLabel: "Continue",
  },
  {
    kind: "info",
    id: "rule-2",
    label: "Rule 2",
    text: "Every arrow needs at least two shapes.",
    script: TWO_SHAPES_PER_ARROW_SCRIPT,
    nextLabel: "Try it",
  },
  {
    kind: "puzzle",
    id: "rule-2-practice",
    label: "Rule 2 · Practice",
    board: RULE_2_PRACTICE_BOARD,
    rules: RULE_2_GROUPS,
    activeRules: 2,
    nextLabel: "Continue",
  },
  {
    kind: "info",
    id: "rule-3-intro",
    label: "Rule 3",
    text: "The most important rule.",
    script: null,
    nextLabel: "I'm ready",
  },
  {
    kind: "info",
    id: "rule-3",
    label: "Rule 3",
    text: "Following the arrow, each shape is a copy of the one before it, plus one tile.",
    script: GROWTH_SCRIPT,
    nextLabel: "Try it",
    next: "final-practice",
    offersConfused: true,
  },
  // Only reachable through "I'm confused"; "Previous" returns to the page above.
  {
    kind: "info",
    id: "confused",
    label: "Rule 3",
    text: "Each shape is the one above it plus one tile. No turning or flipping.",
    script: CONFUSED_SCRIPT,
    board: CONFUSED_BOARD,
    nextLabel: "Try it",
  },
  {
    kind: "puzzle",
    id: "final-practice",
    label: "Final Practice",
    board: FINAL_PRACTICE_BOARD,
    rules: ALL_RULE_GROUPS,
    activeRules: 3,
    nextLabel: "Finish",
    previous: "rule-3",
    closes: true,
  },
];

const NO_TILES = new Set<number>();

const pageIndexOf = (id: PageId) => RULES_PAGES.findIndex((page) => page.id === id);

export default function RulesModal({ onClose }: Props) {
  const [pageIndex, setPageIndex] = useState(0);
  /** Blue tiles per practice page, kept so going back to reread a rule doesn't lose progress. */
  const [practiceTiles, setPracticeTiles] = useState<Partial<Record<PageId, Set<number>>>>({});
  const page = RULES_PAGES[pageIndex];
  const isFirst = pageIndex === 0;
  const script = page.kind === "info" ? page.script : null;
  const frame = useRulesScript(script ?? STATIC_EMPTY_SCRIPT);
  const hasCaptions = script?.some((step) => step.caption) ?? false;
  // Once a caption is revealed it stays for the rest of the page, through script loops.
  const captionRef = useRef({ pageIndex, text: "" });
  if (captionRef.current.pageIndex !== pageIndex) {
    captionRef.current = { pageIndex, text: "" };
  }
  if (frame.caption) {
    captionRef.current.text = frame.caption;
  }
  const caption = captionRef.current.text;

  const tiles = practiceTiles[page.id] ?? NO_TILES;
  const locked = page.kind === "puzzle" && !isRulesPuzzleSolved(page.board, page.rules, tiles);

  const goNext = () => {
    if (locked) {
      return;
    }
    if (page.closes) {
      onClose();
      return;
    }
    setPageIndex(page.next ? pageIndexOf(page.next) : pageIndex + 1);
  };

  const goPrevious = () => setPageIndex(page.previous ? pageIndexOf(page.previous) : Math.max(0, pageIndex - 1));

  const pageClass = ["rules-page", script || page.kind === "puzzle" ? "" : "rules-page-text-only"].filter(Boolean).join(" ");

  return (
    <div className="modal-overlay">
      <div className="rules-modal rules-modal-paged" role="dialog" aria-modal="true" aria-labelledby="rules-modal-title">
        <div className="rules-title-row">
          <h3 id="rules-modal-title">How to Play Evolvle</h3>
          <button type="button" className="modal-close rules-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className={pageClass}>
          {page.label && <p key={`label-${pageIndex}`} className="rules-page-label">{page.label}</p>}
          {page.kind === "puzzle" ? (
            <RulesPuzzle
              key={page.id}
              board={page.board}
              rules={page.rules}
              filled={tiles}
              onFilledChange={(next) => setPracticeTiles((prev) => ({ ...prev, [page.id]: next }))}
            />
          ) : (
            page.script && (
              <RulesBoard
                board={page.board}
                filledCells={frame.filled}
                highlightedCells={frame.highlighted}
                highlightedArrows={frame.highlightedArrows}
                ghost={frame.ghost}
                ghostLanded={frame.ghostLanded}
              />
            )
          )}
          {page.text && <p key={pageIndex} className="rules-page-text">{page.text}</p>}
          {page.kind === "puzzle" && (
            <ol key={`rules-${pageIndex}`} className="rules-active-list">
              {RULE_SUMMARIES.slice(0, page.activeRules).map((summary) => (
                <li key={summary}>{summary}</li>
              ))}
            </ol>
          )}
          {hasCaptions && (
            <p className={caption ? "rules-page-caption rules-page-caption-visible" : "rules-page-caption"}>{caption}</p>
          )}
        </div>

        <div className="rules-pager">
          {!isFirst && (
            <button type="button" className="rules-pager-secondary rules-pager-previous" onClick={goPrevious}>
              Previous
            </button>
          )}
          <button type="button" className="rules-pager-next" onClick={goNext} disabled={locked}>
            {page.nextLabel}
          </button>
          {page.kind === "info" && page.offersConfused && (
            <button
              type="button"
              className="rules-pager-secondary rules-pager-confused"
              onClick={() => setPageIndex(pageIndexOf("confused"))}
            >
              I'm confused
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
