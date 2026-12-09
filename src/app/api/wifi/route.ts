import { after, type NextRequest } from 'next/server';
import { z } from 'zod';
import { errorResponse, isSameOrigin, json, readJson } from '@/lib/api';
import { signupRequestSchema } from '@/lib/chat/request';
import { addContactNote, addContactTags, addCrmContact, consentTags, crmConfig, stayMonthTag, WIFI_TAG, wifiHomeTag, wifiSource } from '@/lib/crm/highlevel';
import { sendEmail } from '@/lib/email/send';
import { findCurrentStay } from '@/lib/hospitable/stays';
import { getWifi } from '@/lib/hospitable/wifi';
import { crmProblemEmail } from '@/lib/offer/welcome';
import { clientIp, createRateLimiter } from '@/lib/rate-limit';
import { SITE } from '@/data/site';
import { wifiSignupNote } from '@/lib/wifi/note';
import { wifiPageKeys, wifiPageProperty } from '@/lib/wifi/pages';

/**
 * POST /api/wifi  { key, name, email, phone, smsNonMarketing?, smsMarketing? }
 *   → 200 { network, password }
 *
 * The form on a home's Wi-Fi page (/wifi/<key>, from the QR code in that
 * home). The guest is added to Go High Level, tagged WIFI_TAG and with the
 * home (wifi-<slug>), plus a tag for each kind of text message they ticked
 * the box for; then they get the home's Wi-Fi from Hospitable. If Go High
 * Level fails the host is emailed the details, and the guest still gets the
 * Wi-Fi. An unknown key is a 404, so the page link is the only way in.
 *
 * After answering, the booking staying at the home today is looked up in
 * Hospitable and written on the contact as a note (where, when, booking code
 * and platform, who booked it), with a stay-YYYY-MM tag for the month the
 * stay began, so the team can see where and when each guest stayed.
 */

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

const wifiRequestSchema = signupRequestSchema.extend({ key: z.string().trim().max(64) });

// A household signs up on several phones; a stranger guessing keys gets nothing.
const limiter = createRateLimiter({ limit: 10, windowMs: 60 * 60_000 });

export async function POST(request: NextRequest): Promise<Response> {
  if (!isSameOrigin(request)) return errorResponse('Forbidden.', 403);
  const rate = limiter.check(clientIp(request.headers));
  if (!rate.allowed) return errorResponse('Too many attempts. Please wait a little, or call or text us.', 429, { 'Retry-After': String(rate.retryAfter) });

  const parsed = wifiRequestSchema.safeParse(await readJson(request));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? 'Please check your details.', 400);
  const { key, smsNonMarketing, smsMarketing, ...lead } = parsed.data;
  const property = wifiPageProperty(key);
  if (!property) {
    // How many homes have a page at all (never which keys), so a missing WIFI_PAGE_KEYS is easy to tell apart from a wrong link.
    console.error(`[wifi] unknown key; ${wifiPageKeys().size} home(s) have a Wi-Fi page`);
    return json({ error: 'This Wi-Fi link isn’t valid. Please scan the code in the home again.', homesWithPages: wifiPageKeys().size }, { status: 404 });
  }
  const consent = { smsNonMarketing, smsMarketing };

  const crm = crmConfig();
  const [added, wifi] = await Promise.allSettled([
    crm
      ? addCrmContact(lead, { source: wifiSource(property.name), tags: [WIFI_TAG, wifiHomeTag(property.slug), ...consentTags(consent)] }, crm)
      : null,
    getWifi(property.hospitable.uuid),
  ]);

  const problem = !crm
    ? { saved: false, reason: 'Go High Level isn’t set up on the website (GHL_API_TOKEN, GHL_LOCATION_ID).' }
    : added.status === 'rejected'
      ? { saved: false, reason: reason(added.reason) }
      : added.value?.tagError
        ? { saved: true, reason: added.value.tagError }
        : null;
  const contactId = added.status === 'fulfilled' ? (added.value?.id ?? null) : null;
  if (crm && contactId) {
    const at = new Date();
    after(() => recordStay({ contactId, property: { name: property.name, uuid: property.hospitable.uuid, slug: property.slug }, consent, at, crm }));
  }
  if (problem) {
    console.error(`[wifi] ${property.slug}: Go High Level: ${problem.saved ? 'tags not added' : 'contact not saved'}:`, problem.reason);
    console.error('[wifi] lead (copy from here):', JSON.stringify({ ...lead, ...consent, home: property.slug }));
    await sendEmail(crmProblemEmail(lead, { ...problem, reason: `${property.name}: ${problem.reason}` }, consent, 'Wi-Fi sign-up')).catch((err) => console.error('[wifi] host notice not sent:', reason(err)));
  }

  if (wifi.status === 'rejected' || !wifi.value) {
    console.error(`[wifi] ${property.slug}: Wi-Fi details unavailable:`, wifi.status === 'rejected' ? reason(wifi.reason) : 'no network name in Hospitable');
    return errorResponse(`Thanks, we have your details. The Wi-Fi details didn’t load, so please call or text us at ${SITE.contactPhone}.`, 502);
  }
  return json(wifi.value, { headers: { 'Cache-Control': 'no-store' } });
}

/** The stay note (and month tag) on the guest's contact; a failure is logged, never shown to the guest. */
async function recordStay({
  contactId,
  property,
  consent,
  at,
  crm,
}: {
  contactId: string;
  property: { name: string; uuid: string; slug: string };
  consent: { smsNonMarketing: boolean; smsMarketing: boolean };
  at: Date;
  crm: NonNullable<ReturnType<typeof crmConfig>>;
}): Promise<void> {
  const stay = await findCurrentStay(property.uuid, at).catch((err) => {
    console.error(`[wifi] ${property.slug}: stay lookup failed:`, reason(err));
    return undefined;
  });
  try {
    await addContactNote(contactId, wifiSignupNote({ home: property.name, at, stay, consent }), crm);
    if (stay) await addContactTags(contactId, [stayMonthTag(stay.checkin)], crm);
  } catch (err) {
    console.error(`[wifi] ${property.slug}: stay note not saved:`, reason(err));
  }
}
