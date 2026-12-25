'use client'

import { useEffect, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'

import { formatCurrency } from '@/lib/currency'
import {
  compare,
  ratio,
  seriesValues,
  type DashboardOverview,
} from '@/lib/dashboard/overview'
import { formatInr } from '@/lib/whatsapp/message-pricing'
import { KpiTile, KpiTileSkeleton, TargetBar } from './kpi-tile'
import { Sparkline } from './sparkline'
import { useFormatDuration } from './use-format-duration'

type PeriodSpend =
  | { status: 'loading' }
  | { status: 'ready'; cost: number; volume: number }
  | { status: 'error' }

export function KpiRow({
  data,
  currency,
}: {
  data: DashboardOverview | null
  currency: string
}) {
  const t = useTranslations('Dashboard.overview.kpi')
  const format = useFormatter()
  const formatDuration = useFormatDuration()
  const [periodSpend, setPeriodSpend] = useState<PeriodSpend>({ status: 'loading' })

  useEffect(() => {
    if (!data) {
      // Reset to loading when the period changes, before the fetch below.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPeriodSpend({ status: 'loading' })
      return
    }
    let cancelled = false
    setPeriodSpend({ status: 'loading' })
    fetch(`/api/whatsapp/spend/period?days=${data.days}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as {
          cost?: number
          volume?: number
          source?: string
        }
        if (cancelled) return
        if (res.ok && body.source === 'meta' && typeof body.cost === 'number') {
          setPeriodSpend({
            status: 'ready',
            cost: body.cost,
            volume: typeof body.volume === 'number' ? body.volume : 0,
          })
          return
        }
        setPeriodSpend({ status: 'error' })
      })
      .catch(() => {
        if (!cancelled) setPeriodSpend({ status: 'error' })
      })
    return () => {
      cancelled = true
    }
  }, [data?.days, data?.periodStart])

  if (!data) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <KpiTileSkeleton key={i} />
        ))}
      </div>
    )
  }

  const { kpis, replies, volume } = data
  const comparisonLabel = t(`vsPrevious.${data.days}`)
  const readRate = ratio(kpis.broadcastRead, kpis.broadcastDelivered)
  const readRatePrevious = ratio(
    kpis.broadcastReadPrevious,
    kpis.broadcastDeliveredPrevious,
  )
  const percent = (v: number) =>
    format.number(v, { style: 'percent', maximumFractionDigits: 0 })

  const spendValue =
    periodSpend.status === 'loading'
      ? t('none')
      : periodSpend.status === 'ready'
        ? formatInr(periodSpend.cost)
        : t('broadcastSpendUnavailable')

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
      <KpiTile
        title={t('newConversations')}
        info={t('newConversationsInfo')}
        value={format.number(kpis.newConversations)}
        change={compare(kpis.newConversations, kpis.newConversationsPrevious)}
        comparisonLabel={comparisonLabel}
        footer={<Sparkline values={seriesValues(volume.series, 'newConversations')} />}
      />
      <KpiTile
        title={t('medianReply')}
        info={t('medianReplyInfo')}
        value={replies.medianHuman == null ? t('none') : formatDuration(replies.medianHuman)}
        change={compare(replies.medianHuman, replies.medianHumanPrevious, true)}
        comparisonLabel={comparisonLabel}
        footer={<TargetBar value={replies.medianHuman} target={data.replyTargetMinutes} />}
      />
      <KpiTile
        title={t('resolved')}
        info={t('resolvedInfo')}
        value={format.number(kpis.resolved)}
        change={compare(kpis.resolved, kpis.resolvedPrevious)}
        comparisonLabel={comparisonLabel}
        footer={<Sparkline values={seriesValues(volume.series, 'resolved')} />}
      />
      <KpiTile
        title={t('dealsWon')}
        info={t('dealsWonInfo')}
        value={format.number(kpis.dealsWon)}
        unit={formatCurrency(kpis.dealsWonValue, currency)}
        change={compare(kpis.dealsWon, kpis.dealsWonPrevious)}
        comparisonLabel={comparisonLabel}
        footer={<Sparkline values={seriesValues(volume.series, 'dealsWon')} />}
      />
      <KpiTile
        title={t('readRate')}
        info={t('readRateInfo')}
        value={readRate == null ? t('none') : percent(readRate)}
        change={compare(readRate, readRatePrevious)}
        comparisonLabel={comparisonLabel}
        footer={
          <p className="pt-3 text-xs text-muted-foreground tabular-nums">
            {kpis.broadcastDelivered
              ? t('readOfDelivered', {
                  read: format.number(kpis.broadcastRead),
                  delivered: format.number(kpis.broadcastDelivered),
                })
              : t('noBroadcasts')}
          </p>
        }
      />
      <KpiTile
        title={t('broadcastTotal')}
        info={t('broadcastTotalInfo')}
        value={spendValue}
        unit={
          periodSpend.status === 'ready' ? t('broadcastTotalMeta') : undefined
        }
        change={compare(
          periodSpend.status === 'ready' ? periodSpend.cost : null,
          null,
        )}
        comparisonLabel={comparisonLabel}
        footer={
          <p className="pt-3 text-xs text-muted-foreground">
            {periodSpend.status === 'ready'
              ? t('broadcastTotals', {
                  count: format.number(kpis.broadcastCount),
                  volume: format.number(periodSpend.volume),
                  sent: format.number(kpis.broadcastSent),
                })
              : periodSpend.status === 'loading'
                ? t('none')
                : t('broadcastSpendUnavailable')}
          </p>
        }
      />
    </div>
  )
}
