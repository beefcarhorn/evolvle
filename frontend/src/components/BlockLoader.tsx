type Props = {
  /** "sm" fits inside a button next to its label. */
  size?: "sm" | "md";
};

/** Loading indicator: a 2x2 block whose tiles fill in one after another, like a shape being built. */
export default function BlockLoader({ size = "md" }: Props) {
  return (
    <span className={`block-loader block-loader-${size}`} aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}
