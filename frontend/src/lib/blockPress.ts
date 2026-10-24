import { MOTION } from "./blockMotion";
import type { BlockCells, BoardPointer } from "./blockRender";

const POS_EPS = 5e-4;
const VEL_EPS = 5e-3;

/**
 * Where and how hard the primary pointer is pressing on the blocks. Purely
 * cosmetic and kept apart from BlockSim so it cannot disturb board motion.
 */
export class BlockPress {
  /** Last pressed position on a block, in board px. */
  x = 0;
  y = 0;
  /** 0 = released, 1 = fully pressed; never negative. */
  strength = 0;
  private velocity = 0;
  private carry = 0;
  private active = false;

  get moving(): boolean {
    return this.active;
  }

  /** Push in board px right at the pointer, for the shader. */
  get push(): number {
    return MOTION.press.enabled ? this.strength * MOTION.press.amount : 0;
  }

  /** Advances by dt seconds toward the pointer's state; returns whether it is still moving. */
  step(dt: number, pointer: BoardPointer | null, cells: BlockCells): boolean {
    const onBlock = pointer !== null && pointer.pressed && pointer.cell !== null && cells[pointer.cell] != null;
    const target = MOTION.press.enabled && onBlock ? 1 : 0;
    if (target === 1 && pointer) {
      this.x = pointer.x;
      this.y = pointer.y;
    }
    if (target === this.strength && this.velocity === 0) {
      this.active = false;
      this.carry = 0;
      return false;
    }

    const p = target ? MOTION.press.press : MOTION.press.release;
    const h = 1 / MOTION.stepHz;
    this.carry += Math.min(Math.max(dt, 0), MOTION.maxFrameDt);
    while (this.carry >= h) {
      const accel = -p.omega * p.omega * (this.strength - target) - 2 * p.zeta * p.omega * this.velocity;
      this.velocity += accel * h;
      this.strength += this.velocity * h;
      if (this.strength < 0) {
        this.strength = 0;
        this.velocity = 0;
      }
      this.carry -= h;
    }

    if (Math.abs(this.strength - target) < POS_EPS && Math.abs(this.velocity) < VEL_EPS) {
      this.strength = target;
      this.velocity = 0;
      this.carry = 0;
      this.active = false;
    } else {
      this.active = true;
    }
    return this.active;
  }

  reset() {
    this.strength = 0;
    this.velocity = 0;
    this.carry = 0;
    this.active = false;
  }
}
