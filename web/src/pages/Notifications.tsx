import { useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import { Notice, useLoad, useRun } from "../ui";
import { canPromptInstall, currentSubscription, isInstalled, isIos, onInstallChange, promptInstall, pushSupported, setSound, soundOn, turnOff, turnOn, type PushView } from "../notify";

// Notifications and the app on this phone or computer: install it, turn notifications on, choose
// what arrives and when it stays quiet.

const KIND_WORDS: Record<string, { label: string; hint: string }> = {
  chats: { label: "New WhatsApp messages", hint: "In chats no assistant is answering; an assigned chat only to its person" },
  handover: { label: "Chats handed to a person", hint: "When the stylist or the automatic replies need someone" },
  instagram: { label: "Instagram messages and comments", hint: "Comments answered automatically are left out" },
  orders: { label: "New orders to pack", hint: "Online orders, confirmed and ready" },
  cod: { label: "Cash on delivery to confirm", hint: "Call or message before packing" },
};

type DeviceState = "checking" | "unsupported" | "ios-install" | "blocked" | "off" | "on";

async function readState(): Promise<DeviceState> {
  if (isIos() && !isInstalled()) return "ios-install";
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return (await currentSubscription()) && Notification.permission === "granted" ? "on" : "off";
}

function useInstall() {
  const [, setTick] = useState(0);
  useEffect(() => onInstallChange(() => setTick((value) => value + 1)), []);
  return canPromptInstall();
}

/** A one-line nudge on Today until notifications are on for this device (or dismissed). */
export function NotifyPrompt() {
  const loaded = useLoad<PushView>("/api/push");
  const [state, setState] = useState<DeviceState>("checking");
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem("hanger-notify-nudge") === "no";
    } catch {
      return false;
    }
  });
  const { busy, error, run } = useRun();
  useEffect(() => void readState().then(setState), []);
  if (hidden || !loaded.data?.enabled || !["off", "ios-install"].includes(state)) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem("hanger-notify-nudge", "no");
    } catch {
      /* this visit only */
    }
  };
  return (
    <div className="nudge">
      <span className="tile-icon">
        <Icon name="phone" size={18} />
      </span>
      <span className="nudge-text">
        <strong>Get new chats and orders on this {isIos() || /Android/.test(navigator.userAgent) ? "phone" : "device"}</strong>
        <small>{state === "ios-install" ? "On iPhone: tap Share, then “Add to Home Screen”, and open the app from there." : "A notification as soon as a customer writes or an order comes in, even with the app closed."}</small>
        {error && <small className="neg">{error}</small>}
      </span>
      {state === "off" && (
        <button className="btn primary small" disabled={busy} onClick={() => run(async () => (await turnOn(loaded.data!.publicKey), setState("on")))}>
          Turn on
        </button>
      )}
      <button className="icon-btn" onClick={dismiss} aria-label="Not now" title="Not now">
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

/** My account: this device, what arrives, quiet hours, sound, and every device that gets them. */
export function NotificationsCard() {
  const loaded = useLoad<PushView>("/api/push");
  const [view, setView] = useState<PushView | null>(null);
  const [state, setState] = useState<DeviceState>("checking");
  const [endpoint, setEndpoint] = useState("");
  const [sound, setSoundState] = useState(soundOn);
  const [done, setDone] = useState("");
  const { busy, error, run } = useRun();
  const installable = useInstall();
  const data = view || loaded.data;

  const refresh = async () => {
    setState(await readState());
    setEndpoint((await currentSubscription())?.endpoint || "");
  };
  useEffect(() => void refresh(), []);

  if (loaded.error) return <Notice>{loaded.error}</Notice>;
  if (!data) return <div className="card skel" style={{ height: 160 }} />;

  const save = (patch: Record<string, boolean | string>) =>
    run(async () => {
      setView(await api<PushView>("/api/push/prefs", { method: "PUT", body: patch }));
    });
  const quietOn = Boolean(data.notify.quietFrom && data.notify.quietTo);

  return (
    <section className="card notify-card">
      <div className="notify-head">
        <span className="tile-icon">
          <Icon name="sparkles" size={18} />
        </span>
        <div>
          <h2>Notifications and the app</h2>
          <p className="muted small-text">New chats and orders on your phone or computer, even when the app is closed.</p>
        </div>
      </div>

      {!isInstalled() && (installable || isIos()) && (
        <div className="notify-row">
          <span>
            <strong>Install the app on this {isIos() ? "iPhone" : "device"}</strong>
            <small className="muted">{isIos() ? "In Safari tap Share, then “Add to Home Screen”. Open it from the home screen to turn notifications on." : "Its own icon, full screen, and a count of what is waiting on the icon."}</small>
          </span>
          {installable && (
            <button className="btn small" onClick={() => void promptInstall()}>
              Install
            </button>
          )}
        </div>
      )}

      {!data.enabled ? (
        <Notice tone="warn">Notifications are not set up on the server yet. New chats and orders still show here while the app is open.</Notice>
      ) : (
        <div className="notify-row">
          <span>
            <strong>On this device</strong>
            <small className="muted">
              {state === "on" && "On. You will get the kinds ticked below."}
              {state === "off" && "Off."}
              {state === "blocked" && "Blocked in this browser. Allow notifications for this site in the browser's site settings, then come back."}
              {state === "unsupported" && "This browser cannot show notifications. Use Chrome, Edge, Firefox or Safari."}
              {state === "ios-install" && "On iPhone, notifications work once the app is on the home screen (see above)."}
              {state === "checking" && "Checking…"}
            </small>
          </span>
          {state === "off" && (
            <button className="btn primary small" disabled={busy} onClick={() => run(async () => (setView(await turnOn(data.publicKey)), await refresh()))}>
              Turn on
            </button>
          )}
          {state === "on" && (
            <span className="row-actions">
              <button className="btn small" disabled={busy} onClick={() => run(async () => {
                const result = await api<PushView & { sent: number }>("/api/push/test", { method: "POST", body: {} });
                setView(result);
                setDone(result.sent ? `Test sent to ${result.sent} device${result.sent > 1 ? "s" : ""}.` : "No device received it.");
              })}>
                Send a test
              </button>
              <button className="btn small" disabled={busy} onClick={() => run(async () => (setView((await turnOff()) || null), await refresh()))}>
                Turn off
              </button>
            </span>
          )}
        </div>
      )}

      {data.enabled && (
        <>
          <h3 className="notify-sub">What arrives</h3>
          <div className="notify-kinds">
            {data.kinds.map((kind) => (
              <label key={kind} className="switch-row">
                <span>
                  <strong>{KIND_WORDS[kind]?.label || kind}</strong>
                  <small className="muted">{KIND_WORDS[kind]?.hint}</small>
                </span>
                <input type="checkbox" className="switch" checked={data.notify[kind] !== false} disabled={busy} onChange={(event) => save({ [kind]: event.target.checked })} />
              </label>
            ))}
          </div>

          <h3 className="notify-sub">Quiet hours</h3>
          <div className="quiet-row">
            <label className="switch-row compact">
              <span>
                <strong>Stay quiet at night</strong>
                <small className="muted">Nothing arrives between these times (India time).</small>
              </span>
              <input type="checkbox" className="switch" checked={quietOn} disabled={busy} onChange={(event) => save(event.target.checked ? { quietFrom: "22:00", quietTo: "09:00" } : { quietFrom: "", quietTo: "" })} />
            </label>
            {quietOn && (
              <div className="quiet-times">
                <input className="input" type="time" value={data.notify.quietFrom} onChange={(event) => event.target.value && save({ quietFrom: event.target.value })} aria-label="Quiet from" />
                <span className="muted">to</span>
                <input className="input" type="time" value={data.notify.quietTo} onChange={(event) => event.target.value && save({ quietTo: event.target.value })} aria-label="Quiet until" />
              </div>
            )}
          </div>
        </>
      )}

      <label className="switch-row compact">
        <span>
          <strong>Sound while the app is open</strong>
          <small className="muted">A soft chime on this device when something new comes in.</small>
        </span>
        <input type="checkbox" className="switch" checked={sound} onChange={(event) => (setSound(event.target.checked), setSoundState(event.target.checked))} />
      </label>

      {data.devices.length > 0 && (
        <>
          <h3 className="notify-sub">Your devices</h3>
          <ul className="device-list">
            {data.devices.map((device) => (
              <li key={device.id}>
                <Icon name={/iPhone|Android|iPad/.test(device.label) ? "phone" : "system"} size={16} />
                <span>
                  {device.label || "A browser"}
                  {device.endpoint === endpoint && <span className="badge accent">this one</span>}
                </span>
                <button className="btn link small" disabled={busy} onClick={() => run(async () => {
                  setView(await api<PushView>("/api/push/devices/remove", { method: "POST", body: { id: device.id } }));
                  if (device.endpoint === endpoint) {
                    await turnOff().catch(() => undefined);
                    await refresh();
                  }
                })}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <Notice>{error}</Notice>
      <Notice tone="ok">{done}</Notice>
    </section>
  );
}
