// rsvps.run, every 5 minutes: post when it is due, read the reactions, and remind people who haven't replied. Each scheduler
// slice does one unit of work, at most about one Discord request, so it fits the Workers Free plan.
//
// A send is never repeated blindly. The week is marked "sending" first. A refusal from Discord puts it back; anything
// unclear is settled by reading the channel: the message is there, or it certainly never arrived. Only then is it sent again.
import { installationTimeZone, listActiveRosterWithLabels, listLabels, meetingsInLocalDateRange, type D1Database } from "@lancerlogin/module-sdk/api";
import { addReaction, certainlyNotSent, editMessage, findSent, reactionCounts, reactionPath, reactors, reminderThread, sendMessage, uploadIcon, uploadedIcons, type DiscordService } from "./discord.ts";
import { installationId, type Database, type Statement } from "./http.ts";
import { iconImages } from "./icons.ts";
import { compareMeetings, noneEmoji, planMeetings, postContent, type Planned } from "./post.ts";
import { repliedOn, repliesFor } from "./replies.ts";
import { asPerson, asPost, readSetReplies, readSetups, readWeeks, type Setup, type Week } from "./store.ts";
import { addDays, day, hour, latestSlot, localDate, minute, mondayOf, reminderTime } from "./time.ts";

export type JobContext = { readonly db: unknown; readonly services: { readonly discord: DiscordService }; readonly scheduler?: { readonly steps: boolean } };
type Unit = "worked" | "idle";

/** A little under the job's 5 minutes, so a run that comes a few seconds early still reads. */
const readEvery = 4.5 * minute;
/** Counts can hide one person leaving as another joins, so every icon is read again this often. */
const fullEvery = hour;
const retryAfter = 10 * minute;
const cronUnits = 6;
/** Mentions in one reminder message, well within Discord's 2,000 characters. */
const perReminder = 60;
const sdk = (db: Database) => db as unknown as D1Database;

export async function rsvpsJob(context: JobContext): Promise<{ more?: boolean }> {
  const units = context.scheduler?.steps === false ? cronUnits : 1;
  for (let index = 0; index < units; index++) if (await step(context.db as Database, context.services.discord, Date.now()) === "idle") return {};
  return context.scheduler?.steps ? { more: true } : {};
}

const set = (db: Database, weekId: string, sql: string, ...values: unknown[]) => db.prepare(`UPDATE rsvps_weeks SET ${sql} WHERE installation_id=? AND id=?`).bind(...values, installationId, weekId);
const setMeeting = (db: Database, weekId: string, icon: string, sql: string, ...values: unknown[]) => db.prepare(`UPDATE rsvps_meetings SET ${sql} WHERE installation_id=? AND week_id=? AND icon=?`).bind(...values, installationId, weekId, icon);

/** One unit of work, highest priority first. */
export async function step(db: Database, discord: DiscordService, now: number): Promise<Unit> {
  const zone = await installationTimeZone(sdk(db), installationId).catch(() => undefined);
  if (!zone) return "idle";
  const today = localDate(now, zone);
  const [setups, weeks] = await Promise.all([readSetups(db), readWeeks(db, mondayOf(today), addDays(today, 14))]);

  for (const setup of setups) if (setup.enabled && await planDue(db, setup, weeks, zone, today, now) === "worked") return "worked";

  const enabled = new Set(setups.filter((setup) => setup.enabled).map((setup) => setup.id));
  const active = weeks.filter((week) => (week.test || enabled.has(week.setupId)) && week.state !== "missed" && week.retryMs <= now);
  if (!active.length || !await discord.ready()) return "idle";
  // Posts first, then reminders, then reading, so a due post never waits behind another week's reactions.
  for (const unit of [postUnit, reminderUnit, readUnit]) for (const week of active) {
    try { if (await unit(db, discord, week, weeks, zone, today, now) === "worked") return "worked"; }
    catch (error) { await failed(db, discord, week, error, now); return "worked"; }
  }
  return "idle";
}

/** Keep the failure for the page and try again later. Core's Discord errors are written for people. */
async function failed(db: Database, discord: DiscordService, week: Week, error: unknown, now: number) {
  const status = discord.providerStatus(error);
  const text = status === 404 && week.state === "posted" ? "The post, or its channel, is no longer in Discord." : status === 429 ? "Discord asked RSVPs to slow down. It will try again shortly."
    : error instanceof Error && error.message ? error.message.slice(0, 300) : "Discord could not be reached.";
  await set(db, week.id, "error=?,retry_ms=?", text, now + (status === 429 ? Math.max(minute, discord.retryAfterMs(error) ?? 0) : retryAfter)).run();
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
    // One post a week: a second plan of the same week changes nothing, and its meetings find no week to join.
    db.prepare("INSERT OR IGNORE INTO rsvps_weeks(installation_id,id,setup_id,week_start,test,label_ids_json,channel_id,channel_name,message,ping_roles,state,left_out,created_ms) VALUES (?,?,?,?,?,?,?,?,?,?,'icons',?,?)")
      .bind(installationId, id, setup.id, weekStart, test ? 1 : 0, JSON.stringify(setup.labelIds), setup.channelId, setup.channelName, setup.message, setup.pingRoles && !test ? 1 : 0, leftOut, now),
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

const postUnit: UnitFunction = async (db, discord, week, _weeks, zone, today, now) => {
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
    try { await posted(db, week, await sendMessage(await discord.client(), week.channelId, content, { roles: roleIds }, week.id), zone, now); }
    catch (error) {
      if (certainlyNotSent(discord, error)) await set(db, week.id, "state='ready'").run();
      throw error;
    }
    return "worked";
  }
  if (week.state === "sending") {
    // The answer was lost. Give Discord a minute, then look for the message.
    if (now - (week.sendingMs ?? 0) < minute) return "idle";
    const found = await findSent(await discord.client(), week.channelId, week.content ?? "", week.sendingMs ?? 0);
    if (found === "unknown") await set(db, week.id, "error=?,retry_ms=?", "RSVPs can't tell whether this post was sent. Check the channel, then choose Post again if it isn't there.", now + 30 * day).run();
    else if (found === "absent") await set(db, week.id, "state='ready',error=NULL").run();
    else await posted(db, week, found.id, zone, now);
    return "worked";
  }
  // Posted: put each icon under the post, in order, "can't make any" last.
  const next = week.meetings.find((meeting) => !meeting.seeded && !meeting.removed);
  if (next && !next.emojiId) return iconUnit(db, discord, week);
  if (next) { await addReaction(await discord.client(), week.channelId, week.messageId!, reactionPath(next.icon, next.emojiId)); await setMeeting(db, week.id, next.icon, "seeded=1").run(); return "worked"; }
  if (!week.noneSeeded) { await addReaction(await discord.client(), week.channelId, week.messageId!, reactionPath(null, null)); await set(db, week.id, "none_seeded=1").run(); return "worked"; }
  return "idle";
};

async function posted(db: Database, week: Week, messageId: string, zone: string, now: number) {
  const setup = (await readSetups(db)).find((item) => item.id === week.setupId);
  const due = setup?.remind && !week.test ? reminderTime(now, setup.postTime, setup.remindDays, zone) : null;
  await set(db, week.id, "state='posted',message_id=?,posted_ms=?,synced_ms=?,reminder_state=?,reminder_due_ms=?,error=NULL,retry_ms=0", messageId, now, now, due ? "waiting" : "off", due).run();
}

/** The last meeting's start: after it nothing can change, so nothing is read. */
const lastStart = (week: Week) => Math.max(0, ...week.meetings.filter((meeting) => !meeting.removed).map((meeting) => meeting.startsMs));

const readUnit: UnitFunction = async (db, discord, week, weeks, zone, _today, now) => {
  if (week.state !== "posted" || week.test || lastStart(week) <= now) return "idle";
  // 1. Meetings added, moved, renamed or canceled since the post.
  if (week.syncedMs <= now - readEvery) { await syncMeetings(db, discord, week, weeks, zone, now); return "worked"; }
  // 2. How many reactions each icon has, in one request. A meeting's reactions are fixed once it starts.
  if (week.countedMs < week.syncedMs) {
    const counts = await reactionCounts(await discord.client(), week.channelId, week.messageId!);
    const full = week.fullMs <= now - fullEvery || (week.reminderState === "waiting" && (week.reminderDueMs ?? 0) <= now && week.fullMs < (week.reminderDueMs ?? 0));
    const changed = week.meetings.filter((meeting) => meeting.emojiId && !meeting.removed && meeting.startsMs > now && (full || (counts.get(meeting.emojiId) ?? 0) !== meeting.count));
    const none = counts.get(noneEmoji) ?? 0; const readNone = full || none !== week.noneCount;
    await db.batch([
      ...changed.map((meeting) => setMeeting(db, week.id, meeting.icon, "read_needed=1,count=?", counts.get(meeting.emojiId!) ?? 0)),
      set(db, week.id, `counted_ms=?,none_count=?,none_read=?${full ? ",full_ms=?" : ""}${changed.length || readNone ? "" : ",checked_ms=?"},error=NULL`, now, none, readNone ? 1 : 0, ...(full ? [now] : []), ...(changed.length || readNone ? [] : [now])),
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
    ...(last ? [set(db, week.id, "checked_ms=counted_ms")] : []),
  ]);
  return "worked";
};

const people = async (db: Database, zone: string, now: number) => (await listActiveRosterWithLabels(sdk(db), installationId, localDate(now, zone))).map(asPerson);

async function syncMeetings(db: Database, discord: DiscordService, week: Week, weeks: readonly Week[], zone: string, now: number) {
  const upcoming = await meetingsInLocalDateRange(sdk(db), installationId, week.weekStart, addDays(week.weekStart, 6));
  if (!upcoming) { await set(db, week.id, "synced_ms=?", now).run(); return; }
  // A meeting that has started stays as it was asked; one added after it started is never asked about.
  const started = new Set(week.meetings.filter((meeting) => meeting.startsMs <= now).map((meeting) => meeting.icon));
  const known = new Set(week.meetings.map((meeting) => meeting.meetingId));
  const change = compareMeetings(week.meetings, upcoming.filter((meeting) => known.has(meeting.id) || Date.parse(meeting.startsAt) > now), week.labelIds);
  const edits = change.updated.filter((meeting) => {
    const row = week.meetings.find((item) => item.icon === meeting.icon)!;
    return !started.has(meeting.icon) && (row.title !== meeting.title || row.startsMs !== meeting.startsMs || row.endsMs !== meeting.endsMs || JSON.stringify(row.audience) !== JSON.stringify(meeting.audience));
  });
  const removed = change.removed.filter((icon) => !started.has(icon));
  const late = change.added.length ? repliedOn(asPost(week, await readSetReplies(db, week.weekStart)), await people(db, zone, now)) : [];
  const statements = [
    ...edits.map((meeting) => setMeeting(db, week.id, meeting.icon, "title=?,starts_ms=?,ends_ms=?,audience_json=?", meeting.title, meeting.startsMs, meeting.endsMs, meeting.audience ? JSON.stringify(meeting.audience) : null)),
    ...removed.map((icon) => setMeeting(db, week.id, icon, "removed=1,read_needed=0")),
    ...change.added.map((meeting, index) => insertMeeting(db, week.id, meeting, week.meetings.length + index, late)),
  ];
  if (statements.length || change.leftOut !== week.leftOut) { await db.batch([...statements, set(db, week.id, "left_out=?", change.leftOut)]); if (statements.length) return; }
  // The rows are current: bring the post's text in line with them. An added meeting's icon is found or uploaded first.
  const { content } = await render(db, week, zone);
  if (content !== week.content) await editMessage(await discord.client(), week.channelId, week.messageId!, content);
  await set(db, week.id, "synced_ms=?,content=?", now, content).run();
}

const reminderUnit: UnitFunction = async (db, discord, week, weeks, zone, _today, now) => {
  if (week.state !== "posted" || week.test) return "idle";
  const { reminderState: state, reminderDueMs: due } = week;
  if (state === "waiting") {
    if (due === null || due > now) return "idle";
    if (lastStart(week) <= now) { await set(db, week.id, "reminder_state='none'").run(); return "worked"; }
    // Read every icon after the reminder came due, so nobody who has just replied is pinged. Every post for the week counts.
    const same = weeks.filter((item) => item.weekStart === week.weekStart && item.state === "posted" && !item.test);
    if (week.fullMs < due || week.checkedMs < week.fullMs || week.meetings.some((meeting) => meeting.readNeeded) || week.noneRead) {
      if (week.syncedMs > now - readEvery && week.countedMs >= week.syncedMs && week.fullMs < due) { await set(db, week.id, "synced_ms=0").run(); return "worked"; }
      return "idle";
    }
    const replies = await readSetReplies(db, week.weekStart);
    const posts = same.map((item) => asPost(item, replies));
    const targets = repliesFor(posts.find((post) => post.id === week.id)!, posts, await people(db, zone, now), now).filter((reply) => reply.remind && reply.person.discordUserId).map((reply) => reply.person.discordUserId!);
    await set(db, week.id, "reminder_state=?,reminder_targets_json=?,reminder_index=0", targets.length ? "thread" : "none", JSON.stringify([...new Set(targets)])).run();
    return "worked";
  }
  if (state === "thread") {
    const threadId = await reminderThread(discord, await discord.client(), week.channelId, week.messageId!);
    await set(db, week.id, "reminder_state='ready',thread_id=?", threadId).run();
    return "worked";
  }
  if (state !== "ready" && state !== "sending") return "idle";
  const client = await discord.client();
  const users = week.reminderTargets.slice(week.reminderIndex, week.reminderIndex + perReminder);
  const content = `${users.map((id) => `<@${id}>`).join(" ")} we still need your reply for ${localDate(due ?? now, zone) >= week.weekStart ? "this" : "next"} week. React on [the weekly post](https://discord.com/channels/${client.guildId}/${week.channelId}/${week.messageId}), or use ${noneEmoji} if you can't make any.`;
  const next = week.reminderIndex + users.length;
  const sent = () => set(db, week.id, "reminder_state=?,reminder_index=?,reminder_sent_ms=?,error=NULL", next >= week.reminderTargets.length ? "sent" : "ready", next, now).run();
  if (state === "ready") {
    const claimed = await db.prepare("UPDATE rsvps_weeks SET reminder_state='sending',sending_ms=? WHERE installation_id=? AND id=? AND reminder_state='ready' AND reminder_index=?").bind(now, installationId, week.id, week.reminderIndex).run();
    if (claimed.meta?.changes !== 1) return "worked";
    try { await sendMessage(client, week.threadId!, content, { users }, `${week.reminderIndex}-${week.id}`); }
    catch (error) { if (certainlyNotSent(discord, error)) await set(db, week.id, "reminder_state='ready'").run(); throw error; }
    await sent();
    return "worked";
  }
  if (now - (week.sendingMs ?? 0) < minute) return "idle";
  const found = await findSent(client, week.threadId!, content, week.sendingMs ?? 0);
  // When it can't be known, leave it: a missing reminder is better than a second ping.
  if (found === "absent") await set(db, week.id, "reminder_state='ready'").run(); else await sent();
  return "worked";
};
