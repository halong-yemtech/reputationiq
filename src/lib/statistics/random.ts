import { logGamma } from "./beta";

/**
 * Reproducible random numbers (STATISTICAL_MODELS.md §9.4): xoshiro256**
 * seeded through SplitMix64 from a 64-bit seed. The generator works on 64-bit
 * words held as two unsigned 32-bit halves, so it is fast without BigInt; only
 * seeding uses BigInt. The same seed always yields the same stream, on every
 * platform.
 */

const MASK_64 = (1n << 64n) - 1n;
const GOLDEN_GAMMA = 0x9e3779b97f4a7c15n;

/** The i-th output (i ≥ 0) of SplitMix64 started at `seed`. */
export function splitMix64(seed: bigint, index: number): bigint {
  let z = (seed + GOLDEN_GAMMA * BigInt(index + 1)) & MASK_64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
  return z ^ (z >> 31n);
}

/** Seed for chunk `index` of a run, independent of how chunks are scheduled. */
export function chunkSeed(seed: bigint, index: number): bigint {
  return splitMix64(seed & MASK_64, index);
}

export class Random {
  // s0..s3 as [hi, lo] pairs: s[0]=s0.hi, s[1]=s0.lo, ...
  private readonly s = new Uint32Array(8);
  private spare: number | null = null;

  constructor(seed: bigint | number) {
    const base = BigInt(seed) & MASK_64;
    for (let i = 0; i < 4; i += 1) {
      const word = splitMix64(base, i);
      this.s[i * 2] = Number(word >> 32n);
      this.s[i * 2 + 1] = Number(word & 0xffffffffn);
    }
    if (this.s.every((w) => w === 0)) this.s[1] = 1;
  }

  /** Next 64-bit output as [hi, lo]. */
  private next(): [number, number] {
    const s = this.s;
    // result = rotl(s1 * 5, 7) * 9
    let [h, l] = add64(...shl64(s[2]!, s[3]!, 2), s[2]!, s[3]!);
    [h, l] = rotl64(h, l, 7);
    const result = add64(...shl64(h, l, 3), h, l);
    const [th, tl] = shl64(s[2]!, s[3]!, 17);
    s[4]! ^= s[0]!; s[5]! ^= s[1]!; // s2 ^= s0
    s[6]! ^= s[2]!; s[7]! ^= s[3]!; // s3 ^= s1
    s[2]! ^= s[4]!; s[3]! ^= s[5]!; // s1 ^= s2
    s[0]! ^= s[6]!; s[1]! ^= s[7]!; // s0 ^= s3
    s[4]! ^= th; s[5]! ^= tl; // s2 ^= t
    const [rh, rl] = rotl64(s[6]!, s[7]!, 45); // s3 = rotl(s3, 45)
    s[6] = rh;
    s[7] = rl;
    return result;
  }

  /** Uniform on [0, 1) with 53 random bits. */
  uniform(): number {
    const [hi, lo] = this.next();
    return (hi * 2097152 + (lo >>> 11)) / 9007199254740992;
  }

  /** Integer uniform on [0, n). */
  int(n: number): number {
    return Math.floor(this.uniform() * n);
  }

  /** Standard normal (Marsaglia polar method). */
  normal(): number {
    if (this.spare !== null) {
      const v = this.spare;
      this.spare = null;
      return v;
    }
    let u: number;
    let v: number;
    let s: number;
    do {
      u = this.uniform() * 2 - 1;
      v = this.uniform() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    this.spare = v * m;
    return u * m;
  }

  /** Gamma(shape, 1) (Marsaglia–Tsang). */
  gamma(shape: number): number {
    if (!(shape > 0)) throw new RangeError("shape must be positive.");
    if (shape < 1) return this.gamma(shape + 1) * Math.pow(this.uniform() || Number.MIN_VALUE, 1 / shape);
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x: number;
      let v: number;
      do {
        x = this.normal();
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      const u = this.uniform();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  }

  beta(a: number, b: number): number {
    const x = this.gamma(a);
    const y = this.gamma(b);
    return x / (x + y);
  }

  /** Binomial(n, p): inversion for small means, BTRS (Hörmann 1993) otherwise. Exact in distribution. */
  binomial(n: number, p: number): number {
    if (!Number.isInteger(n) || n < 0) throw new RangeError("n must be a non-negative integer.");
    if (n === 0 || p <= 0) return 0;
    if (p >= 1) return n;
    if (p > 0.5) return n - this.binomial(n, 1 - p);
    if (n * p < 10) return this.binomialInversion(n, p);
    return this.btrs(n, p);
  }

  private binomialInversion(n: number, p: number): number {
    const q = 1 - p;
    const s = p / q;
    const a = (n + 1) * s;
    let r = Math.pow(q, n);
    let u = this.uniform();
    let x = 0;
    while (u > r) {
      u -= r;
      x += 1;
      if (x > n) return n;
      r *= a / x - s;
    }
    return x;
  }

  private btrs(n: number, p: number): number {
    const q = 1 - p;
    const spq = Math.sqrt(n * p * q);
    const b = 1.15 + 2.53 * spq;
    const a = -0.0873 + 0.0248 * b + 0.01 * p;
    const c = n * p + 0.5;
    const vr = 0.92 - 4.2 / b;
    const alpha = (2.83 + 5.1 / b) * spq;
    const lpq = Math.log(p / q);
    const m = Math.floor((n + 1) * p);
    const h = logGamma(m + 1) + logGamma(n - m + 1);
    for (;;) {
      const u = this.uniform() - 0.5;
      let v = this.uniform();
      const us = 0.5 - Math.abs(u);
      const k = Math.floor(((2 * a) / us + b) * u + c);
      if (k < 0 || k > n) continue;
      if (us >= 0.07 && v <= vr) return k;
      v = Math.log((v * alpha) / (a / (us * us) + b));
      if (v <= h - logGamma(k + 1) - logGamma(n - k + 1) + (k - m) * lpq) return k;
    }
  }

  /** A uniformly chosen element. */
  pick<T>(values: readonly T[]): T {
    if (values.length === 0) throw new RangeError("Cannot pick from an empty list.");
    return values[this.int(values.length)]!;
  }
}

function add64(ah: number, al: number, bh: number, bl: number): [number, number] {
  const lo = (al + bl) >>> 0;
  const carry = lo < al >>> 0 ? 1 : 0;
  return [(ah + bh + carry) >>> 0, lo];
}

function shl64(h: number, l: number, n: number): [number, number] {
  if (n === 0) return [h >>> 0, l >>> 0];
  if (n >= 32) return [(l << (n - 32)) >>> 0, 0];
  return [((h << n) | (l >>> (32 - n))) >>> 0, (l << n) >>> 0];
}

function rotl64(h: number, l: number, n: number): [number, number] {
  if (n >= 32) {
    [h, l] = [l, h];
    n -= 32;
  }
  if (n === 0) return [h >>> 0, l >>> 0];
  return [((h << n) | (l >>> (32 - n))) >>> 0, ((l << n) | (h >>> (32 - n))) >>> 0];
}
