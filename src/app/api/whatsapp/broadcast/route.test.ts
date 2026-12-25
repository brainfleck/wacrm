import { beforeEach, describe, expect, it, vi } from 'vitest';

// The route must stamp each outcome on its recipient row as soon as Meta answers.

const h = vi.hoisted(() => ({
  updates: [] as {
    patch: Record<string, unknown>;
    filters: Record<string, unknown>;
  }[],
  replays: [] as { accountId: string; wamid: string }[],
  sendResults: [] as Array<{ messageId: string } | Error>,
}));

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      body,
      status: init?.status ?? 200,
    }),
  },
}));

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'agent',
    supabase: {
      from: (table: string) => {
        expect(table).toBe('broadcast_recipients');
        return {
          update: (patch: Record<string, unknown>) => {
            const filters: Record<string, unknown> = {};
            const chain = {
              eq: (col: string, val: unknown) => {
                filters[col] = val;
                if ('id' in filters && 'status' in filters) {
                  h.updates.push({ patch, filters });
                  return Promise.resolve({ error: null });
                }
                return chain;
              },
            };
            return chain;
          },
        };
      },
    },
  }),
  toErrorResponse: (e: unknown) => ({
    body: { error: String(e) },
    status: 500,
  }),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: () => ({ status: 429 }),
  RATE_LIMITS: { broadcast: {} },
}));

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: () => 'token' }));

vi.mock('@/lib/whatsapp/template-body', () => ({
  resolveTemplateRow: async () => ({
    row: null,
    language: 'en_US',
    malformed: false,
  }),
}));

vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: async () => {
    const next = h.sendResults.shift();
    if (next instanceof Error) throw next;
    return next;
  },
}));

// The WhatsApp config (with its token) is read with the service-role client.
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      expect(table).toBe('whatsapp_config');
      const chain = {
        select: () => chain,
        eq: () => chain,
        single: async () => ({
          data: { access_token: 'enc', phone_number_id: 'pn-1' },
          error: null,
        }),
      };
      return chain;
    },
  }),
}));

vi.mock('@/lib/whatsapp/broadcast-recipient-webhook', () => ({
  replayParkedBroadcastStatuses: async (
    _db: unknown,
    accountId: string,
    wamid: string
  ) => {
    h.replays.push({ accountId, wamid });
    return 0;
  },
}));

import { POST } from './route';

function req(body: unknown) {
  return new Request('http://localhost/api/whatsapp/broadcast', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

type Result = {
  recipient_id?: string;
  status: string;
  recorded?: boolean;
  whatsapp_message_id?: string;
};

beforeEach(() => {
  h.updates = [];
  h.replays = [];
  h.sendResults = [];
});

describe('POST /api/whatsapp/broadcast — recording outcomes', () => {
  it('stamps a successful send on its row and replays parked statuses', async () => {
    h.sendResults = [{ messageId: 'wamid.A' }];

    const res = (await POST(
      req({
        template_name: 'promo',
        recipients: [
          { recipient_id: 'r1', phone: '+919000000001', params: [] },
        ],
      })
    )) as unknown as { body: { results: Result[] } };

    expect(h.updates).toHaveLength(1);
    expect(h.updates[0].filters).toEqual({ id: 'r1', status: 'pending' });
    expect(h.updates[0].patch).toMatchObject({
      status: 'sent',
      whatsapp_message_id: 'wamid.A',
    });
    expect(h.replays).toEqual([{ accountId: 'acc-1', wamid: 'wamid.A' }]);
    expect(res.body.results[0]).toMatchObject({
      recipient_id: 'r1',
      status: 'sent',
      recorded: true,
    });
  });

  it('stamps a Meta rejection as failed with its reason', async () => {
    h.sendResults = [new Error('(#132001) Template name does not exist')];

    const res = (await POST(
      req({
        template_name: 'promo',
        recipients: [{ recipient_id: 'r1', phone: '+919000000001' }],
      })
    )) as unknown as { body: { results: Result[] } };

    expect(h.updates[0].filters).toEqual({ id: 'r1', status: 'pending' });
    expect(h.updates[0].patch).toEqual({
      status: 'failed',
      error_message: '(#132001) Template name does not exist',
    });
    expect(h.replays).toHaveLength(0);
    expect(res.body.results[0]).toMatchObject({
      status: 'failed',
      recorded: true,
    });
  });

  it('records nothing for callers that send no recipient_id', async () => {
    h.sendResults = [{ messageId: 'wamid.B' }];

    const res = (await POST(
      req({ template_name: 'promo', phone_numbers: ['+919000000002'] })
    )) as unknown as { body: { results: Result[] } };

    expect(h.updates).toHaveLength(0);
    expect(h.replays).toHaveLength(0);
    expect(res.body.results[0]).toMatchObject({
      status: 'sent',
      whatsapp_message_id: 'wamid.B',
      recorded: false,
    });
  });
});
