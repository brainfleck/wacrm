// ============================================================
// GET /api/whatsapp/spend/period?days=7
//
// Meta `pricing_analytics` COST + VOLUME for the dashboard range.
// Returned as Meta reports it (no local rate card).
// ============================================================

import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { decrypt } from '@/lib/whatsapp/encryption';
import { MetaApiError, verifyPhoneNumber } from '@/lib/whatsapp/meta-api';
import { fetchWabaPricingAnalytics } from '@/lib/whatsapp/pricing-analytics';
import { getT } from '@/lib/i18n/translate';
import {
  isOverviewRange,
  type OverviewRange,
} from '@/lib/dashboard/overview';

const t = getT('Api');

export async function GET(request: Request) {
  try {
    const { accountId, userId } = await getCurrentAccount();

    const limit = checkRateLimit(
      `spend-period:${userId}`,
      RATE_LIMITS.whatsappHealth
    );
    if (!limit.success) return rateLimitResponse(limit);

    const url = new URL(request.url);
    const rawDays = Number(url.searchParams.get('days') ?? '7');
    const days: OverviewRange = isOverviewRange(rawDays) ? rawDays : 7;

    // access_token is server-only since migration 074, so read it with the service role.
    const { data: config } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('waba_id, access_token, phone_number_id, status')
      .eq('account_id', accountId)
      .maybeSingle();

    if (!config?.waba_id || !config.access_token || config.status !== 'connected') {
      return NextResponse.json(
        {
          error: t('broadcast.spendWhatsappNotConfigured'),
          code: 'whatsapp_not_configured',
        },
        { status: 400 }
      );
    }

    let accessToken: string;
    try {
      accessToken = decrypt(config.access_token);
    } catch {
      return NextResponse.json(
        {
          error: t('broadcast.spendTokenExpired'),
          code: 'token_undecryptable',
        },
        { status: 400 }
      );
    }

    const end = Math.floor(Date.now() / 1000);
    const start = end - days * 24 * 60 * 60;

    let phoneNumbers: string[] | undefined;
    try {
      const phone = await verifyPhoneNumber({
        phoneNumberId: config.phone_number_id,
        accessToken,
      });
      const digits = (phone.display_phone_number ?? '').replace(/\D/g, '');
      if (digits) phoneNumbers = [digits];
    } catch {
      // optional
    }

    try {
      const analytics = await fetchWabaPricingAnalytics({
        wabaId: config.waba_id,
        accessToken,
        start,
        end,
        granularity: days <= 7 ? 'DAILY' : 'DAILY',
        phoneNumbers,
      });

      return NextResponse.json({
        source: 'meta',
        cost: analytics.totalCost,
        volume: analytics.totalVolume,
        days,
        window: { start, end },
      });
    } catch (err) {
      if (err instanceof MetaApiError) {
        console.error('[spend-period] Meta error:', err.message, err.fbtraceId);
        const tokenExpired =
          err.code === 190 ||
          /session has expired|access token/i.test(err.message);
        return NextResponse.json(
          {
            error: tokenExpired
              ? t('broadcast.spendTokenExpired')
              : err.message,
            code: tokenExpired ? 'token_expired' : 'meta_pricing_unavailable',
            meta_code: err.code,
          },
          {
            status:
              err.httpStatus >= 400 && err.httpStatus < 600
                ? err.httpStatus
                : 502,
          }
        );
      }
      throw err;
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
