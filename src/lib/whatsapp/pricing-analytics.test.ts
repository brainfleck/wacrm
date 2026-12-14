import { describe, expect, it, vi, afterEach } from 'vitest';

import {
  allocateMetaCostToCampaign,
  broadcastPricingWindow,
  buildPricingAnalyticsFields,
  fetchWabaPricingAnalytics,
  sumPricingDataPoints,
  templateCategoryToMeta,
} from './pricing-analytics';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('templateCategoryToMeta', () => {
  it('maps local categories to Meta pricing_categories', () => {
    expect(templateCategoryToMeta('Utility')).toBe('UTILITY');
    expect(templateCategoryToMeta('Authentication')).toBe('AUTHENTICATION');
    expect(templateCategoryToMeta('Marketing')).toBe('MARKETING');
  });
});

describe('buildPricingAnalyticsFields', () => {
  it('builds the documented fields expansion', () => {
    const fields = buildPricingAnalyticsFields({
      start: 100,
      end: 200,
      granularity: 'HALF_HOUR',
      pricingCategories: ['UTILITY'],
    });
    expect(fields).toContain('pricing_analytics.start(100)');
    expect(fields).toContain('end(200)');
    expect(fields).toContain('granularity(HALF_HOUR)');
    expect(fields).toContain('metric_types(["COST","VOLUME"])');
    expect(fields).toContain('pricing_categories(["UTILITY"])');
  });
});

describe('sumPricingDataPoints', () => {
  it('sums cost and volume', () => {
    const summed = sumPricingDataPoints([
      { cost: 0.115, volume: 1 },
      { cost: 0.23, volume: 2 },
      { volume: 1 },
    ]);
    expect(summed.totalCost).toBeCloseTo(0.345, 10);
    expect(summed.totalVolume).toBe(4);
  });
});

describe('allocateMetaCostToCampaign', () => {
  it('returns 0 when nothing was delivered', () => {
    expect(
      allocateMetaCostToCampaign({
        metaCost: 1796,
        metaVolume: 500,
        campaignDelivered: 0,
      })
    ).toEqual({ cost: 0, volume: 0, unitCost: null });
  });

  it('allocates Meta cost by delivered share of Meta volume', () => {
    const out = allocateMetaCostToCampaign({
      metaCost: 1000,
      metaVolume: 500,
      campaignDelivered: 325,
    });
    expect(out.volume).toBe(325);
    expect(out.unitCost).toBeCloseTo(2, 10);
    expect(out.cost).toBeCloseTo(650, 10);
  });

  it('does not allocate more volume than Meta reported', () => {
    const out = allocateMetaCostToCampaign({
      metaCost: 100,
      metaVolume: 10,
      campaignDelivered: 50,
    });
    expect(out.volume).toBe(10);
    expect(out.cost).toBeCloseTo(100, 10);
  });
});

describe('broadcastPricingWindow', () => {
  it('pads the broadcast window and stays at/before now', () => {
    const now = new Date('2026-10-30T12:00:00.000Z');
    const { start, end } = broadcastPricingWindow({
      createdAt: '2026-10-30T10:00:00.000Z',
      updatedAt: '2026-10-30T10:30:00.000Z',
      now,
    });
    expect(end).toBeGreaterThan(start);
    expect(end).toBeLessThanOrEqual(Math.floor(now.getTime() / 1000) + 60);
  });
});

describe('fetchWabaPricingAnalytics', () => {
  it('parses Meta pricing_analytics field response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          pricing_analytics: {
            data: [
              {
                data_points: [
                  {
                    pricing_category: 'UTILITY',
                    volume: 2,
                    cost: 0.23,
                  },
                ],
              },
            ],
          },
        }),
      })
    );

    const result = await fetchWabaPricingAnalytics({
      wabaId: 'waba-1',
      accessToken: 'tok',
      start: 1,
      end: 2,
    });
    expect(result.totalCost).toBeCloseTo(0.23);
    expect(result.totalVolume).toBe(2);
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      expect.stringContaining('/waba-1?fields='),
      expect.objectContaining({
        headers: { Authorization: 'Bearer tok' },
      })
    );
  });

  it('throws MetaApiError on Graph failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({
          error: { message: 'Cost not available', code: 100 },
        }),
      })
    );

    await expect(
      fetchWabaPricingAnalytics({
        wabaId: 'waba-1',
        accessToken: 'tok',
        start: 1,
        end: 2,
      })
    ).rejects.toMatchObject({ message: 'Cost not available', httpStatus: 400 });
  });
});
