// ============================================================
// GET /api/whatsapp/broadcast/[id]/spend
//
// Charge from Meta `pricing_analytics` only. Meta has no broadcast id,
// so we take Meta COST ÷ Meta VOLUME for the campaign window, then ×
// this campaign's delivered count. Failed / not delivered → ₹0.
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
import {
  allocateMetaCostToCampaign,
  broadcastPricingWindow,
  fetchWabaPricingAnalytics,
  templateCategoryToMeta,
} from '@/lib/whatsapp/pricing-analytics';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

const BILLABLE = new Set(['delivered', 'read', 'replied']);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, accountId, userId } = await getCurrentAccount();

    const limit = checkRateLimit(
      `broadcast-spend:${userId}`,
      RATE_LIMITS.whatsappHealth
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;

    const { data: broadcast, error: bcError } = await supabase
      .from('broadcasts')
      .select(
        'id, account_id, template_name, template_language, created_at, updated_at, delivered_count, read_count, replied_count'
      )
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();

    if (bcError) {
      console.error('[broadcast-spend] load failed:', bcError.message);
      return NextResponse.json(
        { error: t('broadcast.spendLoadFailed') },
        { status: 500 }
      );
    }
    if (!broadcast) {
      return NextResponse.json(
        { error: t('broadcast.notFound') },
        { status: 404 }
      );
    }

    let templateCategory: string | null = null;
    const { data: templateExact } = await supabase
      .from('message_templates')
      .select('category')
      .eq('account_id', accountId)
      .eq('name', broadcast.template_name)
      .eq('language', broadcast.template_language)
      .maybeSingle();
    if (templateExact?.category) {
      templateCategory = templateExact.category;
    } else {
      const { data: templateAny } = await supabase
        .from('message_templates')
        .select('category')
        .eq('account_id', accountId)
        .eq('name', broadcast.template_name)
        .limit(1)
        .maybeSingle();
      templateCategory = templateAny?.category ?? null;
    }

    const pricingCategory = templateCategoryToMeta(templateCategory);

    const { data: rows } = await supabase
      .from('broadcast_recipients')
      .select('status, delivered_at')
      .eq('broadcast_id', id);

    const campaignDelivered = (rows ?? []).filter(
      (r) =>
        Boolean(r.delivered_at) || BILLABLE.has(String(r.status ?? ''))
    ).length;

    const failedCount = (rows ?? []).filter(
      (r) => String(r.status) === 'failed'
    ).length;

    if (campaignDelivered <= 0) {
      return NextResponse.json({
        source: 'meta',
        cost: 0,
        volume: 0,
        pricing_category: pricingCategory,
        template_category: templateCategory,
        delivered: 0,
        failed: failedCount,
        code: 'nothing_delivered',
      });
    }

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

    const { start, end } = broadcastPricingWindow({
      createdAt: broadcast.created_at,
      updatedAt: broadcast.updated_at,
    });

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
        granularity: 'HALF_HOUR',
        pricingCategories: [pricingCategory],
        phoneNumbers,
      });

      const allocated = allocateMetaCostToCampaign({
        metaCost: analytics.totalCost,
        metaVolume: analytics.totalVolume,
        campaignDelivered,
      });

      return NextResponse.json({
        source: 'meta',
        cost: allocated.cost,
        volume: allocated.volume,
        unit_cost: allocated.unitCost,
        pricing_category: pricingCategory,
        template_category: templateCategory,
        delivered: campaignDelivered,
        failed: failedCount,
        meta_cost: analytics.totalCost,
        meta_volume: analytics.totalVolume,
        window: { start, end },
      });
    } catch (err) {
      if (err instanceof MetaApiError) {
        console.error(
          '[broadcast-spend] Meta error:',
          err.message,
          err.fbtraceId
        );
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
            details: err.details,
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
