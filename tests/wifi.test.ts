import type * as NextServerModule from 'next/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/wifi/route';
import { getPropertyBySlug } from '@/data/properties';
import { wifiPageKeys, wifiPageProperty } from '@/lib/wifi/pages';
import { installFakeGhl } from './stubs/fake-ghl';

type NextServer = typeof NextServerModule;

// Next's after() only runs inside a real request: queue the callbacks for the tests to run.
const deferred = vi.hoisted(() => ({ queue: [] as (() => unknown)[] }));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<NextServer>()),
  after: (fn: () => unknown) => {
    deferred.queue.push(fn);
  },
}));
const runAfter = async () => {
  while (deferred.queue.length) await deferred.queue.shift()!();
};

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

type Booking = { code: string; platform: string; arrival: string; departure: string; guests: number; first: string; last: string; status?: string };
const booking = (b: Booking) => ({
  code: b.code,
  platform: b.platform,
  arrival_date: `${b.arrival}T00:00:00-05:00`,
  departure_date: `${b.departure}T00:00:00-05:00`,
  reservation_status: { current: { category: b.status ?? 'accepted' } },
  guests: { total: b.guests },
  guest: { first_name: b.first, last_name: b.last },
});

/** Go High Level and Resend from the fake, plus Hospitable's property details (the home's Wi-Fi) and reservations. */
function installFakes({
  wifiStatus = 200,
  wifi = { wifi_name: 'Pond Guest', wifi_password: 'secret-pass' },
  bookings = [] as Booking[],
  reservationsStatus = 200,
} = {}) {
  const ghl = installFakeGhl();
  const ghlFetch = globalThis.fetch;
  const hospitable: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host !== 'public.api.hospitable.com') return ghlFetch(input, init);
      hospitable.push(`${url.pathname}?${url.searchParams}`);
      if (url.pathname === '/v2/reservations') {
        if (reservationsStatus !== 200) return Response.json({ message: 'Server error' }, { status: reservationsStatus });
        return Response.json({ data: bookings.map(booking) });
      }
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
  deferred.queue.length = 0;
  vi.useRealTimers();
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

  it('reads the value however it was pasted: new lines, spaces, quotes or the variable name in front', () => {
    for (const value of [
      `minsi-pond:${MINSI_KEY}\nthe-ridge:${RIDGE_KEY}`,
      `"minsi-pond:${MINSI_KEY},the-ridge:${RIDGE_KEY}"`,
      `WIFI_PAGE_KEYS=minsi-pond:${MINSI_KEY} the-ridge:${RIDGE_KEY}`,
      `  minsi-pond : ${MINSI_KEY} ;\r\n the-ridge:${RIDGE_KEY}\n`,
    ]) {
      vi.stubEnv('WIFI_PAGE_KEYS', value);
      expect(wifiPageProperty(MINSI_KEY)?.slug, value).toBe('minsi-pond');
      expect(wifiPageProperty(RIDGE_KEY)?.slug, value).toBe('the-ridge');
    }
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
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await POST(post({ key: 'notAKey_0123456789abcdef', ...JANE }));
    expect(res.status).toBe(404);
    expect((await res.json()).homesWithPages).toBe(2);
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

describe('the stay written on the contact', () => {
  const notes = (ghl: ReturnType<typeof installFakes>['ghl']) => [...ghl.contacts.values()].flatMap((c) => c.notes.map((n) => n.body));
  const tags = (ghl: ReturnType<typeof installFakes>['ghl']) => [...ghl.contacts.values()].flatMap((c) => [...c.tags]).sort();
  const at = (iso: string) => vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(iso));

  it('notes the home, when they signed up and the booking staying there, and tags the month', async () => {
    at('2026-12-09T16:12:00Z'); // 11:12 AM ET
    const { ghl, hospitable } = installFakes({
      bookings: [
        { code: 'HMABC123', platform: 'airbnb', arrival: '2026-12-08', departure: '2026-12-11', guests: 12, first: 'Sara', last: 'Brown' },
        { code: 'HMNEXT', platform: 'direct', arrival: '2026-12-18', departure: '2026-12-20', guests: 4, first: 'Later', last: 'Guest' },
      ],
    });
    const res = await POST(post({ key: MINSI_KEY, ...JANE, smsNonMarketing: true }));
    expect(res.status).toBe(200);
    expect(notes(ghl)).toEqual([]); // written after the guest has their Wi-Fi
    await runAfter();

    const minsi = getPropertyBySlug('minsi-pond')!;
    expect(hospitable).toContain(
      `/v2/reservations?properties%5B%5D=${minsi.hospitable.uuid}&date_query=checkout&start_date=2026-12-09&end_date=2027-02-07&include=guest&per_page=50`,
    );
    expect(notes(ghl)).toEqual([
      [
        'Wi-Fi sign-up at Minsi Pond',
        'Signed up: Wed, Dec 9, 2026, 11:12 AM ET',
        'Stay: Tue, Dec 8, 2026 to Fri, Dec 11, 2026 (3 nights, 12 guests)',
        'Booking HMABC123 on Airbnb booked by Sara Brown',
        'Text messages: yes to stay updates, no to offers',
      ].join('\n'),
    ]);
    expect(tags(ghl)).toEqual(['sms-consent-non-marketing', 'stay-2026-12', 'wifi-minsi-pond', 'wkreserve-wifi']);
  });

  it('on a changeover day, means the departing booking before 1 PM and the arriving one after', async () => {
    const bookings: Booking[] = [
      { code: 'LEAVING', platform: 'airbnb', arrival: '2026-12-05', departure: '2026-12-09', guests: 8, first: 'Left', last: 'Today' },
      { code: 'ARRIVING', platform: 'direct', arrival: '2026-12-09', departure: '2026-12-12', guests: 6, first: 'New', last: 'Guest' },
      { code: 'CANCELLED', platform: 'airbnb', arrival: '2026-12-09', departure: '2026-12-10', guests: 2, first: 'Never', last: 'Came', status: 'cancelled' },
    ];
    at('2026-12-09T15:00:00Z'); // 10 AM ET
    let fakes = installFakes({ bookings });
    await POST(post({ key: MINSI_KEY, ...JANE }));
    await runAfter();
    expect(notes(fakes.ghl)[0]).toContain('Booking LEAVING on Airbnb booked by Left Today');

    at('2026-12-09T21:30:00Z'); // 4:30 PM ET
    fakes = installFakes({ bookings });
    await POST(post({ key: MINSI_KEY, ...JANE }));
    await runAfter();
    expect(notes(fakes.ghl)[0]).toContain('Stay: Wed, Dec 9, 2026 to Sat, Dec 12, 2026 (3 nights, 6 guests)');
    expect(notes(fakes.ghl)[0]).toContain('Booking ARRIVING on direct booking booked by New Guest');
  });

  it('says so when no booking covers today, without a month tag', async () => {
    at('2026-12-09T16:12:00Z');
    const { ghl } = installFakes({
      bookings: [{ code: 'LATER', platform: 'airbnb', arrival: '2026-12-18', departure: '2026-12-20', guests: 4, first: 'A', last: 'B' }],
    });
    await POST(post({ key: RIDGE_KEY, ...JANE }));
    await runAfter();
    expect(notes(ghl)[0]).toContain('Stay: no booking at The Ridge today');
    expect(tags(ghl)).not.toContain('stay-2026-12');
  });

  it('still writes the note when Hospitable can’t be asked about the stay', async () => {
    at('2026-12-09T16:12:00Z');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ghl } = installFakes({ reservationsStatus: 500 });
    await POST(post({ key: MINSI_KEY, ...JANE }));
    await runAfter();
    expect(notes(ghl)[0]).toContain('Stay: couldn’t be looked up in Hospitable');
  });

  it('writes nothing more when the contact couldn’t be saved', async () => {
    const { ghl } = installFakes();
    ghl.failNext((c) => c.path === '/contacts/upsert', 401);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await POST(post({ key: MINSI_KEY, ...JANE }));
    expect(deferred.queue).toEqual([]);
    const [notice] = ghl.toResend();
    expect(String(notice!.body!.text)).toContain('Minsi Pond: Go High Level answered 401');
  });
});
