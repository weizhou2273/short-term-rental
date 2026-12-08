'use client';

import Link from 'next/link';
import { useState, useSyncExternalStore } from 'react';
import { type Guest, LeadForm } from '@/components/chat/LeadForm';
import { firstName } from '@/lib/chat/shared';
import { trackGa } from '@/lib/google-analytics';
import { trackMeta } from '@/lib/meta-pixel';

type Wifi = { network: string; password: string };
type Saved = Wifi & { name: string; at: number };

/** Kept on the guest's phone so they aren't asked again during their stay. */
const storageKey = (key: string) => `wk-wifi-v1:${key}`;
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const SAVED_EVENT = 'wk-wifi';

/** The saved Wi-Fi as stored (a string, so React can compare it), or null when there is none or it's too old. */
function readSavedRaw(key: string): string | null {
  try {
    const raw = localStorage.getItem(storageKey(key));
    const saved = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
    return saved && typeof saved.network === 'string' && typeof saved.at === 'number' && Date.now() - saved.at < KEEP_MS ? raw : null;
  } catch {
    return null;
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange);
  window.addEventListener(SAVED_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(SAVED_EVENT, onChange);
  };
}

/**
 * The form on a home's Wi-Fi page, then the network and password with copy
 * buttons. The details come from /api/wifi after the guest signs up.
 */
export function WifiSignup({ wifiKey, slug }: { wifiKey: string; slug: string }) {
  // What this phone saved on an earlier visit; nothing on the server's render.
  const stored = useSyncExternalStore(subscribe, () => readSavedRaw(wifiKey), () => null);
  // Shown at once after signing up, even if the phone can't save it.
  const [justSaved, setJustSaved] = useState<Saved | null>(null);
  const wifi = justSaved ?? (stored ? (JSON.parse(stored) as Saved) : null);

  function onDone(guest: Guest, answer: Record<string, unknown>) {
    if (typeof answer.network !== 'string') return;
    const saved: Saved = { network: answer.network, password: typeof answer.password === 'string' ? answer.password : '', name: guest.name, at: Date.now() };
    setJustSaved(saved);
    try {
      localStorage.setItem(storageKey(wifiKey), JSON.stringify(saved));
      window.dispatchEvent(new Event(SAVED_EVENT));
    } catch {
      // They can sign up again next time.
    }
    trackMeta('Lead', { content_name: 'Wi-Fi sign-up' });
    trackGa('generate_lead', { lead_source: 'wifi', property: slug });
  }

  if (wifi) return <WifiDetails wifi={wifi} />;
  return (
    <>
      <LeadForm initial={null} onDone={onDone} idPrefix="wifi" submitLabel="Show the Wi-Fi" endpoint="/api/wifi" extra={{ key: wifiKey }} />
      <p className="wifi-note">
        We’ll email you now and then about your stay and offers for your next one; you can unsubscribe at any time. Text messages only
        if you tick a box above. See our <Link href="/privacy">Privacy Policy</Link>.
      </p>
    </>
  );
}

function WifiDetails({ wifi }: { wifi: Saved }) {
  const name = firstName(wifi.name);
  return (
    <div className="signup-done wifi-done" role="status">
      <h2>{name ? `You’re all set, ${name}.` : 'You’re all set.'}</h2>
      <dl className="wifi-details">
        <div>
          <dt>Network</dt>
          <dd>
            <code>{wifi.network}</code>
            <CopyButton text={wifi.network} label="network name" />
          </dd>
        </div>
        {wifi.password ? (
          <div>
            <dt>Password</dt>
            <dd>
              <code>{wifi.password}</code>
              <CopyButton text={wifi.password} label="password" />
            </dd>
          </div>
        ) : null}
      </dl>
      <ol className="wifi-steps">
        {wifi.password ? <li>Tap Copy next to the password.</li> : null}
        <li>
          Open Settings, then Wi-Fi, and choose <strong>{wifi.network}</strong>.
        </li>
        {wifi.password ? <li>Paste the password and join.</li> : null}
      </ol>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn wifi-copy"
      aria-label={`Copy the ${label}`}
      onClick={() => {
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => {});
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}
