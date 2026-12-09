import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/wifi/route';
import { getPropertyBySlug } from '@/data/properties';
import { wifiPageKeys, wifiPageProperty } from '@/lib/wifi/pages';
import { installFakeGhl } from './stubs/fake-ghl';

const MINSI_KEY = 'minsiKey_0123456789abcd';
const RIDGE_KEY = 'ridgeKey-0123456789abcd';
const JANE = { name: 'Jane Doe', email: 'jane@example.com', phone: '(929) 555-0101' };

let ip = 0;
function post(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('https://wkreserve.com/api/wifi', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: 'wkreserve.com', 'x-forwarded-for': `10.9.0.${++ip}`, ...headers },
    body: JSON.stringify(body),
  });
}

/** Go High Level and Resend from the fake, plus Hospitable's property details with the home's Wi-Fi. */
function installFakes({ wifiStatus = 200, wifi = { wifi_name: 'Pond Guest', wifi_password: 'secret-pass' } } = {}) {
  const ghl = installFakeGhl();
  const ghlFetch = globalThis.fetch;
  const hospitable: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host !== 'public.api.hospitable.com') return ghlFetch(input, init);
      hospitable.push(`${url.pathname}?${url.searchParams}`);
      if (wifiStatus !== 200) return Response.json({ message: 'Server error' }, { status: wifiStatus });
      return Response.json({ data: { id: 'x', details: wifi } });
    }),
  );
  return { ghl, hospitable };
}

beforeEach(() => {
  vi.stubEnv('WIFI_PAGE_KEYS', `minsi-pond:${MINSI_KEY}, the-ridge:${RIDGE_KEY},property-5:hiddenHomeKey0123456789,nowhere:${'x'.repeat(20)},clover-lodge:short`);
  vi.stubEnv('HOSPITABLE_PAT', 'pat_test');
  vi.stubEnv('GHL_API_TOKEN', 'ghl_test');
  vi.stubEnv('GHL_LOCATION_ID', 'loc_1');
  vi.stubEnv('RESEND_API_KEY', 're_test');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Wi-Fi page keys', () => {
  it('maps each listed home to its key and ignores hidden homes, unknown slugs and short keys', () => {
    expect([...wifiPageKeys()]).toEqual([
      ['minsi-pond', MINSI_KEY],
      ['the-ridge', RIDGE_KEY],
    ]);
    expect(wifiPageProperty(MINSI_KEY)?.slug).toBe('minsi-pond');
    expect(wifiPageProperty(RIDGE_KEY)?.slug).toBe('the-ridge');
    expect(wifiPageProperty('hiddenHomeKey0123456789')).toBeNull();
    expect(wifiPageProperty('short')).toBeNull();
    expect(wifiPageProperty('minsi-pond')).toBeNull();
  });

  it('has no pages when WIFI_PAGE_KEYS is not set', () => {
    vi.stubEnv('WIFI_PAGE_KEYS', '');
    expect(wifiPageKeys().size).toBe(0);
    expect(wifiPageProperty(MINSI_KEY)).toBeNull();
  });
});

describe('POST /api/wifi', () => {
  it('adds the guest to Go High Level, tagged with the home and their text choices, and answers with the Wi-Fi', async () => {
    const { ghl, hospitable } = installFakes();
    const res = await POST(post({ key: MINSI_KEY, ...JANE, smsMarketing: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ network: 'Pond Guest', password: 'secret-pass' });
    expect(res.headers.get('cache-control')).toBe('no-store');

    const minsi = getPropertyBySlug('minsi-pond')!;
    expect(hospitable).toEqual([`/v2/properties/${minsi.hospitable.uuid}?include=details`]);
    const upsert = ghl.toGhl().find((c) => c.path === '/contacts/upsert')!;
    expect(upsert.body).toMatchObject({ email: JANE.email, phone: '+19295550101', source: 'wkreserve.com Wi-Fi sign-up: Minsi Pond' });
    const [contact] = [...ghl.contacts.values()];
    expect([...contact!.tags].sort()).toEqual(['sms-consent-marketing', 'wifi-minsi-pond', 'wkreserve-wifi']);
    expect(ghl.toResend()).toEqual([]);
  });

  it('refuses an unknown key without saving anything or reading the Wi-Fi', async () => {
    const { ghl, hospitable } = installFakes();
    const res = await POST(post({ key: 'notAKey_0123456789abcdef', ...JANE }));
    expect(res.status).toBe(404);
    expect(ghl.calls).toEqual([]);
    expect(hospitable).toEqual([]);
  });

  it('still shows the Wi-Fi when Go High Level fails, and emails the host the details', async () => {
    const { ghl } = installFakes();
    ghl.failNext((c) => c.path === '/contacts/upsert', 401);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await POST(post({ key: RIDGE_KEY, ...JANE }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ network: 'Pond Guest', password: 'secret-pass' });
    const [notice] = ghl.toResend();
    expect(String(notice!.body!.subject)).toContain('Wi-Fi sign-up: Jane Doe (NOT added to Go High Level)');
    expect(String(notice!.body!.text)).toContain('The guest was still shown the Wi-Fi.');
  });

  it('keeps the guest when the Wi-Fi can’t be read, and says to call or text', async () => {
    const { ghl } = installFakes({ wifiStatus: 500 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await POST(post({ key: MINSI_KEY, ...JANE }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain('call or text us');
    expect(ghl.contacts.size).toBe(1);
  });

  it('treats a home with no network name in Hospitable the same way', async () => {
    installFakes({ wifi: { wifi_name: '', wifi_password: '' } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await POST(post({ key: MINSI_KEY, ...JANE }))).status).toBe(502);
  });

  it('checks the details and the origin', async () => {
    installFakes();
    expect((await POST(post({ key: MINSI_KEY, ...JANE, email: 'not-an-email' }))).status).toBe(400);
    expect((await POST(post({ key: MINSI_KEY, ...JANE }, { origin: 'https://evil.example' }))).status).toBe(403);
  });
});
