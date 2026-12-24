'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { AlertCircle, Copy, Info } from 'lucide-react';
import { toast } from 'sonner';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { getRecipientStatus } from '@/lib/broadcast-status';
import { parseRecipientError } from '@/lib/whatsapp/broadcast-recipient-error';
import type { BroadcastRecipient } from '@/types';

interface RecipientDetailDialogProps {
  recipient: BroadcastRecipient | null;
  templateName: string;
  templateLanguage: string;
  onClose: () => void;
}

const ACTION_CLASSES = {
  doNotRetry: 'border-red-500/30 bg-red-500/10 text-red-400',
  retryLater: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
  fixThenRetry: 'border-blue-500/30 bg-blue-500/10 text-blue-400',
} as const;

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
      {children}
    </h3>
  );
}

export function RecipientDetailDialog({
  recipient,
  templateName,
  templateLanguage,
  onClose,
}: RecipientDetailDialogProps) {
  const t = useTranslations('Broadcasts.detail.recipientDialog');
  const tStatus = useTranslations('Broadcasts.status');
  const format = useFormatter();

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  const when = (iso?: string | null) =>
    iso
      ? format.dateTime(new Date(iso), {
          dateStyle: 'medium',
          timeStyle: 'medium',
        })
      : null;

  const r = recipient;
  const parsed = r ? parseRecipientError(r.error_message) : null;
  const status = r ? getRecipientStatus(r.status) : null;
  const params = Array.isArray(r?.template_params) ? r.template_params : [];

  // Read/replied without a delivered time: delivered, but the receipt wasn't recorded.
  const deliveredReceiptMissing =
    !!r &&
    !r.delivered_at &&
    (r.status === 'read' || r.status === 'replied' || !!r.read_at);
  const stuckAtSent = r?.status === 'sent';

  const timeline = r
    ? [
        { key: 'queued', at: r.created_at },
        { key: 'sent', at: r.sent_at },
        { key: 'delivered', at: r.delivered_at },
        { key: 'read', at: r.read_at },
        { key: 'replied', at: r.replied_at },
      ]
    : [];

  return (
    <Dialog open={r !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="border-border bg-popover text-popover-foreground max-h-[85vh] overflow-y-auto sm:max-w-xl">
        {r && status && (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-center gap-2 pr-8">
                <DialogTitle className="text-base">
                  {r.contact?.name || t('unknownContact')}
                </DialogTitle>
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${status.classes}`}
                >
                  {tStatus(status.label)}
                </span>
              </div>
              <DialogDescription className="font-mono">
                {r.contact?.phone ?? '-'}
                {r.contact?.email ? ` · ${r.contact.email}` : ''}
              </DialogDescription>
            </DialogHeader>

            {/* Error */}
            {parsed && (
              <section className="space-y-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-foreground font-medium">
                        {t(`reasons.${parsed.reason}.title`)}
                      </p>
                      {parsed.code !== null && (
                        <span className="border-border text-muted-foreground rounded border px-1.5 py-0.5 font-mono text-[11px]">
                          {t('code', { code: parsed.code })}
                        </span>
                      )}
                    </div>
                    <p className="text-muted-foreground">
                      {t(`reasons.${parsed.reason}.explanation`)}
                    </p>
                  </div>
                </div>

                <div
                  className={`rounded-md border px-2.5 py-1.5 text-xs ${ACTION_CLASSES[parsed.action]}`}
                >
                  <span className="font-medium">
                    {t(`actions.${parsed.action}`)}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <SectionTitle>{t('metaMessage')}</SectionTitle>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground h-7 text-xs"
                      onClick={() => copy(parsed.raw)}
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {t('copy')}
                    </Button>
                  </div>
                  <p className="bg-muted/60 text-foreground rounded-md p-2.5 text-xs break-words whitespace-pre-wrap select-text">
                    {parsed.raw}
                  </p>
                </div>
              </section>
            )}

            {/* Timeline */}
            <section className="space-y-2">
              <SectionTitle>{t('timeline')}</SectionTitle>
              <ol className="space-y-1.5">
                {timeline.map((step) => {
                  const at = when(step.at);
                  return (
                    <li
                      key={step.key}
                      className="border-border flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 rounded-full ${at ? 'bg-primary' : 'bg-muted-foreground/30'}`}
                        />
                        <span
                          className={
                            at ? 'text-foreground' : 'text-muted-foreground'
                          }
                        >
                          {t(`steps.${step.key}`)}
                        </span>
                      </span>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {at ?? t('notRecorded')}
                      </span>
                    </li>
                  );
                })}
                {r.status === 'failed' && (
                  <li className="flex items-center justify-between gap-3 rounded-md border border-red-500/30 px-3 py-2">
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-red-400" />
                      <span className="text-red-400">{t('steps.failed')}</span>
                    </span>
                  </li>
                )}
              </ol>

              {deliveredReceiptMissing && (
                <p className="text-muted-foreground flex items-start gap-2 text-xs">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t('deliveredReceiptMissing')}
                </p>
              )}
              {stuckAtSent && (
                <p className="text-muted-foreground flex items-start gap-2 text-xs">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t('stuckAtSent')}
                </p>
              )}
            </section>

            {/* Message */}
            <section className="space-y-2">
              <SectionTitle>{t('message')}</SectionTitle>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
                <dt className="text-muted-foreground">{t('template')}</dt>
                <dd className="text-foreground break-all">
                  {templateName}{' '}
                  <span className="text-muted-foreground">
                    ({templateLanguage})
                  </span>
                </dd>
                {params.map((value, i) => (
                  <div key={i} className="contents">
                    <dt className="text-muted-foreground font-mono">{`{{${i + 1}}}`}</dt>
                    <dd className="text-foreground break-words">
                      {value || (
                        <span className="text-muted-foreground">
                          {t('emptyValue')}
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
                <dt className="text-muted-foreground">{t('messageId')}</dt>
                <dd className="flex min-w-0 items-center gap-1">
                  {r.whatsapp_message_id ? (
                    <>
                      <span className="text-foreground truncate font-mono">
                        {r.whatsapp_message_id}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('copy')}
                        onClick={() => copy(r.whatsapp_message_id!)}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  ) : (
                    <span className="text-muted-foreground">
                      {t('noMessageId')}
                    </span>
                  )}
                </dd>
              </dl>
            </section>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
