/**
 * Estimated WhatsApp Cloud API template spend.
 *
 * Meta bills per **delivered** template message (not sent / failed).
 * Rates vary by template category and the recipient's country calling
 * code. Figures below are Meta's published list rates in INR, effective
 * July 1, 2025 — estimates only; Meta's invoice is the source of truth
 * (volume tiers, CSW-free utility, free-entry-point windows, etc.).
 *
 * @see https://developers.facebook.com/docs/whatsapp/pricing/
 */

export type TemplatePricingCategory =
  | 'Marketing'
  | 'Utility'
  | 'Authentication';

export type PricingMarket =
  | 'india'
  | 'north_america'
  | 'united_kingdom'
  | 'uae'
  | 'saudi_arabia'
  | 'indonesia'
  | 'brazil'
  | 'other';

/** List rate per delivered template message, in INR. */
export interface MarketRatesInr {
  Marketing: number;
  Utility: number;
  Authentication: number;
}

/**
 * Meta INR rate card (July 1, 2025). "other" uses a conservative
 * mid-tier stand-in so unknown prefixes still produce a non-zero estimate.
 */
export const META_INR_RATES: Record<PricingMarket, MarketRatesInr> = {
  india: { Marketing: 0.7846, Utility: 0.115, Authentication: 0.115 },
  north_america: {
    Marketing: 2.4993,
    Utility: 0.6665,
    Authentication: 0.6665,
  },
  united_kingdom: {
    Marketing: 5.4207,
    Utility: 0.8278,
    Authentication: 0.8278,
  },
  uae: { Marketing: 3.8747, Utility: 1.6122, Authentication: 1.6122 },
  saudi_arabia: {
    Marketing: 5.1536,
    Utility: 1.4662,
    Authentication: 1.4662,
  },
  indonesia: { Marketing: 3.0111, Utility: 1.8316, Authentication: 1.8316 },
  brazil: { Marketing: 4.5808, Utility: 0.4984, Authentication: 0.4984 },
  other: { Marketing: 2.5, Utility: 0.5, Authentication: 0.5 },
};

/** Longest-prefix country calling codes → pricing market. */
const CALLING_CODE_MARKETS: ReadonlyArray<{ code: string; market: PricingMarket }> = [
  { code: '971', market: 'uae' },
  { code: '966', market: 'saudi_arabia' },
  { code: '62', market: 'indonesia' },
  { code: '55', market: 'brazil' },
  { code: '91', market: 'india' },
  { code: '44', market: 'united_kingdom' },
  { code: '1', market: 'north_america' },
];

const BILLABLE_STATUSES = new Set(['delivered', 'read', 'replied']);
const SENT_PENDING_STATUSES = new Set(['sent']);

export function normalizeTemplateCategory(
  raw: string | null | undefined
): TemplatePricingCategory {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'utility') return 'Utility';
  if (value === 'authentication' || value === 'auth') return 'Authentication';
  return 'Marketing';
}

export function marketForPhone(phone: string | null | undefined): PricingMarket {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (!digits) return 'india';
  for (const { code, market } of CALLING_CODE_MARKETS) {
    if (digits.startsWith(code)) return market;
  }
  return 'other';
}

export function rateFor(
  category: TemplatePricingCategory,
  market: PricingMarket = 'india'
): number {
  return META_INR_RATES[market][category];
}

/** Rupees for the UI: totals use 2 decimals, per-message rates (`rate: true`) keep up to 4. */
export function formatInr(
  amount: number,
  { rate = false }: { rate?: boolean } = {}
): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: rate ? 4 : 2,
  }).format(amount);
}

export interface SpendRecipientInput {
  status: string;
  delivered_at?: string | null;
  phone?: string | null;
}

export interface BroadcastSpendEstimate {
  category: TemplatePricingCategory;
  /** Delivered (or later) — Meta has / will bill. */
  billableCount: number;
  /** Accepted by Meta, delivery webhook not yet in. */
  pendingDeliveryCount: number;
  failedCount: number;
  chargedInr: number;
  pendingInr: number;
  /** Dominant list rate shown in the UI (India when mixed). */
  displayRateInr: number;
  currency: 'INR';
}

function isBillable(r: SpendRecipientInput): boolean {
  if (r.delivered_at) return true;
  return BILLABLE_STATUSES.has(r.status);
}

function isPendingDelivery(r: SpendRecipientInput): boolean {
  if (isBillable(r)) return false;
  return SENT_PENDING_STATUSES.has(r.status);
}

/**
 * Sum estimated Meta charges for a broadcast's recipients.
 * Failed / pending (never sent) rows cost ₹0.
 */
export function estimateBroadcastSpend(
  categoryInput: string | null | undefined,
  recipients: SpendRecipientInput[],
  fallbackMarket: PricingMarket = 'india'
): BroadcastSpendEstimate {
  const category = normalizeTemplateCategory(categoryInput);
  let billableCount = 0;
  let pendingDeliveryCount = 0;
  let failedCount = 0;
  let chargedInr = 0;
  let pendingInr = 0;
  const marketsSeen = new Set<PricingMarket>();

  for (const r of recipients) {
    const market = marketForPhone(r.phone) || fallbackMarket;
    marketsSeen.add(market);
    const unit = rateFor(category, market);

    if (isBillable(r)) {
      billableCount += 1;
      chargedInr += unit;
    } else if (isPendingDelivery(r)) {
      pendingDeliveryCount += 1;
      pendingInr += unit;
    } else if (r.status === 'failed') {
      failedCount += 1;
    }
  }

  const displayMarket =
    marketsSeen.size === 1
      ? [...marketsSeen][0]!
      : fallbackMarket;

  return {
    category,
    billableCount,
    pendingDeliveryCount,
    failedCount,
    chargedInr,
    pendingInr,
    displayRateInr: rateFor(category, displayMarket),
    currency: 'INR',
  };
}

/**
 * Fast path when recipient rows aren't loaded — uses aggregate counts
 * and a single market (default India).
 */
export function estimateBroadcastSpendFromCounts(
  categoryInput: string | null | undefined,
  counts: {
    delivered: number;
    read: number;
    replied: number;
    sent: number;
    failed: number;
  },
  market: PricingMarket = 'india'
): BroadcastSpendEstimate {
  const category = normalizeTemplateCategory(categoryInput);
  const unit = rateFor(category, market);
  // Read/replied imply delivery; take the max so we don't double-count
  // when aggregates overlap.
  const billableCount = Math.max(
    counts.delivered,
    counts.read,
    counts.replied,
    0
  );
  const pendingDeliveryCount = Math.max(0, counts.sent - billableCount);

  return {
    category,
    billableCount,
    pendingDeliveryCount,
    failedCount: Math.max(0, counts.failed),
    chargedInr: billableCount * unit,
    pendingInr: pendingDeliveryCount * unit,
    displayRateInr: unit,
    currency: 'INR',
  };
}
