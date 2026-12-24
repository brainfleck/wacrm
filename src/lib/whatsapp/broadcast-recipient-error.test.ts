import { describe, expect, it } from 'vitest';

import { parseRecipientError } from './broadcast-recipient-error';

describe('parseRecipientError', () => {
  it('returns null for empty input', () => {
    expect(parseRecipientError(null)).toBeNull();
    expect(parseRecipientError(undefined)).toBeNull();
    expect(parseRecipientError('   ')).toBeNull();
  });

  it('parses the webhook shape with details', () => {
    const p = parseRecipientError(
      '[131049] This message was not delivered to maintain healthy ecosystem engagement.: Per-user marketing limit'
    )!;
    expect(p.code).toBe(131049);
    expect(p.title).toBe(
      'This message was not delivered to maintain healthy ecosystem engagement.'
    );
    expect(p.details).toBe('Per-user marketing limit');
    expect(p.reason).toBe('ecosystemLimit');
    expect(p.action).toBe('retryLater');
  });

  it('keeps colons inside details intact', () => {
    const p = parseRecipientError(
      '[131026] Message undeliverable: Message Undeliverable: x'
    )!;
    expect(p.title).toBe('Message undeliverable');
    expect(p.details).toBe('Message Undeliverable: x');
    expect(p.reason).toBe('undeliverable');
    expect(p.action).toBe('doNotRetry');
  });

  it('parses a webhook message without details', () => {
    const p = parseRecipientError(
      '[131050] Unable to deliver the message. This recipient has chosen to stop receiving marketing messages on WhatsApp from your business.'
    )!;
    expect(p.code).toBe(131050);
    expect(p.details).toBeNull();
    expect(p.reason).toBe('optedOut');
    expect(p.action).toBe('doNotRetry');
  });

  it('parses the send-time Graph shape', () => {
    const p = parseRecipientError(
      '(#131030) Recipient phone number not in allowed list'
    )!;
    expect(p.code).toBe(131030);
    expect(p.title).toBe('Recipient phone number not in allowed list');
    expect(p.reason).toBe('notInAllowedList');
    expect(p.action).toBe('fixThenRetry');
  });

  it('maps any 132xxx code to a template problem', () => {
    expect(
      parseRecipientError('(#132001) Template name does not exist')!.reason
    ).toBe('template');
    expect(parseRecipientError('[132015] Template is paused')!.reason).toBe(
      'template'
    );
  });

  it('recognises local invalid-phone text without a code', () => {
    const p = parseRecipientError('Invalid phone number format')!;
    expect(p.code).toBeNull();
    expect(p.reason).toBe('invalidPhone');
    expect(p.title).toBe('Invalid phone number format');
  });

  it('falls back to unknown for unrecognised text and codes', () => {
    expect(parseRecipientError('fetch failed')!.reason).toBe('unknown');
    expect(parseRecipientError('[999999] Something new')!.reason).toBe(
      'unknown'
    );
  });
});
