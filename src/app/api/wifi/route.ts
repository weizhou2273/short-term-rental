import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { errorResponse, isSameOrigin, json, readJson } from '@/lib/api';
import { signupRequestSchema } from '@/lib/chat/request';
import { addCrmContact, consentTags, crmConfig, WIFI_TAG, wifiHomeTag, wifiSource } from '@/lib/crm/highlevel';
import { sendEmail } from '@/lib/email/send';
import { getWifi } from '@/lib/hospitable/wifi';
import { crmProblemEmail } from '@/lib/offer/welcome';
import { clientIp, createRateLimiter } from '@/lib/rate-limit';
import { SITE } from '@/data/site';
import { wifiPageProperty } from '@/lib/wifi/pages';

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
  if (!property) return errorResponse('This Wi-Fi link isn’t valid. Please scan the code in the home again.', 404);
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
  if (problem) {
    console.error(`[wifi] ${property.slug}: Go High Level: ${problem.saved ? 'tags not added' : 'contact not saved'}:`, problem.reason);
    console.error('[wifi] lead (copy from here):', JSON.stringify({ ...lead, ...consent, home: property.slug }));
    await sendEmail(crmProblemEmail(lead, problem, consent, 'Wi-Fi sign-up')).catch((err) => console.error('[wifi] host notice not sent:', reason(err)));
  }

  if (wifi.status === 'rejected' || !wifi.value) {
    console.error(`[wifi] ${property.slug}: Wi-Fi details unavailable:`, wifi.status === 'rejected' ? reason(wifi.reason) : 'no network name in Hospitable');
    return errorResponse(`Thanks, we have your details. The Wi-Fi details didn’t load, so please call or text us at ${SITE.contactPhone}.`, 502);
  }
  return json(wifi.value, { headers: { 'Cache-Control': 'no-store' } });
}
