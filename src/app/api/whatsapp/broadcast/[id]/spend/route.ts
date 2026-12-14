// ============================================================
// GET /api/whatsapp/broadcast/[id]/spend
//
// Prefer Meta WABA `pricing_analytics` (COST + VOLUME) for the
// broadcast time window + template category. When Meta is unreachable
// (expired token, partner billing, etc.) fall back to a local rate-card
// estimate so the UI still shows a charge.
// ============================================================

import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { decrypt } from '@/lib/whatsapp/encryption';
import { MetaApiError, verifyPhoneNumber } from '@/lib/whatsapp/meta-api';
import { estimateBroadcastSpend } from '@/lib/whatsapp/message-pricing';
import {
  broadcastPricingWindow,
  fetchWabaPricingAnalytics,
  templateCategoryToMeta,
} from '@/lib/whatsapp/pricing-analytics';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

type SpendSource = 'meta' | 'estimate';

function estimateFromRecipients(
  supabase: Awaited<ReturnType<typeof getCurrentAccount>>['supabase'],
  broadcastId: string,
  templateCategory: string | null
) {
  return (async () => {
    const { data: rows } = await supabase
      .from('broadcast_recipients')
      .select('status, delivered_at, contact:contacts(phone)')
      .eq('broadcast_id', broadcastId);

    const spend = estimateBroadcastSpend(
      templateCategory,
      (rows ?? []).map((r) => {
        const contact = Array.isArray(r.contact) ? r.contact[0] : r.contact;
        return {
          status: r.status as string,
          delivered_at: r.delivered_at as string | null,
          phone: (contact as { phone?: string | null } | null)?.phone ?? null,
        };
      })
    );

    return {
      cost: spend.chargedInr + spend.pendingInr,
      volume: spend.billableCount + spend.pendingDeliveryCount,
      pricing_category: templateCategoryToMeta(templateCategory),
      template_category: templateCategory,
    };
  })();
}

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
        'id, account_id, template_name, template_language, created_at, updated_at'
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
    const local = await estimateFromRecipients(
      supabase,
      id,
      templateCategory
    );

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('waba_id, access_token, phone_number_id, status')
      .eq('account_id', accountId)
      .maybeSingle();

    if (!config?.waba_id || !config.access_token || config.status !== 'connected') {
      return NextResponse.json({
        source: 'estimate' satisfies SpendSource,
        ...local,
        code: 'whatsapp_not_configured',
        meta_error: t('broadcast.spendWhatsappNotConfigured'),
      });
    }

    let accessToken: string;
    try {
      accessToken = decrypt(config.access_token);
    } catch {
      return NextResponse.json({
        source: 'estimate' satisfies SpendSource,
        ...local,
        code: 'token_undecryptable',
        meta_error: t('broadcast.spendTokenExpired'),
      });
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
      // Phone filter optional.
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

      return NextResponse.json({
        source: 'meta' satisfies SpendSource,
        cost: analytics.totalCost,
        volume: analytics.totalVolume,
        pricing_category: pricingCategory,
        template_category: templateCategory,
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
        return NextResponse.json({
          source: 'estimate' satisfies SpendSource,
          ...local,
          code: tokenExpired ? 'token_expired' : 'meta_pricing_unavailable',
          meta_code: err.code,
          meta_error: tokenExpired
            ? t('broadcast.spendTokenExpired')
            : err.message,
          window: { start, end },
        });
      }
      throw err;
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
