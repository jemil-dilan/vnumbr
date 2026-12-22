import { expect, test } from '@playwright/test';
import {
  creditWallet,
  newApi,
  psql,
  registerVerifiedCustomer,
  type ApiClient,
} from '../support/helpers';

/**
 * NOT + SUP P1 cases from docs/MANUAL_TEST_PLAN.md §J/§K that are pure API
 * checks: NOT-01/02 notification list and read state, SUP-04 close ticket,
 * SUP-08 message bounds. Bell drawer, page rendering and copy stay manual.
 */

test.describe.serial('notifications and support', () => {
  let customer: { email: string; password: string };
  let api: ApiClient;

  test.beforeAll(async () => {
    customer = await registerVerifiedCustomer();
    api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
  });

  test.afterAll(async () => {
    await api?.dispose();
  });

  test('NOT-01/02 a top-up raises an unread notification that can be marked read', async () => {
    const unread = () => api.get('/notifications/unread-count');
    const before = Number((((await unread()).json()) as { unreadCount: number }).unreadCount);

    await creditWallet(api, 'EUR', '5');

    const list = await api.get('/notifications');
    expect(list.ok()).toBeTruthy();
    const { items } = (await list.json()) as {
      items: Array<{ id: string; kind: string; readAt: string | null }>;
    };
    const topUp = items.find((n) => n.kind === 'WALLET_TOP_UP');
    expect(topUp, 'the top-up must create a notification').toBeTruthy();
    expect(topUp!.readAt).toBeNull();

    const after = Number((((await unread()).json()) as { unreadCount: number }).unreadCount);
    expect(after).toBe(before + 1);

    const read = await api.post(`/notifications/${topUp!.id}/read`);
    expect(read.ok()).toBeTruthy();
    const afterRead = Number((((await unread()).json()) as { unreadCount: number }).unreadCount);
    expect(afterRead).toBe(after - 1);

    // Only this customer's events are listed.
    const other = await registerVerifiedCustomer();
    const otherApi = await newApi();
    await otherApi.post('/auth/login', { data: { email: other.email, password: other.password } });
    const otherList = (await (await otherApi.get('/notifications')).json()) as { items: Array<{ id: string }> };
    expect(otherList.items.find((n) => n.id === topUp!.id)).toBeUndefined();
    await otherApi.dispose();
  });

  test('NOT-02 mark-all-read clears the unread count', async () => {
    await creditWallet(api, 'EUR', '5');
    expect(
      Number((((await (await api.get('/notifications/unread-count')).json()) as { unreadCount: number }).unreadCount)),
    ).toBeGreaterThan(0);

    const readAll = await api.post('/notifications/read-all');
    expect(readAll.ok()).toBeTruthy();
    expect(
      Number((((await (await api.get('/notifications/unread-count')).json()) as { unreadCount: number }).unreadCount)),
    ).toBe(0);
  });

  test('SUP-04 a closed ticket refuses further replies and closes idempotently', async () => {
    const created = await api.post('/support', {
      data: {
        subject: 'Question de test e2e',
        message: 'Je souhaite fermer ce ticket après sa création.',
      },
    });
    expect(created.ok(), `create failed: ${created.status()} ${await created.text()}`).toBeTruthy();
    const ticketId = ((await created.json()) as { id: string }).id;

    const reply = await api.post(`/support/${ticketId}/reply`, { data: { message: 'Un complément avant fermeture.' } });
    expect(reply.ok()).toBeTruthy();

    const closed = await api.post(`/support/${ticketId}/close`);
    expect(closed.ok()).toBeTruthy();
    expect(((await closed.json()) as { status: string }).status).toBe('CLOSED');

    // Closing again is a no-op, not an error.
    const again = await api.post(`/support/${ticketId}/close`);
    expect(again.ok()).toBeTruthy();
    expect(((await again.json()) as { status: string }).status).toBe('CLOSED');

    const refused = await api.post(`/support/${ticketId}/reply`, { data: { message: 'Tentative après fermeture.' } });
    expect(refused.status()).toBe(409);
    expect(await refused.text()).toContain('Ce ticket est fermé');

    expect(
      psql(`select status from "SupportTicket" where id = '${ticketId}'`),
    ).toBe('CLOSED');
  });

  test('SUP-08 message bounds are enforced with explicit messages', async () => {
    for (const payload of [
      { subject: 'x', message: 'Un message valide suffisamment long pour passer.' }, // subject too short
      { subject: 'x'.repeat(10_001), message: 'Un message valide.' }, // subject too long
      { subject: 'Sujet valide e2e', message: 'x' }, // message too short
      { subject: 'Sujet valide e2e', message: ' '.repeat(50) }, // whitespace only
    ]) {
      const response = await api.post('/support', { data: payload });
      expect(response.status(), `payload ${JSON.stringify(payload).slice(0, 40)}`).toBe(400);
      const text = await response.text();
      expect(text).toMatch(/Le sujet|Le message/);
      expect(text).not.toContain('at '); // no stack trace
    }
  });
});
