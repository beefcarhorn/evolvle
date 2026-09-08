type Props = {
  heroScroll: number;
};

export default function HeroSection({ heroScroll }: Props) {
  return (
    <section className="landing-hero">
      <div className="landing-layer grid" style={{ transform: `skewY(-8deg) translateY(${heroScroll * 26}px)` }} />
      <div className="landing-layer tiles" style={{ transform: `skewY(-8deg) translateY(${heroScroll * 40}px)` }} />
      <div className="landing-fade" style={{ opacity: 0.22 + heroScroll * 0.68 }} />
      <div className="landing-center">
        <h1>Evolvle</h1>
        <p>Daily evolving polyomino challenge</p>
      </div>
    </section>
  );
}
