// rsvps.run, every 5 minutes: post when it is due, read the reactions, and remind people who haven't replied. Each scheduler
// slice does one unit of work, at most about one Discord request, so it fits the Workers Free plan.
//
// A send is never repeated blindly. The week is marked "sending" first. A refusal from Discord puts it back; anything
// unclear is settled by reading the channel: the message is there, or it certainly never arrived. Only then is it sent again.
import { installationTimeZone, listActiveRosterWithLabels, listLabels, meetingsInLocalDateRange, type D1Database } from "@lancerlogin/module-sdk/api";
import { addReaction, certainlyNotSent, editMessage, findSent, reactionCounts, reactionPath, reactors, reminderThread, sendMessage, uploadIcon, uploadedIcons, type DiscordService } from "./discord.ts";
import { installationId, type Database, type Statement } from "./http.ts";
import { iconImages } from "./icons.ts";
import { compareMeetings, concerns, noneEmoji, planMeetings, postContent, type Planned } from "./post.ts";
import { repliedOn, repliesFor } from "./replies.ts";
import { asPerson, asPost, readSetReplies, readSetups, readWeeks, type Setup, type Week } from "./store.ts";
import { addDays, day, hour, latestSlot, localDate, minute, mondayOf, localInstant, reminderTime } from "./time.ts";

export type JobContext = { readonly db: unknown; readonly services: { readonly discord: DiscordService }; readonly scheduler?: { readonly steps: boolean; readonly cursor?: string } };
type Unit = "worked" | "idle";

/** A little under the job's 5 minutes, so a run that comes a few seconds early still reads. */
const readEvery = 4.5 * minute;
/** Counts can hide one person leaving as another joins, so every icon is read again this often. */
const fullEvery = hour;
const retryAfter = 10 * minute;
const cronUnits = 3;
/** A reminder pings nobody from a list older than this. It is longer than one run of the job and shorter than a retry. */
const staleList = 6 * minute;
/** Mentions in one reminder message, well within Discord's 2,000 characters. */
const perReminder = 60;
const sdk = (db: Database) => db as unknown as D1Database;

export async function rsvpsJob(context: JobContext): Promise<{ more?: boolean; cursor?: string }> {
  // A run often starts after a quiet minute, when Cloudflare has unloaded the Worker and the first slice pays for starting
  // it again. That slice only reads; the work follows a second later.
  if (context.scheduler?.steps && context.scheduler.cursor !== "work") {
    const { setups, weeks } = await read(context.db as Database, Date.now());
    return weeks.length || setups.some((setup) => setup.enabled) ? { more: true, cursor: "work" } : {};
  }
  const units = context.scheduler?.steps === false ? cronUnits : 1;
  for (let index = 0; index < units; index++) if (await step(context.db as Database, context.services.discord, Date.now()) === "idle") return {};
  return context.scheduler?.steps ? { more: true, cursor: "work" } : {};
}

const set = (db: Database, weekId: string, sql: string, ...values: unknown[]) => db.prepare(`UPDATE rsvps_weeks SET ${sql} WHERE installation_id=? AND id=?`).bind(...values, installationId, weekId);
const setMeeting = (db: Database, weekId: string, icon: string, sql: string, ...values: unknown[]) => db.prepare(`UPDATE rsvps_meetings SET ${sql} WHERE installation_id=? AND week_id=? AND icon=?`).bind(...values, installationId, weekId, icon);

/** The time zone, the RSVPs, and the weeks from this one to two weeks ahead. */
async function read(db: Database, now: number): Promise<{ zone?: string; today: string; setups: Setup[]; weeks: Week[] }> {
  // Read together, in one query to Core: the local date is at most a day from the UTC one, so the range is widened by a day.
  const utc = new Date(now).toISOString().slice(0, 10);
  const [zone, setups, near] = await Promise.all([installationTimeZone(sdk(db), installationId).catch(() => undefined), readSetups(db), readWeeks(db, mondayOf(addDays(utc, -1)), addDays(utc, 15))]);
  if (!zone) return { today: utc, setups: [], weeks: [] };
  const today = localDate(now, zone); const [first, last] = [mondayOf(today), addDays(today, 14)];
  return { zone, today, setups, weeks: near.filter((week) => week.weekStart >= first && week.weekStart <= last) };
}

/** One unit of work, highest priority first. */
export async function step(db: Database, discord: DiscordService, now: number): Promise<Unit> {
  const { zone, today, setups, weeks } = await read(db, now);
  if (!zone) return "idle";

  // One setup that can't be planned doesn't stop the others. Core records the failure once nothing else is left to do.
  let failure: unknown;
  for (const setup of setups) if (setup.enabled) {
    try { if (await planDue(db, setup, weeks, zone, today, now) === "worked") return "worked"; } catch (error) { failure ??= error; }
  }
  const enabled = new Set(setups.filter((setup) => setup.enabled).map((setup) => setup.id));
  const active = weeks.filter((week) => (week.test || enabled.has(week.setupId)) && week.state !== "missed");
  // Posts first, then reminders, then reading, so a due post never waits behind another week's reactions.
  if (active.length && await discord.ready()) for (const { run, retry, kind } of units) for (const week of active) {
    if (week[retry] > now) continue;
    try { if (await run(db, discord, week, weeks, zone, today, now) === "worked") return "worked"; }
    catch (error) { await failed(db, discord, week, kind, error, now); return "worked"; }
  }
  if (failure) throw failure;
  return "idle";
}

type Kind = "" | "remind_" | "read_";
/** A send with no clear answer. It is looked for a minute later. */
class UnclearSend extends Error {}

/** Keep the failure for the page and try that kind of work again later. Core's Discord errors are written for people. */
async function failed(db: Database, discord: DiscordService, week: Week, kind: Kind, error: unknown, now: number) {
  const status = discord.providerStatus(error);
  const text = error instanceof UnclearSend ? "Discord didn't confirm the message. RSVPs is checking whether it arrived."
    : status === 404 && week.state === "posted" ? "The post, or its channel, is no longer in Discord." : status === 429 ? "Discord asked RSVPs to slow down. It will try again shortly."
    : error instanceof Error && error.message ? error.message.slice(0, 300) : "Discord could not be reached.";
  await set(db, week.id, `${kind}error=?,${kind}retry_ms=?`, text, now + (error instanceof UnclearSend ? minute : status === 429 ? Math.max(minute, discord.retryAfterMs(error) ?? 0) : retryAfter)).run();
}

/** Plan the setup's post when its time has come: late if need be, but never once the week has started. */
async function planDue(db: Database, setup: Setup, weeks: readonly Week[], zone: string, today: string, now: number): Promise<Unit> {
  const slot = latestSlot(setup.postWeekday, setup.postTime, zone, now);
  if (slot.atMs < setup.sinceMs || today >= slot.weekStart || weeks.some((week) => !week.test && week.setupId === setup.id && week.weekStart === slot.weekStart)) return "idle";
  return await planWeek(db, setup, slot.weekStart, false, now) === "planned" ? "worked" : "idle";
}

/** Save a week and its meetings, ready to post. A week without meetings for these labels isn't saved, so it posts if one is added. */
export async function planWeek(db: Database, setup: Setup, weekStart: string, test: boolean, now: number): Promise<"planned" | "no_meetings" | "attendance_unavailable"> {
  const upcoming = await meetingsInLocalDateRange(sdk(db), installationId, weekStart, addDays(weekStart, 6));
  if (!upcoming) return "attendance_unavailable";
  const { meetings, leftOut } = planMeetings(upcoming.filter((meeting) => Date.parse(meeting.startsAt) > now), setup.labelIds);
  if (!meetings.length) return "no_meetings";
  const id = crypto.randomUUID();
  await db.batch([
    // One post a week: a second plan of the same week changes nothing, and its meetings find no week to join. Nor does a
    // plan made from settings that have just been changed.
    db.prepare(`INSERT OR IGNORE INTO rsvps_weeks(installation_id,id,setup_id,week_start,test,label_ids_json,channel_id,channel_name,message,ping_roles,state,left_out,created_ms)
      SELECT ?,?,?,?,?,?,?,?,?,?,'icons',?,? WHERE EXISTS(SELECT 1 FROM rsvps_setups WHERE installation_id=? AND id=? AND revision=?)`)
      .bind(installationId, id, setup.id, weekStart, test ? 1 : 0, JSON.stringify(setup.labelIds), setup.channelId, setup.channelName, setup.message, setup.pingRoles && !test ? 1 : 0, leftOut, now, installationId, setup.id, setup.revision),
    ...meetings.map((meeting, position) => insertMeeting(db, id, meeting, position, [])),
  ]);
  return "planned";
}

const insertMeeting = (db: Database, weekId: string, meeting: Planned, position: number, late: readonly string[]): Statement =>
  db.prepare("INSERT INTO rsvps_meetings(installation_id,week_id,icon,position,meeting_id,title,local_date,starts_ms,ends_ms,audience_json,late_json) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM rsvps_weeks WHERE installation_id=? AND id=?)")
    .bind(installationId, weekId, meeting.icon, position, meeting.meetingId, meeting.title, meeting.localDate, meeting.startsMs, meeting.endsMs, meeting.audience ? JSON.stringify(meeting.audience) : null, JSON.stringify(late), installationId, weekId);

type UnitFunction = (db: Database, discord: DiscordService, week: Week, weeks: readonly Week[], zone: string, today: string, now: number) => Promise<Unit>;

async function render(db: Database, week: Week, zone: string): Promise<{ content: string; roleIds: string[] }> {
  const labels = await listLabels(sdk(db), installationId);
  const roleIds = week.pingRoles ? week.labelIds.flatMap((id) => labels.find((label) => label.id === id)?.discordRole?.id ?? []) : [];
  return { roleIds, content: postContent({ message: week.message, roleIds, test: week.test, zone, labelIds: week.labelIds, labelNames: new Map(labels.map((label) => [label.id, label.name])), meetings: week.meetings }) };
}

/** Find or upload the next icon the week needs. */
async function iconUnit(db: Database, discord: DiscordService, week: Week): Promise<Unit> {
  const missing = week.meetings.filter((meeting) => !meeting.emojiId && !meeting.removed);
  if (!missing.length) return "idle";
  const client = await discord.client();
  const { applicationId, icons } = await uploadedIcons(client);
  const known = missing.filter((meeting) => icons.has(meeting.icon));
  if (known.length) { await db.batch(known.flatMap((meeting) => [setMeeting(db, week.id, meeting.icon, "emoji_id=?", icons.get(meeting.icon)), rememberIcon(db, meeting.icon, applicationId, icons.get(meeting.icon)!)])); return "worked"; }
  const icon = missing[0]!.icon;
  const emojiId = await uploadIcon(client, applicationId, icon, iconImages[icon]!);
  await db.batch([setMeeting(db, week.id, icon, "emoji_id=?", emojiId), rememberIcon(db, icon, applicationId, emojiId)]);
  return "worked";
}
const rememberIcon = (db: Database, icon: string, applicationId: string, emojiId: string) =>
  db.prepare("INSERT INTO rsvps_icons(installation_id,icon,application_id,emoji_id) VALUES (?,?,?,?) ON CONFLICT(installation_id,icon) DO UPDATE SET application_id=excluded.application_id,emoji_id=excluded.emoji_id").bind(installationId, icon, applicationId, emojiId);

const postUnit: UnitFunction = async (db, discord, week, weeks, zone, today, now) => {
  if (week.state !== "posted" && week.state !== "sending" && (week.test ? now - week.createdMs > hour : today >= week.weekStart)) { await set(db, week.id, "state='missed'").run(); return "worked"; }
  if (week.state === "icons") {
    if (await iconUnit(db, discord, week) === "worked") return "worked";
    await set(db, week.id, "state='ready',error=NULL").run();
    return "worked";
  }
  if (week.state === "ready") {
    const { content, roleIds } = await render(db, week, zone);
    const claimed = await db.prepare("UPDATE rsvps_weeks SET state='sending',sending_ms=?,content=? WHERE installation_id=? AND id=? AND state='ready'").bind(now, content, installationId, week.id).run();
    if (claimed.meta?.changes !== 1) return "worked";
    let messageId: string;
    try { messageId = await sendMessage(await discord.client(), week.channelId, content, { roles: roleIds }, week.id); }
    catch (error) {
      if (!certainlyNotSent(discord, error)) throw new UnclearSend();
      await set(db, week.id, "state='ready'").run();
      throw error;
    }
    await posted(db, week, messageId, zone, now);
    return "worked";
  }
  if (week.state === "sending") {
    // The answer was lost. Give Discord a minute, then look for the message.
    if (now - (week.sendingMs ?? 0) < minute) return "idle";
    const found = await findSent(await discord.client(), week.channelId, week.content ?? "", week.sendingMs ?? 0, new Set(weeks.flatMap((item) => item.messageId ?? [])));
    if (found === "unknown") await set(db, week.id, "unclear=1,error=?,retry_ms=?", "RSVPs can't tell whether this post was sent. Check the channel, then choose Post again if it isn't there.", now + 30 * day).run();
    else if (found === "absent") await set(db, week.id, "state='ready',error=NULL").run();
    else await posted(db, week, found.id, zone, now);
    return "worked";
  }
  // Posted: put each icon under the post, in order, "can't make any" last.
  const next = week.meetings.find((meeting) => !meeting.seeded && !meeting.removed);
  if (next && !next.emojiId) { const unit = await iconUnit(db, discord, week); await textChanged(db, week).run(); return unit; }
  if (next) {
    try { await addReaction(await discord.client(), week.channelId, week.messageId!, reactionPath(next.icon, next.emojiId)); }
    catch (error) {
      // The bot's icon was deleted: find or upload it again next time. The post's text then follows the new one.
      if (discord.providerStatus(error) === 400) await setMeeting(db, week.id, next.icon, "emoji_id=NULL").run();
      throw error;
    }
    await db.batch([setMeeting(db, week.id, next.icon, "seeded=1"), set(db, week.id, "error=NULL")]);
    return "worked";
  }
  if (!week.noneSeeded) { await addReaction(await discord.client(), week.channelId, week.messageId!, reactionPath(null, null)); await set(db, week.id, "none_seeded=1,error=NULL").run(); return "worked"; }
  return "idle";
};

async function posted(db: Database, week: Week, messageId: string, zone: string, now: number) {
  const setup = (await readSetups(db)).find((item) => item.id === week.setupId);
  const due = setup?.remind && !week.test ? reminderTime(now, setup.postTime, setup.remindDays, zone) : null;
  await set(db, week.id, "state='posted',message_id=?,posted_ms=?,synced_ms=?,reminder_state=?,reminder_due_ms=?,unclear=0,error=NULL,retry_ms=0", messageId, now, now, due ? "waiting" : "off", due).run();
}

const weekEnd = (week: Week, zone: string) => localInstant(addDays(week.weekStart, 7), "00:00", zone);
/** The meetings whose answers can still change. */
const ahead = (week: Week, now: number) => week.meetings.filter((meeting) => !meeting.removed && meeting.startsMs > now);

const readUnit: UnitFunction = async (db, discord, week, weeks, zone, _today, now) => {
  // Until the week is over, even when no listed meeting is left: another one can still be added.
  if (week.state !== "posted" || week.test || weekEnd(week, zone) <= now) return "idle";
  // 1. Meetings added, moved, renamed or canceled since the post.
  if (week.syncedMs <= now - readEvery) { await syncMeetings(db, discord, week, weeks, zone, now); return "worked"; }
  // 2. How many reactions each icon has, in one request. A meeting's reactions are fixed once it starts.
  if (week.countedMs < week.syncedMs) {
    if (!ahead(week, now).length) { await set(db, week.id, "counted_ms=?,none_read=0,read_error=NULL", now).run(); return "worked"; }
    const counts = await reactionCounts(await discord.client(), week.channelId, week.messageId!);
    const full = week.fullMs <= now - fullEvery || (week.reminderState === "waiting" && (week.reminderDueMs ?? 0) <= now && week.fullMs < readFrom(week));
    const changed = week.meetings.filter((meeting) => meeting.emojiId && !meeting.removed && meeting.startsMs > now && (full || (counts.get(meeting.emojiId) ?? 0) !== meeting.count));
    const none = counts.get(noneEmoji) ?? 0; const readNone = full || none !== week.noneCount;
    await db.batch([
      ...changed.map((meeting) => setMeeting(db, week.id, meeting.icon, "read_needed=1,count=?", counts.get(meeting.emojiId!) ?? 0)),
      set(db, week.id, `counted_ms=?,none_count=?,none_read=?${full ? ",full_ms=?" : ""}${changed.length || readNone ? "" : ",checked_ms=?"},read_error=NULL`, now, none, readNone ? 1 : 0, ...(full ? [now] : []), ...(changed.length || readNone ? [] : [now])),
    ]);
    return "worked";
  }
  // 3. Who reacted, one icon at a time.
  const next = week.meetings.find((meeting) => meeting.readNeeded);
  if (!next && !week.noneRead) return "idle";
  const people = await reactors(await discord.client(), week.channelId, week.messageId!, next ? reactionPath(next.icon, next.emojiId) : reactionPath(null, null));
  const last = next ? !week.noneRead && week.meetings.filter((meeting) => meeting.readNeeded).length === 1 : true;
  await db.batch([
    next ? setMeeting(db, week.id, next.icon, "users_json=?,read_needed=0", JSON.stringify(people)) : set(db, week.id, "none_users_json=?,none_read=0", JSON.stringify(people)),
    ...(last ? [set(db, week.id, "checked_ms=counted_ms,read_error=NULL,synced_ms=CASE WHEN adding=1 THEN 0 ELSE synced_ms END")] : []),
  ]);
  return "worked";
};

const people = async (db: Database, zone: string, now: number) => (await listActiveRosterWithLabels(sdk(db), installationId, localDate(now, zone))).map(asPerson);

/** Marks the post's text to be checked at the next reading. */
const textChanged = (db: Database, week: Week) => set(db, week.id, "synced_ms=0");
/** The text is checked when something in it changed, and once an hour for a renamed label or a new time zone. */
const textDue = (week: Week, now: number) => week.syncedMs === 0 || Math.floor(week.syncedMs / hour) !== Math.floor(now / hour);

async function syncMeetings(db: Database, discord: DiscordService, week: Week, weeks: readonly Week[], zone: string, now: number) {
  const upcoming = await meetingsInLocalDateRange(sdk(db), installationId, week.weekStart, addDays(week.weekStart, 6));
  if (!upcoming) { await set(db, week.id, "synced_ms=?", now).run(); return; }
  // Keep what "can't make any" said when each meeting started, before the reactions are read again.
  const starting = week.meetings.filter((meeting) => meeting.startsMs <= now && !meeting.noneAtStart);
  if (starting.length) { await db.batch(starting.map((meeting) => setMeeting(db, week.id, meeting.icon, "none_at_start_json=?", JSON.stringify(week.noneUsers.map((user) => user.id))))); return; }
  // A meeting that has started stays as it was asked; one added after it started is never asked about.
  const started = new Set(week.meetings.filter((meeting) => meeting.startsMs <= now).map((meeting) => meeting.icon));
  const known = new Set(week.meetings.map((meeting) => meeting.meetingId));
  const change = compareMeetings(week.meetings, upcoming.filter((meeting) => known.has(meeting.id) || Date.parse(meeting.startsAt) > now), week.labelIds);
  const edits = change.updated.filter((meeting) => {
    const row = week.meetings.find((item) => item.icon === meeting.icon)!;
    return !started.has(meeting.icon) && (row.title !== meeting.title || row.startsMs !== meeting.startsMs || row.endsMs !== meeting.endsMs || JSON.stringify(row.audience) !== JSON.stringify(meeting.audience));
  });
  const removed = change.removed.filter((icon) => !started.has(icon));
  // Read the reactions once more before adding a meeting, so everyone who had replied by now is known.
  if (change.added.length && !week.adding && ahead(week, now).length) { await set(db, week.id, "adding=1,synced_ms=?,full_ms=0", now).run(); return; }
  const late = new Map<string, string[]>();
  if (change.added.length) {
    const [replies, roster] = [await readSetReplies(db, week.weekStart), await people(db, zone, now)];
    const replied = weeks.filter((item) => item.weekStart === week.weekStart && item.state === "posted" && !item.test).map((item) => ({ item, ids: repliedOn(asPost(item, replies), roster, now) }));
    // A reply on another post counts too, when that post asks about the meeting as well.
    for (const meeting of change.added) late.set(meeting.icon, [...new Set(replied.filter(({ item }) => concerns(meeting.audience, item.labelIds)).flatMap(({ ids }) => ids))]);
  }
  const statements = [
    ...edits.map((meeting) => setMeeting(db, week.id, meeting.icon, "title=?,starts_ms=?,ends_ms=?,audience_json=?", meeting.title, meeting.startsMs, meeting.endsMs, meeting.audience ? JSON.stringify(meeting.audience) : null)),
    ...removed.map((icon) => setMeeting(db, week.id, icon, "removed=1,read_needed=0")),
    ...change.added.map((meeting, index) => insertMeeting(db, week.id, meeting, week.meetings.length + index, late.get(meeting.icon) ?? [])),
  ];
  if (statements.length || change.leftOut !== week.leftOut) { await db.batch([...statements, set(db, week.id, `left_out=?${statements.length ? ",synced_ms=0" : ""}`, change.leftOut)]); if (statements.length) return; }
  // The rows are current: bring the post's text in line with them. An added meeting's icon is found or uploaded first.
  if (!textDue(week, now)) { await set(db, week.id, "synced_ms=?,adding=0,read_error=NULL", now).run(); return; }
  const { content } = await render(db, week, zone);
  if (content !== week.content) await editMessage(await discord.client(), week.channelId, week.messageId!, content);
  await set(db, week.id, "synced_ms=?,adding=0,read_error=NULL,content=?", now, content).run();
}

/** The oldest reading a reminder may use: one made after it came due, and after its list last went stale. */
const readFrom = (week: Week) => Math.max(week.reminderDueMs ?? 0, week.reminderFreshMs);

const reminderUnit: UnitFunction = async (db, discord, week, weeks, zone, _today, now) => {
  if (week.state !== "posted" || week.test) return "idle";
  const { reminderState: state, reminderDueMs: due } = week;
  if (state === "waiting" || state === "thread" || state === "ready") {
    if (state === "waiting" && (due === null || due > now)) return "idle";
    if (!ahead(week, now).length) { await set(db, week.id, "reminder_state=?,remind_error=NULL", week.reminderIndex ? "sent" : "none").run(); return "worked"; }
    // Held up since the list was made: people may have replied, so make it again.
    if (state !== "waiting" && week.reminderListedMs < now - staleList) { await set(db, week.id, "reminder_state='waiting',reminder_fresh_ms=?", now).run(); return "worked"; }
  }
  if (state === "waiting") {
    const from = readFrom(week);
    // Read every icon after the reminder came due, so nobody who has just replied is pinged. Every post for the week counts.
    const same = weeks.filter((item) => item.weekStart === week.weekStart && item.state === "posted" && !item.test);
    if (week.fullMs < from || week.checkedMs < week.fullMs || week.meetings.some((meeting) => meeting.readNeeded) || week.noneRead) {
      if (week.syncedMs > now - readEvery && week.countedMs >= week.syncedMs && week.fullMs < from && !week.meetings.some((meeting) => meeting.readNeeded) && !week.noneRead) { await set(db, week.id, "synced_ms=0").run(); return "worked"; }
      return "idle";
    }
    const replies = await readSetReplies(db, week.weekStart);
    const posts = same.map((item) => asPost(item, replies));
    const targets = repliesFor(posts.find((post) => post.id === week.id)!, posts, await people(db, zone, now), now).filter((reply) => reply.remind && reply.person.discordUserId).map((reply) => reply.person.discordUserId!);
    // Anyone already pinged, in an earlier message of this reminder, stays in front and isn't pinged again.
    const pinged = week.reminderTargets.slice(0, week.reminderIndex);
    const list = [...new Set([...pinged, ...targets])];
    await set(db, week.id, "reminder_state=?,remind_error=NULL,reminder_listed_ms=?,reminder_targets_json=?", list.length > pinged.length ? week.threadId ? "ready" : "thread" : pinged.length ? "sent" : "none", now, JSON.stringify(list)).run();
    return "worked";
  }
  if (state === "thread") {
    const threadId = await reminderThread(discord, await discord.client(), week.channelId, week.messageId!);
    await set(db, week.id, "reminder_state='ready',remind_error=NULL,thread_id=?", threadId).run();
    return "worked";
  }
  if (state !== "ready" && state !== "sending") return "idle";
  const client = await discord.client();
  const users = week.reminderTargets.slice(week.reminderIndex, week.reminderIndex + perReminder);
  const content = `${users.map((id) => `<@${id}>`).join(" ")} we still need your reply for ${localDate(due ?? now, zone) >= week.weekStart ? "this" : "next"} week. React on [the weekly post](https://discord.com/channels/${client.guildId}/${week.channelId}/${week.messageId}), or use ${noneEmoji} if you can't make any.`;
  const next = week.reminderIndex + users.length;
  const sent = () => set(db, week.id, "reminder_state=?,reminder_index=?,reminder_sent_ms=?,remind_error=NULL", next >= week.reminderTargets.length ? "sent" : "ready", next, now).run();
  if (state === "ready") {
    const claimed = await db.prepare("UPDATE rsvps_weeks SET reminder_state='sending',sending_ms=? WHERE installation_id=? AND id=? AND reminder_state='ready' AND reminder_index=?").bind(now, installationId, week.id, week.reminderIndex).run();
    if (claimed.meta?.changes !== 1) return "worked";
    try { await sendMessage(client, week.threadId!, content, { users }, `${week.reminderIndex}-${week.id}`); }
    catch (error) {
      if (!certainlyNotSent(discord, error)) throw new UnclearSend();
      await set(db, week.id, "reminder_state='ready'").run();
      throw error;
    }
    await sent();
    return "worked";
  }
  if (now - (week.sendingMs ?? 0) < minute) return "idle";
  const found = await findSent(client, week.threadId!, content, week.sendingMs ?? 0);
  // When it can't be known, leave it: a missing reminder is better than a second ping.
  if (found === "absent") await set(db, week.id, "reminder_state='ready'").run(); else await sent();
  return "worked";
};

const units = [
  { run: postUnit, retry: "retryMs", kind: "" }, { run: reminderUnit, retry: "remindRetryMs", kind: "remind_" }, { run: readUnit, retry: "readRetryMs", kind: "read_" },
] as const satisfies readonly { run: UnitFunction; retry: keyof Week; kind: Kind }[];
