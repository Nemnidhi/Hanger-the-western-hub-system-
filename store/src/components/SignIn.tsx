"use client";

import { useState } from "react";
import { errorText, shop } from "@/lib/client";
import type { Account } from "@/lib/types";

/** Dial codes offered beside the number: India first, then where most customers abroad live. */
const COUNTRIES: { code: string; name: string }[] = [
  { code: "91", name: "India" },
  { code: "971", name: "UAE" },
  { code: "1", name: "USA / Canada" },
  { code: "44", name: "UK" },
  { code: "65", name: "Singapore" },
  { code: "61", name: "Australia" },
  { code: "64", name: "New Zealand" },
  { code: "966", name: "Saudi Arabia" },
  { code: "974", name: "Qatar" },
  { code: "965", name: "Kuwait" },
  { code: "968", name: "Oman" },
  { code: "973", name: "Bahrain" },
  { code: "977", name: "Nepal" },
  { code: "49", name: "Germany" },
  { code: "33", name: "France" },
  { code: "31", name: "Netherlands" },
  { code: "60", name: "Malaysia" },
  { code: "852", name: "Hong Kong" },
];

/** Sign in with a 6-digit code sent to her WhatsApp (any country's number). No passwords. */
export function SignIn({ onSignedIn, title = "Sign in with WhatsApp" }: { onSignedIn: (account: Account) => void; title?: string }) {
  const [country, setCountry] = useState("91");
  const [phone, setPhone] = useState("");
  const [pending, setPending] = useState<Account | null>(null);
  const [code, setCode] = useState("");
  const [offers, setOffers] = useState(false);
  const [sent, setSent] = useState(false);
  const [devCode, setDevCode] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const ask = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await shop<{ sent: boolean; via?: string; devCode?: string }>("/login/code", { method: "POST", body: { phone, country } });
      setSent(true);
      setReviewing(result.via === "review");
      setDevCode(result.devCode || "");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await shop<{ account: Account }>("/login/verify", { method: "POST", body: { phone, country, code, offers } });
      if (result.account.needsDetails) setPending(result.account);
      else onSignedIn(result.account);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  if (pending) return <AboutYou account={pending} onSaved={onSignedIn} />;
  const india = country === "91";

  return (
    <div className="panel">
      <h2>{title}</h2>
      <p className="muted small" style={{ margin: 0 }}>
        We send a 6-digit code to your WhatsApp. Your number is also how we send order updates and how you earn points.
      </p>
      {!sent ? (
        <form onSubmit={(event) => (event.preventDefault(), ask())} style={{ display: "grid", gap: 12 }}>
          <div className="field">
            <label htmlFor="phone">WhatsApp number</label>
            {/* The country shows as a small "+91" button; tapping it opens the phone's own list with the
                country names. The number keeps the rest of the row, so it is never cut off on a phone. */}
            <div className="phone-row">
              <span className="dial">
                <span aria-hidden="true">
                  +{country} <i>▾</i>
                </span>
                <label className="visually-hidden" htmlFor="country">
                  Country
                </label>
                <select id="country" value={country} onChange={(event) => setCountry(event.target.value)}>
                  {COUNTRIES.map((item) => (
                    <option key={item.code + item.name} value={item.code}>
                      {item.name} +{item.code}
                    </option>
                  ))}
                </select>
              </span>
              <input id="phone" className="input" type="tel" inputMode="tel" autoComplete="tel-national" required value={phone} onChange={(event) => setPhone(event.target.value)} placeholder={india ? "98765 43210" : "Number without the country code"} />
            </div>
          </div>
          <button className="btn dark block" disabled={busy || phone.replace(/\D/g, "").length < (india ? 10 : 6)}>
            {busy ? "Sending…" : "Send my code"}
          </button>
        </form>
      ) : (
        <form onSubmit={(event) => (event.preventDefault(), verify())} style={{ display: "grid", gap: 12 }}>
          <div className="field">
            <label htmlFor="code">{reviewing ? "The review code you were given" : "The code on your WhatsApp"}</label>
            <input id="code" className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} placeholder="6 digits" style={{ letterSpacing: "0.3em", fontSize: 20 }} />
          </div>
          {reviewing && <div className="notice">Review sign-in: no WhatsApp message is sent to this number. Orders from it can only be paid online and are marked TEST.</div>}
          {devCode && <div className="notice warn">Test mode: no WhatsApp is connected, so the code is {devCode}.</div>}
          <label className="check">
            <input type="checkbox" checked={offers} onChange={(event) => setOffers(event.target.checked)} />
            <span>Send me new arrivals and members&apos; offers on WhatsApp (a few a month; reply STOP any time).</span>
          </label>
          <button className="btn dark block" disabled={busy || code.length !== 6}>
            {busy ? "Checking…" : "Sign in"}
          </button>
          <button type="button" className="link small" onClick={() => (setSent(false), setCode(""))}>
            Change number or send again
          </button>
        </form>
      )}
      {error && <div className="notice">{error}</div>}
    </div>
  );
}

/**
 * Asked once, right after her first sign-in: first name, last name and email. Saved on her account,
 * so staff see them and the next checkout starts with her name.
 */
export function AboutYou({ account, onSaved, title = "A little about you" }: { account: Account; onSaved: (account: Account) => void; title?: string }) {
  const [form, setForm] = useState({ firstName: account.firstName || "", lastName: account.lastName || "", email: account.email || "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = form.firstName.trim() && form.lastName.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim());

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await shop<{ account: Account }>("/me", { method: "PATCH", body: { firstName: form.firstName.trim(), lastName: form.lastName.trim(), email: form.email.trim() } });
      onSaved(result.account);
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };

  return (
    <form className="panel" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>{title}</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Signed in as +{account.phone}. We use your email only for your bills and order news.
      </p>
      <div className="inline" style={{ flexWrap: "wrap" }}>
        <div className="field" style={{ flex: "1 1 160px" }}>
          <label htmlFor="first-name">First name</label>
          <input id="first-name" className="input" autoComplete="given-name" required maxLength={40} value={form.firstName} onChange={(event) => setForm({ ...form, firstName: event.target.value })} />
        </div>
        <div className="field" style={{ flex: "1 1 160px" }}>
          <label htmlFor="last-name">Last name</label>
          <input id="last-name" className="input" autoComplete="family-name" required maxLength={40} value={form.lastName} onChange={(event) => setForm({ ...form, lastName: event.target.value })} />
        </div>
      </div>
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" className="input" type="email" inputMode="email" autoComplete="email" required maxLength={120} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="you@example.com" />
      </div>
      <button className="btn dark block" disabled={busy || !ok}>
        {busy ? "Saving…" : "Continue"}
      </button>
      {error && <div className="notice">{error}</div>}
    </form>
  );
}
