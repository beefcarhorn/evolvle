type Props = { tl: boolean; tr: boolean; bl: boolean; br: boolean };

// Bottom-right corner in a 44x44 box (same coordinates as the old overlay).
// Arc radius 3 inside, 5 outside (3px radius + 2px border), centred at (41, 41).
const RING = "M36 44V41A5 5 0 0 1 41 36H44V38H41A3 3 0 0 0 38 41V44Z";

function Corner({ transform }: { transform?: string }) {
  return (
    <g transform={transform}>
      <rect x="38" y="38" width="6" height="6" className="notch-erase" />
      <rect x="42" y="38" width="2" height="6" className="notch-grid" />
      <rect x="38" y="42" width="6" height="2" className="notch-grid" />
      <path d={RING} className="notch-ring" />
    </g>
  );
}

export default function NotchCorners({ tl, tr, bl, br }: Props) {
  return (
    <svg className="cell-notch-svg" viewBox="0 0 44 44" aria-hidden="true">
      {br && <Corner />}
      {tl && <Corner transform="rotate(180 22 22)" />}
      {tr && <Corner transform="translate(0 44) scale(1 -1)" />}
      {bl && <Corner transform="translate(44 0) scale(-1 1)" />}
    </svg>
  );
}