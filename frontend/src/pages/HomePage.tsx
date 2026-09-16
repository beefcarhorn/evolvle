type Props = {
  puzzleNumber: string | null;
  todayLabel: string;
  onStartDaily: () => void;
};

export default function HomePage({ puzzleNumber, todayLabel, onStartDaily }: Props) {
  return (
    <section className="wordle-landing">
      <div className="wordle-bg wordle-bg-main" />
      <div className="wordle-bg wordle-bg-grid" />
      <div className="wordle-bg wordle-bg-vignette" />

      <div className="wordle-center">
        <img src="/evolvle-mark.svg" alt="Evolvle logo" className="wordle-logo" />
        <h1>Evolvle</h1>
        <p className="wordle-description">Solve an evolving polyomino puzzle.</p>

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
