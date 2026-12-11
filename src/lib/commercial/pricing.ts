import { z } from "zod";

/**
 * Deterministic pricing (NEGOTIATION_ENGINE.md §8; FINANCIAL_LOGIC.md §2).
 * Mirror of private.price_option / private.price_ladder for previews. Integer
 * cents and basis points only; round half up as (n × bps + 5000) div 10000.
 * The database computes the prices that are actually offered.
 */
export const pricingConfigSchema = z.strictObject({
  name: z.string().trim().min(3).max(120),
  standard_unit_price_cents: z.number().int().min(0).max(100_000_000),
  minimum_unit_price_cents: z.number().int().min(0).max(100_000_000),
  max_auto_discount_bps: z.number().int().min(0).max(5000),
  min_contribution_margin_bps: z.number().int().min(0).max(9000),
  minimum_order_cents: z.number().int().min(0).max(1_000_000_000),
  quote_validity_days: z.number().int().min(1).max(90),
  payment_terms_days: z.number().int().min(1).max(90),
  industry_overrides: z.record(z.string(), z.number().int().min(0).max(100_000_000)),
  volume_tiers: z.array(z.strictObject({ min_qty: z.number().int().min(2).max(1000), discount_bps: z.number().int().min(1).max(5000) })),
  packages: z.array(
    z.strictObject({
      key: z.string().regex(/^[a-z][a-z0-9_]{1,29}$/),
      name: z.string().min(2).max(80),
      qty: z.number().int().min(1).max(1000),
      price_cents: z.number().int().min(0).max(1_000_000_000),
    }),
  ),
  gst_registered: z.boolean(),
  gst_rate_bps: z.number().int().min(0).max(5000),
  notes: z.string().max(1000).nullable().optional(),
});
export type PricingConfig = z.infer<typeof pricingConfigSchema>;

export const bpsOf = (amount: number, bps: number) => Math.floor((amount * bps + 5000) / 10000);

export interface PriceOption {
  id: string;
  label: string;
  quantity: number;
  base_unit_price_cents: number;
  discount_bps: number;
  unit_price_cents: number;
  subtotal_cents: number;
  gst_cents: number;
  gst_rate_bps: number;
  total_cents: number;
  below_floor: boolean;
  above_auto_discount: boolean;
  below_minimum_order: boolean;
}

export function priceOption(c: PricingConfig, quantity: number, industry: string | null, discountBps: number): Omit<PriceOption, "id" | "label"> {
  const base = (industry ? c.industry_overrides[industry] : undefined) ?? c.standard_unit_price_cents;
  const discount = Math.max(0, discountBps);
  const unit = base - bpsOf(base, discount);
  const subtotal = unit * quantity;
  const gst = c.gst_registered ? bpsOf(subtotal, c.gst_rate_bps) : 0;
  return {
    quantity,
    base_unit_price_cents: base,
    discount_bps: discount,
    unit_price_cents: unit,
    subtotal_cents: subtotal,
    gst_cents: gst,
    gst_rate_bps: c.gst_registered ? c.gst_rate_bps : 0,
    total_cents: subtotal + gst,
    below_floor: unit < c.minimum_unit_price_cents,
    above_auto_discount: discount > c.max_auto_discount_bps,
    below_minimum_order: subtotal < c.minimum_order_cents,
  };
}

export function priceLadder(c: PricingConfig, quantity: number, industry: string | null): PriceOption[] {
  const q = Math.max(1, quantity);
  const out: PriceOption[] = [];
  const std = priceOption(c, q, industry, 0);
  if (!std.below_minimum_order) out.push({ ...std, id: "std", label: "Standard price" });
  const tier = c.volume_tiers.filter((t) => t.min_qty <= q).reduce((m, t) => Math.max(m, t.discount_bps), 0);
  if (tier > 0) {
    const vol = priceOption(c, q, industry, Math.min(tier, c.max_auto_discount_bps));
    if (!vol.below_floor && !vol.below_minimum_order) out.push({ ...vol, id: "vol", label: "Volume price" });
  }
  const base = (industry ? c.industry_overrides[industry] : undefined) ?? c.standard_unit_price_cents;
  const maxDisc = Math.min(c.max_auto_discount_bps, base === 0 ? 0 : Math.floor(((base - c.minimum_unit_price_cents) * 10000) / base));
  if (maxDisc > tier && maxDisc > 0) {
    const best = priceOption(c, q, industry, maxDisc);
    if (!best.below_floor && !best.below_minimum_order) out.push({ ...best, id: "max_disc", label: "Best automatic price" });
  }
  for (const p of c.packages.filter((p) => p.qty >= q).toSorted((a, b) => a.qty - b.qty)) {
    const gst = c.gst_registered ? bpsOf(p.price_cents, c.gst_rate_bps) : 0;
    out.push({
      id: `pkg_${p.key}`,
      label: p.name,
      quantity: p.qty,
      base_unit_price_cents: base,
      discount_bps: 0,
      unit_price_cents: Math.floor(p.price_cents / p.qty),
      subtotal_cents: p.price_cents,
      gst_cents: gst,
      gst_rate_bps: c.gst_registered ? c.gst_rate_bps : 0,
      total_cents: p.price_cents + gst,
      below_floor: false,
      above_auto_discount: false,
      below_minimum_order: false,
    });
  }
  return out;
}

/** "A$1,234.50", the same text the database writes into quotes. */
export function formatAud(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}A$${whole}.${String(abs % 100).padStart(2, "0")}`;
}
