/**
 * Meta WABA `pricing_analytics` — approximate delivered-message cost
 * from Graph API (source of truth for Cloud API billing visibility).
 *
 * Meta does not attribute cost to a single broadcast id; we query the
 * broadcast's time window and optionally filter by pricing category /
 * business phone. Partner-billed WABAs often cannot read COST.
 *
 * @see https://developers.facebook.com/docs/whatsapp/business-management-api/analytics
 */

import { MetaApiError } from '@/lib/whatsapp/meta-api';
import {
  normalizeTemplateCategory,
  type TemplatePricingCategory,
} from '@/lib/whatsapp/message-pricing';

const META_API_VERSION = 'v21.0';
const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`;

export type MetaPricingCategory =
  | 'AUTHENTICATION'
  | 'AUTHENTICATION_INTERNATIONAL'
  | 'MARKETING'
  | 'UTILITY'
  | 'SERVICE';

export interface PricingDataPoint {
  start?: number;
  end?: number;
  phone_number?: string;
  country?: string;
  tier?: string;
  pricing_type?: string;
  pricing_category?: string;
  volume?: number;
  cost?: number;
}

export interface PricingAnalyticsResult {
  dataPoints: PricingDataPoint[];
  totalCost: number;
  totalVolume: number;
}

export interface FetchPricingAnalyticsArgs {
  wabaId: string;
  accessToken: string;
  /** Unix seconds (inclusive window start). */
  start: number;
  /** Unix seconds (exclusive-ish window end; Meta requires end > start). */
  end: number;
  granularity?: 'HALF_HOUR' | 'DAILY' | 'MONTHLY';
  pricingCategories?: MetaPricingCategory[];
  phoneNumbers?: string[];
  dimensions?: Array<
    'PRICING_CATEGORY' | 'PRICING_TYPE' | 'COUNTRY' | 'PHONE' | 'TIER'
  >;
}

export function templateCategoryToMeta(
  category: string | null | undefined
): MetaPricingCategory {
  const normalized: TemplatePricingCategory = normalizeTemplateCategory(category);
  if (normalized === 'Utility') return 'UTILITY';
  if (normalized === 'Authentication') return 'AUTHENTICATION';
  return 'MARKETING';
}

/**
 * Build the Graph `fields=` pricing_analytics expansion Meta documents.
 */
export function buildPricingAnalyticsFields(args: {
  start: number;
  end: number;
  granularity: string;
  pricingCategories?: MetaPricingCategory[];
  phoneNumbers?: string[];
  dimensions?: string[];
}): string {
  const parts = [
    `start(${Math.floor(args.start)})`,
    `end(${Math.floor(args.end)})`,
    `granularity(${args.granularity})`,
    'metric_types(["COST","VOLUME"])',
  ];
  const dims = args.dimensions?.length
    ? args.dimensions
    : ['PRICING_CATEGORY', 'PRICING_TYPE', 'COUNTRY'];
  parts.push(`dimensions(${JSON.stringify(dims)})`);
  if (args.pricingCategories?.length) {
    parts.push(`pricing_categories(${JSON.stringify(args.pricingCategories)})`);
  }
  if (args.phoneNumbers?.length) {
    parts.push(`phone_numbers(${JSON.stringify(args.phoneNumbers)})`);
  }
  return `pricing_analytics.${parts.join('.')}`;
}

function extractDataPoints(payload: unknown): PricingDataPoint[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as {
    pricing_analytics?: {
      data?: Array<{ data_points?: PricingDataPoint[] }>;
    };
    data?: Array<{ data_points?: PricingDataPoint[] }>;
  };
  const rows =
    root.pricing_analytics?.data ??
    root.data ??
    [];
  const points: PricingDataPoint[] = [];
  for (const row of rows) {
    if (Array.isArray(row.data_points)) points.push(...row.data_points);
  }
  return points;
}

export function sumPricingDataPoints(
  points: PricingDataPoint[]
): Pick<PricingAnalyticsResult, 'totalCost' | 'totalVolume'> {
  let totalCost = 0;
  let totalVolume = 0;
  for (const p of points) {
    if (typeof p.cost === 'number' && Number.isFinite(p.cost)) {
      totalCost += p.cost;
    }
    if (typeof p.volume === 'number' && Number.isFinite(p.volume)) {
      totalVolume += p.volume;
    }
  }
  return { totalCost, totalVolume };
}

/**
 * Meta has no broadcast id on pricing_analytics. Allocate the window's
 * Meta COST by this campaign's delivered share of Meta VOLUME.
 * Failed / never-delivered campaigns get 0.
 */
export function allocateMetaCostToCampaign(args: {
  metaCost: number;
  metaVolume: number;
  campaignDelivered: number;
}): { cost: number; volume: number; unitCost: number | null } {
  const delivered = Math.max(0, Math.floor(args.campaignDelivered));
  if (delivered <= 0) {
    return { cost: 0, volume: 0, unitCost: null };
  }
  const metaVolume = args.metaVolume;
  const metaCost = args.metaCost;
  if (!(metaVolume > 0) || !Number.isFinite(metaCost)) {
    return { cost: 0, volume: delivered, unitCost: null };
  }
  const unitCost = metaCost / metaVolume;
  // Cap at Meta window volume so we never invent messages Meta didn't bill.
  const volume = Math.min(delivered, Math.floor(metaVolume));
  return {
    cost: unitCost * volume,
    volume,
    unitCost,
  };
}

export async function fetchWabaPricingAnalytics(
  args: FetchPricingAnalyticsArgs
): Promise<PricingAnalyticsResult> {
  const {
    wabaId,
    accessToken,
    start,
    end,
    granularity = 'HALF_HOUR',
    pricingCategories,
    phoneNumbers,
    dimensions,
  } = args;

  if (!wabaId) throw new Error('WABA id is required for pricing analytics');
  if (!(end > start)) throw new Error('pricing analytics end must be after start');

  const fields = buildPricingAnalyticsFields({
    start,
    end,
    granularity,
    pricingCategories,
    phoneNumbers,
    dimensions,
  });
  const url = `${META_API_BASE}/${encodeURIComponent(wabaId)}?fields=${encodeURIComponent(fields)}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    let message = `Meta pricing analytics failed: ${response.status}`;
    let code: number | null = null;
    let subcode: number | null = null;
    let type: string | null = null;
    let fbtraceId: string | null = null;
    let details: string | null = null;
    try {
      const body = (await response.json()) as {
        error?: {
          message?: string;
          code?: number;
          error_subcode?: number;
          type?: string;
          fbtrace_id?: string;
          error_data?: { details?: string };
        };
      };
      if (body.error?.message) message = body.error.message;
      code = typeof body.error?.code === 'number' ? body.error.code : null;
      subcode =
        typeof body.error?.error_subcode === 'number'
          ? body.error.error_subcode
          : null;
      type = body.error?.type ?? null;
      fbtraceId = body.error?.fbtrace_id ?? null;
      details = body.error?.error_data?.details ?? null;
    } catch {
      // keep fallback
    }
    throw new MetaApiError(message, {
      code,
      subcode,
      type,
      fbtraceId,
      httpStatus: response.status,
      details,
    });
  }

  const json = await response.json();
  const dataPoints = extractDataPoints(json);
  const { totalCost, totalVolume } = sumPricingDataPoints(dataPoints);
  return { dataPoints, totalCost, totalVolume };
}

/** Widen a broadcast window slightly so HALF_HOUR buckets are included. */
export function broadcastPricingWindow(opts: {
  createdAt: string;
  updatedAt?: string | null;
  now?: Date;
}): { start: number; end: number } {
  const created = Date.parse(opts.createdAt);
  const updated = opts.updatedAt ? Date.parse(opts.updatedAt) : NaN;
  const now = (opts.now ?? new Date()).getTime();
  const startMs = Number.isFinite(created) ? created - 30 * 60 * 1000 : now - 86400000;
  let endMs = Number.isFinite(updated) ? Math.max(updated, created) : created;
  endMs = Math.max(endMs, startMs + 60 * 1000);
  // Cap open-ended windows at "now" so we don't ask Meta for the future.
  endMs = Math.min(Math.max(endMs + 30 * 60 * 1000, startMs + 60 * 1000), now + 60 * 1000);
  return {
    start: Math.floor(startMs / 1000),
    end: Math.floor(endMs / 1000),
  };
}
