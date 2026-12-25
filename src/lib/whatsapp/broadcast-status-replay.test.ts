import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { replayParkedBroadcastStatuses } from './broadcast-recipient-webhook';

interface Recipient {
  id: string;
  status: string;
  whatsapp_message_id: string | null;
  account_id?: string;
  delivered_at?: string | null;
  read_at?: string | null;
  error_message?: string | null;
}

interface Parked {
  account_id: string;
  wamid: string;
  status: string;
  error_code: number | null;
  error_title: string | null;
  error_details: string | null;
  status_at: string | null;
}

// In-memory fake of the two tables the replay reads and writes.
function makeDb(recipients: Recipient[], parked: Parked[]) {
  const db = {
    from(table: string) {
      if (table === 'pending_message_statuses') {
        return {
          select: () => {
            const f: Record<string, unknown> = {};
            const chain = {
              eq(col: string, val: unknown) {
                f[col] = val;
                if ('account_id' in f && 'wamid' in f) {
                  return Promise.resolve({
                    data: parked.filter(
                      (p) =>
                        p.account_id === f.account_id && p.wamid === f.wamid
                    ),
                    error: null,
                  });
                }
                return chain;
              },
            };
            return chain;
          },
          delete: () => {
            const f: Record<string, unknown> = {};
            const chain = {
              eq(col: string, val: unknown) {
                f[col] = val;
                if ('account_id' in f && 'wamid' in f) {
                  for (let i = parked.length - 1; i >= 0; i--) {
                    if (
                      parked[i].account_id === f.account_id &&
                      parked[i].wamid === f.wamid
                    ) {
                      parked.splice(i, 1);
                    }
                  }
                  return Promise.resolve({ error: null });
                }
                return chain;
              },
            };
            return chain;
          },
        };
      }

      expect(table).toBe('broadcast_recipients');
      return {
        // Lookup scoped to the account: .eq(wamid).eq(broadcasts.account_id)[.limit(n)]
        select: () => {
          const f: Record<string, unknown> = {};
          const rows = () =>
            recipients
              .filter(
                (r) =>
                  r.whatsapp_message_id === f.whatsapp_message_id &&
                  (r.account_id ?? 'acc') === f['broadcasts.account_id']
              )
              .map((r) => ({ id: r.id }));
          const chain = {
            eq(col: string, val: unknown) {
              f[col] = val;
              return chain;
            },
            limit: (n: number) =>
              Promise.resolve({ data: rows().slice(0, n), error: null }),
            then: (
              resolve: (v: { data: { id: string }[]; error: null }) => unknown
            ) => resolve({ data: rows(), error: null }),
          };
          return chain;
        },
        update: (patch: Record<string, unknown>) => {
          let ids: string[] = [];
          const chain = {
            in(col: string, vals: string[]) {
              if (col === 'id') {
                ids = vals;
                return chain;
              }
              return {
                select: () => {
                  const hit = recipients.filter(
                    (r) => ids.includes(r.id) && vals.includes(r.status)
                  );
                  for (const r of hit) Object.assign(r, patch);
                  return Promise.resolve({
                    data: hit.map((r) => ({ id: r.id })),
                    error: null,
                  });
                },
              };
            },
          };
          return chain;
        },
      };
    },
  } as unknown as SupabaseClient;
  return db;
}

const park = (
  status: string,
  at: string,
  extra: Partial<Parked> = {}
): Parked => ({
  account_id: 'acc',
  wamid: 'wamid.1',
  status,
  error_code: null,
  error_title: null,
  error_details: null,
  status_at: at,
  ...extra,
});

describe('replayParkedBroadcastStatuses', () => {
  it('applies an early "delivered" once the row carries the wamid', async () => {
    const recipients: Recipient[] = [
      { id: 'r1', status: 'sent', whatsapp_message_id: 'wamid.1' },
    ];
    const parked = [park('delivered', '2026-12-17T11:24:23.000Z')];

    const applied = await replayParkedBroadcastStatuses(
      makeDb(recipients, parked),
      'acc',
      'wamid.1'
    );

    expect(applied).toBe(1);
    expect(recipients[0].status).toBe('delivered');
    expect(recipients[0].delivered_at).toBe('2026-12-17T11:24:23.000Z');
    expect(parked).toHaveLength(0);
  });

  it('replays delivered before read so both timestamps survive', async () => {
    const recipients: Recipient[] = [
      { id: 'r1', status: 'sent', whatsapp_message_id: 'wamid.1' },
    ];
    // Stored out of order on purpose.
    const parked = [
      park('read', '2026-12-17T11:30:00.000Z'),
      park('delivered', '2026-12-17T11:24:23.000Z'),
    ];

    await replayParkedBroadcastStatuses(
      makeDb(recipients, parked),
      'acc',
      'wamid.1'
    );

    expect(recipients[0].status).toBe('read');
    expect(recipients[0].delivered_at).toBe('2026-12-17T11:24:23.000Z');
    expect(recipients[0].read_at).toBe('2026-12-17T11:30:00.000Z');
  });

  it('keeps events parked while no row has the wamid yet', async () => {
    const recipients: Recipient[] = [
      { id: 'r1', status: 'pending', whatsapp_message_id: null },
    ];
    const parked = [park('delivered', '2026-12-17T11:24:23.000Z')];

    const applied = await replayParkedBroadcastStatuses(
      makeDb(recipients, parked),
      'acc',
      'wamid.1'
    );

    expect(applied).toBe(0);
    expect(parked).toHaveLength(1); // left for the sender's replay
    expect(recipients[0].status).toBe('pending');
  });

  it('carries a parked failure reason onto the row', async () => {
    const recipients: Recipient[] = [
      { id: 'r1', status: 'sent', whatsapp_message_id: 'wamid.1' },
    ];
    const parked = [
      park('failed', '2026-12-17T11:25:00.000Z', {
        error_code: 131026,
        error_title: 'Message undeliverable',
        error_details: 'Message Undeliverable.',
      }),
    ];

    await replayParkedBroadcastStatuses(
      makeDb(recipients, parked),
      'acc',
      'wamid.1'
    );

    expect(recipients[0].status).toBe('failed');
    expect(recipients[0].error_message).toBe(
      '[131026] Message undeliverable: Message Undeliverable.'
    );
  });

  it('is harmless to run twice (sender and webhook both replay)', async () => {
    const recipients: Recipient[] = [
      { id: 'r1', status: 'sent', whatsapp_message_id: 'wamid.1' },
    ];
    const parked = [park('delivered', '2026-12-17T11:24:23.000Z')];
    const db = makeDb(recipients, parked);

    expect(await replayParkedBroadcastStatuses(db, 'acc', 'wamid.1')).toBe(1);
    expect(await replayParkedBroadcastStatuses(db, 'acc', 'wamid.1')).toBe(0);
    expect(recipients[0].status).toBe('delivered');
  });

  it('never rewinds a row that is already further along', async () => {
    const recipients: Recipient[] = [
      { id: 'r1', status: 'read', whatsapp_message_id: 'wamid.1' },
    ];
    const parked = [park('delivered', '2026-12-17T11:24:23.000Z')];

    const applied = await replayParkedBroadcastStatuses(
      makeDb(recipients, parked),
      'acc',
      'wamid.1'
    );

    expect(applied).toBe(0);
    expect(recipients[0].status).toBe('read');
  });

  it('only reads parked events of its own account', async () => {
    const recipients: Recipient[] = [
      { id: 'r1', status: 'sent', whatsapp_message_id: 'wamid.1' },
    ];
    const parked = [
      park('delivered', '2026-12-17T11:24:23.000Z', { account_id: 'other' }),
    ];

    expect(
      await replayParkedBroadcastStatuses(
        makeDb(recipients, parked),
        'acc',
        'wamid.1'
      )
    ).toBe(0);
    expect(recipients[0].status).toBe('sent');
  });
  it("never touches another account's recipient row", async () => {
    const recipients: Recipient[] = [
      {
        id: 'r1',
        status: 'sent',
        whatsapp_message_id: 'wamid.1',
        account_id: 'other',
      },
    ];
    const parked = [park('delivered', '2026-12-17T11:24:23.000Z')];

    expect(
      await replayParkedBroadcastStatuses(
        makeDb(recipients, parked),
        'acc',
        'wamid.1'
      )
    ).toBe(0);
    expect(recipients[0].status).toBe('sent');
    expect(parked).toHaveLength(1);
  });
});
