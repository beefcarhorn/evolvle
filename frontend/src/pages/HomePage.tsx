type Props = {
  puzzleNumber: string | null;
  todayLabel: string;
  onStartDaily: () => void;
};

export default function HomePage({ puzzleNumber, todayLabel, onStartDaily }: Props) {
  return (
    <section className="wordle-landing">
      {/* data-bg-keepout: the animated background keeps its episodes clear of this block. */}
      <div className="wordle-center" data-bg-keepout>
        <img src="/evolvle-mark.svg" alt="Evolvle logo" className="wordle-logo" />
        <h1>Evolvle</h1>
        <p className="wordle-description">Solve evolving polyomino puzzles.</p>

        <div className="wordle-actions">
          <button className="cta-primary" onClick={onStartDaily}>Play</button>
        </div>

        <div className="wordle-meta">
          <span>{todayLabel}</span>
          <span>·</span>
          <span>Puzzle #{puzzleNumber ?? "---"}</span>
        </div>
      </div>
    </section>
  );
}
