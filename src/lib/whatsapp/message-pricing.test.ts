import { describe, expect, it } from 'vitest';

import {
  estimateBroadcastSpend,
  estimateBroadcastSpendFromCounts,
  formatInr,
  marketForPhone,
  normalizeTemplateCategory,
  rateFor,
} from './message-pricing';

describe('normalizeTemplateCategory', () => {
  it('maps known categories and defaults to Marketing', () => {
    expect(normalizeTemplateCategory('Utility')).toBe('Utility');
    expect(normalizeTemplateCategory('authentication')).toBe('Authentication');
    expect(normalizeTemplateCategory('weird')).toBe('Marketing');
  });
});

describe('marketForPhone', () => {
  it('picks markets by calling-code prefix', () => {
    expect(marketForPhone('+919727371118')).toBe('india');
    expect(marketForPhone('14155550123')).toBe('north_america');
    expect(marketForPhone('+447700900123')).toBe('united_kingdom');
    expect(marketForPhone('+971501234567')).toBe('uae');
    expect(marketForPhone(null)).toBe('india');
  });
});

describe('estimateBroadcastSpend', () => {
  it('charges only delivered (and later) recipients', () => {
    const spend = estimateBroadcastSpend('Marketing', [
      { status: 'failed', phone: '+919727371118' },
      { status: 'sent', phone: '+917046299866' },
      { status: 'delivered', phone: '+919876543210' },
      { status: 'read', phone: '+919811122233', delivered_at: '2026-10-30T12:00:00Z' },
    ]);

    const unit = rateFor('Marketing', 'india');
    expect(spend.billableCount).toBe(2);
    expect(spend.pendingDeliveryCount).toBe(1);
    expect(spend.failedCount).toBe(1);
    expect(spend.chargedInr).toBeCloseTo(2 * unit, 6);
    expect(spend.pendingInr).toBeCloseTo(unit, 6);
  });

  it('uses country-specific rates when prefixes differ', () => {
    const spend = estimateBroadcastSpend('Utility', [
      { status: 'delivered', phone: '+919876543210' },
      { status: 'delivered', phone: '+14155550123' },
    ]);
    expect(spend.chargedInr).toBeCloseTo(
      rateFor('Utility', 'india') + rateFor('Utility', 'north_america'),
      6
    );
  });
});

describe('estimateBroadcastSpendFromCounts', () => {
  it('does not double-count delivered/read/replied', () => {
    const spend = estimateBroadcastSpendFromCounts('Marketing', {
      delivered: 10,
      read: 4,
      replied: 1,
      sent: 12,
      failed: 3,
    });
    expect(spend.billableCount).toBe(10);
    expect(spend.pendingDeliveryCount).toBe(2);
    expect(spend.failedCount).toBe(3);
  });
});

describe('formatInr', () => {
  it('formats rupees for the UI', () => {
    expect(formatInr(0.7846)).toMatch(/₹/);
    expect(formatInr(0)).toMatch(/0/);
  });
});
