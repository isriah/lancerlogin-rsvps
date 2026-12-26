// /rsvps: a week's replies, for Admins and Operators with the capability.
import { Fragment, useEffect, useRef, useState } from "react";
import { AppLink, LabelChip, type DashboardNavigate, type DashboardRole } from "@lancerlogin/module-sdk/dashboard";
import { errorText, request, root } from "./http.ts";
import { cardTitle, checkedText, coming, iconText, meetingOrder, reactionsOpen, reminderText, shortDay, showsTitle, statusNote, statusText, statusTone, weekTitle, when, type Answer, type PageReply, type Post, type PostPerson } from "./model.ts";
import { DayIcon, Dialog, Notice, Pill, type NoticeValue } from "./ui.tsx";

/** Every 2 seconds while work is under way, for the first minute of it. */
const refreshEvery = 60_000, readingEvery = 2_000, readingFor = 60_000;

export function RsvpsPage({ role, navigate }: { role: DashboardRole; navigate: DashboardNavigate }) {
  const [week, setWeek] = useState<string>();
  const [reply, setReply] = useState<PageReply>();
  const [notice, setNotice] = useState<NoticeValue>();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ post: Post; person: PostPerson }>();
  const latest = useRef(0);
  const load = async (quiet = false) => {
    const turn = ++latest.current;
    try { const next = await request<PageReply>(`${root}${week ? `?week=${week}` : ""}`); if (turn === latest.current) { setReply(next); if (!quiet) setNotice(undefined); } }
    catch (error) { if (turn === latest.current && !quiet) setNotice({ tone: "error", text: errorText(error, "RSVPs could not be loaded."), key: Date.now() }); }
  };
  useEffect(() => { void load(); }, [week]);
  const reading = Boolean(reply?.posts.some((post) => !post.error && (post.reading || ["icons", "ready", "sending"].includes(post.state))));
  useEffect(() => {
    const started = Date.now(); let timer: ReturnType<typeof setTimeout>;
    const next = () => { timer = setTimeout(() => { if (!document.hidden) void load(true); next(); }, reading && Date.now() - started < readingFor ? readingEvery : refreshEvery); };
    next();
    return () => clearTimeout(timer);
  }, [week, reading]);

  async function act(path: string, method: "POST" | "PUT", body: unknown, success: string) {
    setBusy(true); setNotice(undefined); latest.current += 1;
    try { setReply(await request<PageReply>(`${root}${path}`, method, body)); setNotice({ tone: "success", text: success, key: Date.now() }); return true; }
    catch (error) { setNotice({ tone: "error", text: errorText(error, "That did not work. Try again."), key: Date.now() }); return false; }
    finally { setBusy(false); }
  }

  return <div className="page-stack">
    <div className="page-intro"><h1>RSVPs</h1></div>
    <Notice notice={notice} action={notice?.tone === "error" && !reply ? <button className="ui-button" type="button" onClick={() => void load()}>Try again</button> : undefined} />
    {!reply ? !notice && <p role="status">Loading RSVPs...</p> : <>
      <div className="rs-head"><h2>{weekTitle(reply.weekStart)}</h2><div className="rs-row">
        <button className="ui-button" type="button" onClick={() => setWeek(reply.previous)}>← Previous</button>
        <button className="ui-button" type="button" disabled={!reply.next} onClick={() => reply.next && setWeek(reply.next)}>Next →</button>
      </div></div>
      {!reply.posts.length && <section className="ui-card rs-stack"><p>No RSVPs were posted for this week.</p>{!reply.configured && role === "admin" && <p><AppLink href="/settings/rsvps" navigate={navigate}>Set up RSVPs</AppLink></p>}</section>}
      {reply.posts.map((post) => <PostSection key={post.id} post={post} timeZone={reply.timeZone} busy={busy} act={act} onEdit={(person) => setEditing({ post, person })} />)}
    </>}
    {editing && <ReplyDialog post={editing.post} person={editing.person} busy={busy} onClose={() => setEditing(undefined)}
      onSave={async (meetingIds) => { if (await act(`/weeks/${editing.post.id}/replies`, "PUT", { memberId: editing.person.id, meetingIds }, meetingIds ? `Reply set for ${editing.person.name}.` : `${editing.person.name}'s Discord reactions count again.`)) setEditing(undefined); }} />}
  </div>;
}

type Act = (path: string, method: "POST" | "PUT", body: unknown, success: string) => Promise<boolean>;

function PostSection({ post, timeZone, busy, act, onEdit }: { post: Post; timeZone: string; busy: boolean; act: Act; onEdit: (person: PostPerson) => void }) {
  const [label, setLabel] = useState<string>();
  const meetings = meetingOrder(post.meetings); const several = post.labels.length > 1;
  const replied = post.people.filter((person) => statusTone(person.status) === "success").length;
  const shown = label ? post.people.filter((person) => person.labelIds.includes(label)) : post.people;
  const open = reactionsOpen(post, Date.now()); const reminder = reminderText(post, timeZone);
  return <Fragment>
    <section className="ui-card rs-stack" aria-label={`${post.labels.map((item) => item.name).join(" and ")} RSVPs`}>
      <div className="rs-row">{post.labels.map((item) => <LabelChip key={item.id} color={item.color} name={item.name} />)}</div>
      {post.error && <p className="ui-status settings-notice rs-notice" data-tone="error" role="alert"><span>{post.error}</span>{post.unclearSend && <button className="ui-button" type="button" disabled={busy} onClick={() => void act(`/weeks/${post.id}/post`, "POST", {}, "The post is being sent again.")}>Post again</button>}</p>}
      {post.leftOut > 0 && <p className="ui-status settings-notice rs-notice" data-tone="warning">{post.leftOut === 1 ? "1 meeting was" : `${post.leftOut} meetings were`} left out of the post. It fits 3 meetings a day.</p>}
      {post.state !== "posted" ? <p>{post.state === "missed" ? "This week's post was never sent." : "This week's post is being sent."}</p> : <>
        <div className="rs-days">{meetings.map((meeting) => <div className="rs-day" key={meeting.id}>
          <span>{cardTitle(meeting, timeZone)}</span>{showsTitle(meeting, meetings) && <span>{meeting.title}</span>}
          <strong>{coming(post, meeting.id)}</strong><span>coming</span>
          {several && <dl>{post.labels.filter((item) => !meeting.audience || meeting.audience.includes(item.id)).map((item) => <div key={item.id}><dt>{item.name}</dt><dd>{coming(post, meeting.id, item.id)}</dd></div>)}</dl>}
        </div>)}</div>
        <div className="rs-head"><p><strong>{replied} of {post.people.length} replied.</strong> {reminder}</p>{open && <div className="rs-row">
          <button className="ui-button" type="button" disabled={busy || post.reading} onClick={() => void act(`/weeks/${post.id}/check`, "POST", {}, "Checking reactions.")}>{post.reading ? "Checking..." : "Check reactions now"}</button>
          {["off", "waiting", "none"].includes(post.reminder.state) && post.reminder.people > 0 && <button className="ui-button" type="button" disabled={busy} onClick={() => void act(`/weeks/${post.id}/remind`, "POST", {}, "The reminder is being sent.")}>Send reminder now</button>}
        </div>}</div>
        <p className="rs-muted">Posted in #{post.channel} {post.postedMs ? when(post.postedMs, timeZone) : ""}. {checkedText(post, Date.now())}</p>
      </>}
    </section>
    {post.state === "posted" && <section className="ui-card rs-stack" aria-label="Replies">
      <div className="rs-head"><h2>Replies</h2>{several && <div className="rs-row" role="group" aria-label="Show">
        <button className={`ui-button${label ? "" : " ui-button--primary"}`} type="button" aria-pressed={!label} onClick={() => setLabel(undefined)}>Everyone {post.people.length}</button>
        {post.labels.map((item) => <button key={item.id} className={`ui-button${label === item.id ? " ui-button--primary" : ""}`} type="button" aria-pressed={label === item.id} onClick={() => setLabel(item.id)}>{item.name} {post.people.filter((person) => person.labelIds.includes(item.id)).length}</button>)}
      </div>}</div>
      {shown.length ? <div className="rs-scroll"><table className="ui-table rs-table"><thead><tr><th scope="col">Name</th>{several && <th scope="col">Labels</th>}{meetings.map((meeting) => <th scope="col" className="rs-center" key={meeting.id}>{shortDay(meeting)}</th>)}<th scope="col">Reply</th><td /></tr></thead>
        <tbody>{shown.map((person) => <tr key={person.id}><td><strong>{person.name}</strong></td>
          {several && <td><span className="label-chip-list">{post.labels.filter((item) => person.labelIds.includes(item.id)).map((item) => <LabelChip key={item.id} color={item.color} name={item.name} />)}</span></td>}
          {meetings.map((meeting) => <td className="rs-center" key={meeting.id}><AnswerMark answer={person.answers[meeting.id] ?? "not_asked"} /></td>)}
          <td><Pill label={statusText[person.status]} tone={statusTone(person.status)} />{statusNote(person) && <span className="rs-note">{statusNote(person)}</span>}</td>
          <td><button className="ui-button" type="button" aria-label={`Set reply for ${person.name}`} onClick={() => onEdit(person)}>Set reply</button></td></tr>)}</tbody></table></div> : <p>Nobody has these labels.</p>}
    </section>}
    {post.unpaired.length > 0 && <section className="ui-card rs-stack"><h2>Reactions from unpaired accounts</h2><ul className="rs-list">{post.unpaired.map((person, index) => <li key={index}><strong>{person.name}</strong> <span className="rs-muted">{iconText(person.icons)}</span></li>)}</ul></section>}
  </Fragment>;
}

function AnswerMark({ answer }: { answer: Answer }) {
  if (answer === "not_asked") return <span className="rs-muted rs-small">Not asked</span>;
  const [mark, label, tone] = answer === "coming" ? ["✓", "Coming", "rs-yes"] : answer === "not_coming" ? ["–", "Not coming", "rs-muted"] : ["?", "No reply", "rs-muted"];
  return <span role="img" aria-label={label} className={tone}>{mark}</span>;
}

function ReplyDialog({ post, person, busy, onClose, onSave }: { post: Post; person: PostPerson; busy: boolean; onClose: () => void; onSave: (meetingIds: string[] | null) => void }) {
  // A meeting added after this person replied can be answered here too.
  const labels = new Set(person.labelIds);
  const meetings = meetingOrder(post.meetings).filter((meeting) => !meeting.audience || meeting.audience.some((id) => labels.has(id)));
  const [chosen, setChosen] = useState<readonly string[]>(() => meetings.filter((meeting) => person.answers[meeting.id] === "coming").map((meeting) => meeting.id));
  return <Dialog title={`Set reply for ${person.name}`} busy={busy} onClose={onClose}>
    <fieldset className="rs-choices"><legend>Coming to</legend>{meetings.map((meeting) => <label key={meeting.id}><input type="checkbox" checked={chosen.includes(meeting.id)} onChange={(event) => setChosen(event.target.checked ? [...chosen, meeting.id] : chosen.filter((id) => id !== meeting.id))} /><DayIcon icon={meeting.icon} /><span>{shortDay(meeting)} · {meeting.title}</span></label>)}</fieldset>
    <div className="dialog-actions rs-row">
      <button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={() => onSave([...chosen])}>{busy ? "Saving..." : chosen.length ? "Save reply" : "Save as can't make any"}</button>
      {person.setHere && <button className="ui-button" type="button" disabled={busy} onClick={() => onSave(null)}>Use Discord reactions</button>}
      <button className="ui-button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
    </div>
  </Dialog>;
}
