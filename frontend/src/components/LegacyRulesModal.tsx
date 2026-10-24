type Props = {
  onClose: () => void;
};

/** The original single-page rules modal. Swap back in via USE_LEGACY_RULES in App.tsx. */
export default function LegacyRulesModal({ onClose }: Props) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="rules-modal" onClick={(event) => event.stopPropagation()}>
        <h3>How to Play Evolvle</h3>

        <div className="rule-definitions">
          <p><strong>Blocks</strong> are the blue squares you fill in to solve the puzzle.</p>
          <p><strong>Polyominoes</strong> are groups of edge-connected blocks.</p>
          <p><strong>Shaded squares</strong> are clue cells that must stay empty.</p>
        </div>

        <div className="rule-example">
          <img className="rule-diagram-image" src="/rules/polyomino-rule.svg" alt="Polyomino rule example" />
          <p><strong>Polyomino rule:</strong> Each polyomino must touch an arrow anchor.</p>
        </div>

        <div className="rule-example">
          <img className="rule-diagram-image" src="/rules/arrow-rule.svg" alt="Arrow rule example" />
          <p><strong>Arrow rule:</strong> Each arrow must have at least two polyominoes touching it.</p>
        </div>

        <div className="rule-example">
          <img className="rule-diagram-image" src="/rules/shape-rule.svg" alt="Shape rule example" />
          <p><strong>Shape rule:</strong> Along an arrow, the next polyomino must have one more block than the previous polyomino.</p>
        </div>

        <button onClick={onClose}>Got it</button>
      </div>
    </div>
  );
}
