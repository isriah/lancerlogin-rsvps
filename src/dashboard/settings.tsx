// /settings/rsvps, for Admins: each RSVP's labels, channel, schedule and reminder, and the checks before it can ping.
import { useEffect, useId, useState } from "react";
import { LabelChip } from "@lancerlogin/module-sdk/dashboard";
import { RequestError, errorText, request, root } from "./http.ts";
import { asksText, checkList, messageLimit, newSetup, nextText, setupTitle, weekdays, type Channel, type ChecksReply, type SettingsReply, type Setup, type SetupFields } from "./model.ts";
import { DayIcon, Dialog, Notice, Pill, type NoticeValue } from "./ui.tsx";

const settingsPath = `${root}/settings`;

export function RsvpsSettings() {
  const [reply, setReply] = useState<SettingsReply>();
  const [channels, setChannels] = useState<{ list?: readonly Channel[]; error?: string }>({});
  const [notice, setNotice] = useState<NoticeValue>();
  const [adding, setAdding] = useState(false);
  const load = async () => {
    setNotice(undefined);
    try { setReply(await request<SettingsReply>(settingsPath)); } catch (error) { setNotice({ tone: "error", text: errorText(error, "RSVP settings could not be loaded."), key: Date.now() }); }
  };
  const loadChannels = async () => { setChannels({}); try { setChannels({ list: (await request<{ channels: Channel[] }>(`${settingsPath}/channels`)).channels }); } catch (error) { setChannels({ error: errorText(error, "The Discord channels could not be loaded.") }); } };
  useEffect(() => { void load(); void loadChannels(); }, []);
  // Follow a test post until it is out.
  const testing = Boolean(reply?.setups.some((setup) => setup.test && !["posted", "missed"].includes(setup.test.state) && !setup.test.error));
  useEffect(() => { if (!testing) return; const timer = setInterval(() => { request<SettingsReply>(settingsPath).then(setReply, () => undefined); }, 2_000); return () => clearInterval(timer); }, [testing]);

  if (!reply) return <div className="page-stack"><div className="page-intro"><h1>RSVPs</h1></div>{notice ? <Notice notice={notice} action={<button className="ui-button" type="button" onClick={() => void load()}>Try again</button>} /> : <p role="status">Loading RSVP settings...</p>}</div>;
  const shared = { reply, channels, onReply: setReply, onReload: load, onReloadChannels: loadChannels };
  return <div className="page-stack">
    <div className="page-intro"><h1>RSVPs</h1></div>
    {reply.setups.map((setup) => <SetupCards key={setup.id} setup={setup} {...shared} />)}
    {adding || !reply.setups.length ? <SetupCards key="new" {...shared} onDone={() => setAdding(false)} /> : <div><button className="ui-button" type="button" onClick={() => setAdding(true)}>Add another RSVP</button></div>}
  </div>;
}

const fields = (setup: Setup): SetupFields => ({ enabled: setup.enabled, labelIds: [...setup.labelIds], channelId: setup.channelId, postWeekday: setup.postWeekday, postTime: setup.postTime, message: setup.message, pingRoles: setup.pingRoles, remind: setup.remind, remindDays: setup.remindDays });

function SetupCards({ setup, reply, channels, onReply, onReload, onReloadChannels, onDone }: { setup?: Setup; reply: SettingsReply; channels: { list?: readonly Channel[]; error?: string }; onReply: (reply: SettingsReply) => void; onReload: () => Promise<void>; onReloadChannels: () => Promise<void>; onDone?: () => void }) {
  const id = useId();
  const [draft, setDraft] = useState<SetupFields>(() => setup ? fields(setup) : newSetup());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<NoticeValue>(); const [invalid, setInvalid] = useState<string>(); const [stale, setStale] = useState(false);
  const [checks, setChecks] = useState<ChecksReply>(); const [checkError, setCheckError] = useState<string>();
  const [removing, setRemoving] = useState(false);
  useEffect(() => { if (setup) setDraft(fields(setup)); }, [setup?.revision]);
  const labelKey = draft.labelIds.join(",");
  useEffect(() => {
    if (!draft.channelId) { setChecks(undefined); return; }
    let current = true; setCheckError(undefined);
    request<ChecksReply>(`${settingsPath}/checks?channel=${draft.channelId}&labels=${labelKey}`).then((next) => { if (current) setChecks(next); }, (error) => { if (current) { setChecks(undefined); setCheckError(errorText(error, "The Discord checks could not be made.")); } });
    return () => { current = false; };
  }, [draft.channelId, labelKey]);

  async function send(path: string, method: "POST" | "PUT" | "DELETE", body: unknown, success: string) {
    setBusy(true); setNotice(undefined); setInvalid(undefined); setStale(false);
    try { onReply(await request<SettingsReply>(`${settingsPath}/setups${path}`, method, body)); if (success) setNotice({ tone: "success", text: success, key: Date.now() }); return true; }
    catch (error) {
      if (error instanceof RequestError) { setInvalid(error.field); setStale(error.code === "stale"); }
      setNotice({ tone: "error", text: errorText(error, "That did not work. Try again."), key: Date.now() }); return false;
    } finally { setBusy(false); }
  }
  const change = (part: Partial<SetupFields>) => setDraft({ ...draft, ...part });
  const save = async (next: SetupFields, success: string) => { if (setup) await send(`/${setup.id}`, "PUT", { ...next, revision: setup.revision }, success); else if (await send("", "POST", next, "")) onDone?.(); };
  const bad = (field: string) => invalid === field || undefined;
  const free = reply.labels.filter((label) => label.active && !draft.labelIds.includes(label.id));
  const changed = !setup || JSON.stringify(fields(setup)) !== JSON.stringify(draft);
  const icons = checks?.icons ?? reply.icons.filter((icon) => icon.length === 2);
  const list = checkList(draft, reply, checks);
  const known = channels.list?.some((channel) => channel.id === draft.channelId);

  return <>
    <section className="ui-card rs-stack" aria-labelledby={`${id}title`}>
      <div className="rs-head"><h2 id={`${id}title`}>{setupTitle(draft.labelIds, reply.labels)}</h2>{setup && <Pill label={setup.enabled ? "On" : "Off"} tone={setup.enabled ? "success" : undefined} />}</div>
      <div className="rs-grid">
        <div className="rs-field"><strong id={`${id}labels`}>Ask people with these labels</strong><div className="rs-pick" role="group" aria-labelledby={`${id}labels`} data-invalid={bad("labelIds")}>
          {draft.labelIds.map((labelId) => { const label = reply.labels.find((item) => item.id === labelId); return <span className="rs-picked" key={labelId}><LabelChip color={label?.color ?? null} name={label?.name ?? "Deleted label"} /><button type="button" aria-label={`Remove ${label?.name ?? "label"}`} onClick={() => change({ labelIds: draft.labelIds.filter((item) => item !== labelId) })}>×</button></span>; })}
          {free.length > 0 && <select className="ui-control ui-native-select" aria-label="Add label" value="" onChange={(event) => event.target.value && change({ labelIds: [...draft.labelIds, event.target.value] })}><option value="">Add label</option>{free.map((label) => <option key={label.id} value={label.id}>{label.name}</option>)}</select>}
        </div></div>
        <div className="rs-field"><label htmlFor={`${id}channel`}><strong>Discord channel</strong></label>
          <select id={`${id}channel`} className="ui-control ui-native-select" value={draft.channelId} aria-invalid={bad("channelId")} onChange={(event) => change({ channelId: event.target.value })}>
            <option value="">Choose a channel</option>{setup && draft.channelId === setup.channelId && !known && <option value={setup.channelId}>#{setup.channelName}</option>}
            {channels.list?.map((channel) => <option key={channel.id} value={channel.id}>#{channel.name}{channel.category ? ` (${channel.category})` : ""}</option>)}
          </select>
          {channels.error && <p className="rs-error">{channels.error} <button className="ui-button" type="button" onClick={() => void onReloadChannels()}>Try again</button></p>}</div>
        <div className="rs-field"><label htmlFor={`${id}day`}><strong>Post every</strong></label><select id={`${id}day`} className="ui-control ui-native-select" value={draft.postWeekday} onChange={(event) => change({ postWeekday: Number(event.target.value) })}>{weekdays.map((name, index) => <option key={name} value={index}>{name}</option>)}</select></div>
        <div className="rs-field"><label htmlFor={`${id}time`}><strong>At</strong></label><input id={`${id}time`} className="ui-control" type="time" required value={draft.postTime} aria-invalid={bad("postTime")} onChange={(event) => change({ postTime: event.target.value })} /></div>
      </div>
      <div className="rs-field"><label htmlFor={`${id}message`}><strong>Message</strong></label><textarea id={`${id}message`} className="ui-control" rows={2} maxLength={messageLimit} value={draft.message} aria-invalid={bad("message")} onChange={(event) => change({ message: event.target.value })} /></div>
      <label className="rs-check"><input type="checkbox" checked={draft.pingRoles} onChange={(event) => change({ pingRoles: event.target.checked })} /><span>Ping the linked Discord {draft.labelIds.length > 1 ? "roles" : "role"} on the first post</span></label>
      <label className="rs-check"><input type="checkbox" checked={draft.remind} onChange={(event) => change({ remind: event.target.checked })} /><span>Remind people who haven't replied</span></label>
      {draft.remind && <div className="rs-grid"><div className="rs-field"><label htmlFor={`${id}days`}><strong>Days after the first post</strong></label><input id={`${id}days`} className="ui-control" type="number" inputMode="numeric" min={1} max={6} value={Number.isNaN(draft.remindDays) ? "" : draft.remindDays} aria-invalid={bad("remindDays")} onChange={(event) => change({ remindDays: event.target.value === "" ? Number.NaN : Number(event.target.value) })} /></div></div>}
      {draft.labelIds.length > 0 && <p className="rs-muted">{asksText(draft.labelIds, reply.labels, reply.people)}</p>}
      {setup?.enabled && !changed && <p className="rs-muted">{nextText(setup, reply.timeZone)}</p>}
      {setup?.test && <p className="rs-muted" role="status">{setup.test.error ?? (setup.test.state === "posted" ? "The test is posted." : setup.test.state === "missed" ? "The test could not be posted." : "The test is being posted...")}</p>}
      <Notice notice={notice} action={stale ? <button className="ui-button" type="button" onClick={() => void onReload()}>Reload</button> : undefined} />
      <div className="module-actions">
        <button className="ui-button ui-button--primary" type="button" disabled={busy || !changed} onClick={() => void save(draft, "Settings saved.")}>{busy ? "Saving..." : setup ? "Save" : "Turn on"}</button>
        {setup && <button className="ui-button" type="button" disabled={busy || changed} onClick={() => void send(`/${setup.id}/test`, "POST", {}, "")}>Post a test without pings</button>}
        {setup && <button className="ui-button" type="button" disabled={busy || changed} onClick={() => void save({ ...draft, enabled: !setup.enabled }, setup.enabled ? "RSVPs turned off." : "RSVPs turned on.")}>{setup.enabled ? "Turn off" : "Turn on"}</button>}
        {setup && !setup.enabled && <button className="ui-button ui-button--danger" type="button" disabled={busy} onClick={() => setRemoving(true)}>Delete</button>}
        {!setup && onDone && reply.setups.length > 0 && <button className="ui-button" type="button" disabled={busy} onClick={onDone}>Cancel</button>}
      </div>
    </section>
    {(draft.labelIds.length > 0 || draft.channelId) && <section className="ui-card rs-stack"><h2>Before it can ping</h2>
      {checkError && <p className="rs-error">{checkError}</p>}
      {list.map((item) => <div className="rs-head" key={item.text}><span>{item.text}</span><Pill label={item.pill} tone={item.tone} /></div>)}
      {checks?.channel && <div className="rs-head"><span className="rs-row">{icons.length ? <>Calendar icons uploaded to your bot {icons.map((icon) => <DayIcon icon={icon} key={icon} />)}</> : "Calendar icons are uploaded to your bot with the first post"}</span><Pill label="Ready" tone="success" /></div>}
    </section>}
    {removing && setup && <Dialog title={`Delete ${setupTitle(setup.labelIds, reply.labels)}?`} busy={busy} onClose={() => setRemoving(false)}>
      <p>This permanently deletes its settings and every week's replies in LancerLogin. Messages already in Discord stay there.</p>
      <div className="dialog-actions rs-row"><button className="ui-button ui-button--danger" type="button" disabled={busy} onClick={() => void send(`/${setup.id}`, "DELETE", undefined, "").then(() => setRemoving(false))}>Delete</button><button className="ui-button" type="button" disabled={busy} onClick={() => setRemoving(false)}>Cancel</button></div>
    </Dialog>}
  </>;
}
