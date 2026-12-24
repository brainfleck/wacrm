// Parses a recipient's `error_message` ("[131049] …" or "(#131030) …") into a reason and next action.
// Codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes

export type RecipientErrorReason =
  | 'optedOut'
  | 'ecosystemLimit'
  | 'undeliverable'
  | 'notInAllowedList'
  | 'reengagementWindow'
  | 'mediaDownload'
  | 'template'
  | 'rateLimit'
  | 'payment'
  | 'invalidPhone'
  | 'unknown';

// doNotRetry: can't succeed; retryLater: usually temporary; fixThenRetry: fix the cause first.
export type RecipientErrorAction = 'doNotRetry' | 'retryLater' | 'fixThenRetry';

export interface ParsedRecipientError {
  /** Meta error code when one was found, else null. */
  code: number | null;
  /** Meta's title (text after the code, before ": details"). */
  title: string;
  /** Meta's `error_data.details`, when the webhook supplied it. */
  details: string | null;
  reason: RecipientErrorReason;
  action: RecipientErrorAction;
  /** The stored message, untouched. */
  raw: string;
}

const WEBHOOK_SHAPE = /^\s*\[(\d+)\]\s*([\s\S]*)$/;
const GRAPH_SHAPE = /\(#(\d+)\)\s*([\s\S]*)/;

const REASON_BY_CODE: Record<number, RecipientErrorReason> = {
  131050: 'optedOut',
  131049: 'ecosystemLimit',
  131026: 'undeliverable',
  131030: 'notInAllowedList',
  131047: 'reengagementWindow',
  131052: 'mediaDownload',
  131053: 'mediaDownload',
  130429: 'rateLimit',
  131056: 'rateLimit',
  131048: 'rateLimit',
  131042: 'payment',
};

const ACTION_BY_REASON: Record<RecipientErrorReason, RecipientErrorAction> = {
  optedOut: 'doNotRetry',
  ecosystemLimit: 'retryLater',
  undeliverable: 'doNotRetry',
  notInAllowedList: 'fixThenRetry',
  reengagementWindow: 'fixThenRetry',
  mediaDownload: 'fixThenRetry',
  template: 'fixThenRetry',
  rateLimit: 'retryLater',
  payment: 'fixThenRetry',
  invalidPhone: 'fixThenRetry',
  unknown: 'retryLater',
};

function reasonFor(code: number | null, text: string): RecipientErrorReason {
  if (code !== null) {
    if (REASON_BY_CODE[code]) return REASON_BY_CODE[code];
    if (code >= 132000 && code < 133000) return 'template';
  }
  if (/invalid phone|phone number format|no phone/i.test(text)) {
    return 'invalidPhone';
  }
  return 'unknown';
}

function splitTitle(rest: string): { title: string; details: string | null } {
  // Split on the first ": " only; details often contain colons.
  const idx = rest.indexOf(': ');
  if (idx === -1) return { title: rest.trim(), details: null };
  const title = rest.slice(0, idx).trim();
  const details = rest.slice(idx + 2).trim();
  return { title, details: details || null };
}

export function parseRecipientError(
  raw: string | null | undefined
): ParsedRecipientError | null {
  if (!raw || !raw.trim()) return null;

  let code: number | null = null;
  let title = raw.trim();
  let details: string | null = null;

  const webhook = WEBHOOK_SHAPE.exec(raw);
  if (webhook) {
    code = Number(webhook[1]);
    ({ title, details } = splitTitle(webhook[2]));
  } else {
    const graph = GRAPH_SHAPE.exec(raw);
    if (graph) {
      code = Number(graph[1]);
      title = graph[2].trim() || title;
    }
  }

  const reason = reasonFor(code, raw);
  return {
    code,
    title,
    details,
    reason,
    action: ACTION_BY_REASON[reason],
    raw,
  };
}
