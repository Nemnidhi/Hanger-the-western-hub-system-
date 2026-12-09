import { useState, type FormEvent } from "react";
import { api, ApiError, type Me } from "../api";
import { roleLabel, when } from "../format";
import { Icon } from "../icons";
import { askConfirm, Notice, Skeleton, useLoad, useRun } from "../ui";
import { NotificationsCard } from "./Notifications";

export function Account({ me }: { me: Me }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = repeat.length > 0 && next !== repeat;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (mismatch) return;
    setBusy(true);
    setNotice(null);
    try {
      await api("/api/auth/password", { method: "POST", body: { currentPassword: current, newPassword: next } });
      setNotice({ kind: "ok", text: "Password changed. You were signed out on every other device." });
      setCurrent("");
      setNext("");
      setRepeat("");
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof ApiError ? error.message : "Could not change the password." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page" style={{ maxWidth: 680 }}>
      <h1>My account</h1>
      <p>
        <strong>{me.user.name}</strong> · {me.user.email} · {roleLabel[me.user.role]}
        <br />
        <span className="muted">Two-step login: {me.user.twoFactorEnabled ? "on" : "off"}</span>
      </p>
      <NotificationsCard />
      <DevicesCard />
      <h2 style={{ fontSize: 16, margin: "24px 0 12px" }}>Change password</h2>
      {notice && <div className={`notice ${notice.kind}`} role="status">{notice.text}</div>}
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="cur">Current password</label>
          <input id="cur" className="input" type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="nw">New password (at least 10 characters)</label>
          <input id="nw" className="input" type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} required minLength={10} />
        </div>
        <div className="field">
          <label htmlFor="rp">New password again</label>
          <input id="rp" className="input" type="password" autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} required />
          {mismatch && <span className="muted">The two passwords are different.</span>}
        </div>
        <button className="btn primary" disabled={busy || mismatch}>
          {busy ? "Saving…" : "Change password"}
        </button>
      </form>
    </div>
  );
}

interface Device {
  id: string;
  device: string;
  ip: string;
  signedInAt: string;
  lastSeenAt: string;
  current: boolean;
}

/** Where this person is signed in, and signing out a lost or shared device. */
function DevicesCard() {
  const list = useLoad<{ sessions: Device[] }>("/api/auth/sessions");
  const { busy, error, run } = useRun();
  const [done, setDone] = useState("");
  const others = (list.data?.sessions || []).filter((row) => !row.current);
  const end = (row: Device) =>
    run(async () => {
      if (!(await askConfirm(`${row.device} will need your password again.`, { title: "Sign out this device?", confirm: "Sign it out", danger: true }))) return;
      await api(`/api/auth/sessions/${row.id}`, { method: "DELETE" });
      setDone(`${row.device} is signed out.`);
      list.reload();
    });
  const endOthers = () =>
    run(async () => {
      if (!(await askConfirm("Every other phone and computer will need your password again. This one stays signed in.", { title: "Sign out everywhere else?", confirm: "Sign out the others", danger: true }))) return;
      const result = await api<{ ended: number }>("/api/auth/sessions/sign-out-others", { method: "POST", body: {} });
      setDone(result.ended ? `${result.ended} other device${result.ended === 1 ? " is" : "s are"} signed out.` : "No other devices were signed in.");
      list.reload();
    });
  return (
    <section className="card notify-card devices-card">
      <div className="notify-head">
        <span className="tile-icon">
          <Icon name="devices" size={18} />
        </span>
        <div>
          <h2>Signed-in devices</h2>
          <p className="muted small-text">If a phone is lost or you signed in on someone else's, sign it out here.</p>
        </div>
      </div>
      <Notice>{list.error || error}</Notice>
      <Notice tone="ok">{done}</Notice>
      {!list.data && !list.error && <Skeleton kind="list" rows={2} />}
      {list.data?.sessions.map((row) => (
        <div key={row.id} className="device-row">
          <span className="device-text">
            <strong>
              {row.device}
              {row.current && <span className="badge accent">This device</span>}
            </strong>
            <small className="muted">
              Signed in {when(row.signedInAt)} · last used {when(row.lastSeenAt)}
              {row.ip ? ` · ${row.ip}` : ""}
            </small>
          </span>
          {!row.current && (
            <button className="btn small" disabled={busy} onClick={() => end(row)}>
              Sign out
            </button>
          )}
        </div>
      ))}
      {others.length > 1 && (
        <button className="btn" disabled={busy} onClick={endOthers}>
          Sign out all other devices
        </button>
      )}
    </section>
  );
}
