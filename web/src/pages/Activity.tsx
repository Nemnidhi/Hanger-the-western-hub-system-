import { useEffect, useState } from "react";
import { api, type Me } from "../api";
import { when } from "../format";
import { EmptyState, Explain, Notice, Skeleton, useRun } from "../ui";

// The owner's Activity page: who did what (refunds, price changes, team changes, sign-ins…), newest
// first, from the shop's log. Nothing here can be edited.

interface Row {
  _id: string;
  at: string;
  who: string;
  actorId: string | null;
  group: string;
  text: string;
  ip: string;
}
interface TeamMember {
  id: string;
  name: string;
}

const GROUP_LABEL: Record<string, string> = {
  money: "Money",
  prices: "Prices",
  team: "Team",
  "sign-in": "Sign-ins",
  settings: "Settings",
  stock: "Stock",
  orders: "Orders",
  catalogue: "Catalogue",
  messages: "Messages",
  other: "Other",
};
const SHOWN = ["money", "prices", "team", "sign-in", "settings", "stock", "orders", "catalogue"];

export function Activity({ me }: { me: Me }) {
  const [group, setGroup] = useState("");
  const [person, setPerson] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [more, setMore] = useState(false);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const { busy, error, run } = useRun();

  const query = (before = "") => {
    const params = new URLSearchParams();
    if (group) params.set("group", group);
    if (person) params.set("person", person);
    if (before) params.set("before", before);
    return `/api/activity?${params}`;
  };

  useEffect(() => {
    setRows(null);
    run(async () => {
      const result = await api<{ rows: Row[]; more: boolean }>(query());
      setRows(result.rows);
      setMore(result.more);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group, person]);

  useEffect(() => {
    api<{ data: { id: string; name: string }[] }>("/api/users")
      .then((result) => setTeam(result.data.map((user) => ({ id: user.id, name: user.name }))))
      .catch(() => undefined);
  }, []);

  const loadMore = () =>
    run(async () => {
      const last = rows?.[rows.length - 1];
      if (!last) return;
      const result = await api<{ rows: Row[]; more: boolean }>(query(last.at));
      setRows([...(rows || []), ...result.rows]);
      setMore(result.more);
    });

  // One heading per day.
  const days: { day: string; rows: Row[] }[] = [];
  for (const row of rows || []) {
    const day = new Date(row.at).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" });
    if (!days.length || days[days.length - 1].day !== day) days.push({ day, rows: [] });
    days[days.length - 1].rows.push(row);
  }

  return (
    <div className="page activity-page">
      <h1>Activity</h1>
      <Explain short="Who did what in the shop: refunds, price changes, team changes and sign-ins.">
        Everything here comes from the shop's log, which nobody can edit or delete, you included. Busy entries such as each message sent are left out.
        {me.user.role === "owner" ? " Only you see this page." : ""}
      </Explain>
      <div className="toolbar activity-tools">
        <div className="filters" role="group" aria-label="Kind">
          <button type="button" className={!group ? "on" : ""} onClick={() => setGroup("")}>
            All
          </button>
          {SHOWN.map((id) => (
            <button key={id} type="button" className={group === id ? "on" : ""} onClick={() => setGroup(group === id ? "" : id)}>
              {GROUP_LABEL[id]}
            </button>
          ))}
        </div>
        <select className="input auto" value={person} onChange={(event) => setPerson(event.target.value)} aria-label="Person">
          <option value="">Everyone</option>
          {team.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
      </div>
      <Notice>{error}</Notice>
      {rows === null && !error && <Skeleton kind="list" rows={8} />}
      {rows?.length === 0 && <EmptyState icon="activity" title="Nothing here yet">Try another kind or person.</EmptyState>}
      {days.map((day) => (
        <section key={day.day} className="activity-day">
          <h2>{day.day}</h2>
          <ol className="activity-list">
            {day.rows.map((row) => (
              <li key={row._id} className={`activity-row g-${row.group}`}>
                <span className="activity-time">{new Date(row.at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}</span>
                <span className="activity-text">
                  <strong>{row.who}</strong> {row.text}
                </span>
                <span className="badge">{GROUP_LABEL[row.group] || row.group}</span>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {more && (
        <button className="btn" disabled={busy} onClick={loadMore}>
          {busy ? "Loading…" : "Show older"}
        </button>
      )}
      {rows && rows.length > 0 && <p className="muted small-text">Times are India time. Last entry {when(rows[rows.length - 1].at)}.</p>}
    </div>
  );
}
