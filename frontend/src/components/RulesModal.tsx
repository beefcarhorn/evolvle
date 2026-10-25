import { useRef, useState } from "react";
import RulesBoard from "./RulesBoard";
import { useRulesScript } from "../hooks/useRulesScript";
import { CONFUSED_BOARD, type RulesBoardSpec } from "../lib/rulesBoard";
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

type RulesPage = {
  text: string;
  /** null hides the board for this page. */
  script: RulesScript | null;
  /** Defaults to the 5x5 rules board. */
  board?: RulesBoardSpec;
  nextLabel: string;
  /** "Next" closes the modal instead of advancing. */
  closes?: boolean;
  /** Shows the "I'm confused" button, which jumps to CONFUSED_PAGE_INDEX. */
  offersConfused?: boolean;
};

const RULES_PAGES: RulesPage[] = [
  { text: "The board starts with arrows and gray tiles.", script: STATIC_EMPTY_SCRIPT, nextLabel: "Next" },
  { text: "Draw shapes with blue tiles. They can merge with gray tiles.", script: DOODLE_RING_SCRIPT, nextLabel: "Next" },
  { text: "Every shape must have exactly one tile on an arrow (no more, no less).", script: ONE_ARROW_TILE_SCRIPT, nextLabel: "Next" },
  { text: "Every arrow must have at least two shapes attached to it.", script: TWO_SHAPES_PER_ARROW_SCRIPT, nextLabel: "Next" },
  { text: "Get ready for the most important rule of Evolvle.", script: null, nextLabel: "I'm ready" },
  {
    text: "Along an arrow's path, each shape must be an exact copy of the earlier shape, but with one single additional tile added on.",
    script: GROWTH_SCRIPT,
    nextLabel: "Got it",
    closes: true,
    offersConfused: true,
  },
  // Only reachable through "I'm confused"; "Previous" returns to the page above.
  {
    text: "Each shape is an exact copy of the shape above it (no turning or flipping), plus one new tile.",
    script: CONFUSED_SCRIPT,
    board: CONFUSED_BOARD,
    nextLabel: "Got it",
    closes: true,
  },
];

const CONFUSED_PAGE_INDEX = RULES_PAGES.length - 1;

export default function RulesModal({ onClose }: Props) {
  const [pageIndex, setPageIndex] = useState(0);
  const page = RULES_PAGES[pageIndex];
  const isFirst = pageIndex === 0;
  const frame = useRulesScript(page.script ?? STATIC_EMPTY_SCRIPT);
  const hasCaptions = page.script?.some((step) => step.caption) ?? false;
  // Once a caption is revealed it stays for the rest of the page, through script loops.
  const captionRef = useRef({ pageIndex, text: "" });
  if (captionRef.current.pageIndex !== pageIndex) {
    captionRef.current = { pageIndex, text: "" };
  }
  if (frame.caption) {
    captionRef.current.text = frame.caption;
  }
  const caption = captionRef.current.text;

  const goNext = () => {
    if (page.closes) {
      onClose();
      return;
    }
    setPageIndex((index) => index + 1);
  };

  const goPrevious = () => setPageIndex((index) => Math.max(0, index - 1));

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="rules-modal rules-modal-paged" onClick={(event) => event.stopPropagation()}>
        <h3>How to Play Evolvle</h3>

        <div className={page.script ? "rules-page" : "rules-page rules-page-text-only"}>
          {page.script && (
            <RulesBoard
              board={page.board}
              filledCells={frame.filled}
              highlightedCells={frame.highlighted}
              highlightedArrows={frame.highlightedArrows}
              ghost={frame.ghost}
              ghostLanded={frame.ghostLanded}
            />
          )}
          <p key={pageIndex} className="rules-page-text">{page.text}</p>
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
          <button type="button" className="rules-pager-next" onClick={goNext}>
            {page.nextLabel}
          </button>
          {page.offersConfused && (
            <button
              type="button"
              className="rules-pager-secondary rules-pager-confused"
              onClick={() => setPageIndex(CONFUSED_PAGE_INDEX)}
            >
              I'm confused
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
