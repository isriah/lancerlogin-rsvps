// /admin/rsvps, for Admins and Operators with the capability: a week's replies, setting a reply, and reading or reminding now.
import { auditEntryStatement, installationTimeZone, listActiveRosterWithLabels, listLabels, type D1Database } from "@lancerlogin/module-sdk/api";
import { installationId, json, object, refuse, type Database, type Statement } from "./http.ts";
import { repliesFor } from "./replies.ts";
import type { RouteContext } from "./settings.ts";
import { asPerson, asPost, readSetReplies, readSetups, readWeeks, type Week } from "./store.ts";
import { addDays, localDate, mondayOf } from "./time.ts";

const sdk = (db: Database) => db as unknown as D1Database;

async function pageBody(db: Database, requested: string | null, now: number) {
  const zone = await installationTimeZone(sdk(db), installationId).catch(() => "UTC");
  const today = localDate(now, zone); const thisWeek = mondayOf(today);
  // Without a week asked for, open on the newest post: next week's once it is out, otherwise this week's.
  const [setups, newest] = await Promise.all([
    readSetups(db),
    db.prepare("SELECT week_start AS weekStart FROM rsvps_weeks WHERE installation_id=? AND test=0 AND state!='missed' AND week_start>=? ORDER BY week_start DESC LIMIT 1").bind(installationId, thisWeek).first<{ weekStart: string }>(),
  ]);
  const weekStart = requested && /^\d{4}-\d\d-\d\d$/.test(requested) && !Number.isNaN(Date.parse(requested)) ? mondayOf(requested) : newest?.weekStart ?? thisWeek;
  const [all, set, roster, labels] = await Promise.all([readWeeks(db, weekStart, weekStart), readSetReplies(db, weekStart), listActiveRosterWithLabels(sdk(db), installationId, today), listLabels(sdk(db), installationId)]);
  const weeks = all.filter((week) => !week.test);
  const people = roster.map(asPerson); const paired = new Set(people.map((person) => person.discordUserId).filter(Boolean));
  const posts = weeks.filter((week) => week.state === "posted").map((week) => asPost(week, set));
  return {
    timeZone: zone, weekStart, previous: addDays(weekStart, -7), next: weekStart <= thisWeek ? addDays(weekStart, 7) : null, configured: setups.some((setup) => setup.enabled),
    posts: weeks.map((week) => {
      const post = posts.find((item) => item.id === week.id);
      const replies = post ? repliesFor(post, posts, people, now) : [];
      const reactions = new Map<string, { name: string; icons: string[] }>();
      for (const [icon, users] of [...week.meetings.filter((meeting) => !meeting.removed).map((meeting) => [meeting.icon, meeting.users] as const), ["none", week.noneUsers] as const])
        for (const user of users) if (!paired.has(user.id)) reactions.set(user.id, { name: user.name, icons: [...(reactions.get(user.id)?.icons ?? []), icon] });
      return {
        id: week.id, state: week.state, error: week.error ?? week.remindError ?? week.readError, channel: week.channelName, postedMs: week.postedMs, checkedMs: week.checkedMs, reading: week.state === "posted" && !week.readError && week.meetings.some((meeting) => !meeting.removed && meeting.startsMs > now) && (week.checkedMs < week.syncedMs || week.syncedMs === 0), leftOut: week.leftOut,
        unclearSend: week.unclear,
        labels: week.labelIds.flatMap((id) => labels.filter((label) => label.id === id).map(({ name, color }) => ({ id, name, color }))),
        reminder: { state: week.reminderState, dueMs: week.reminderDueMs, sentMs: week.reminderSentMs, people: replies.filter((reply) => reply.remind && reply.person.discordUserId).length },
        meetings: week.meetings.filter((meeting) => !meeting.removed).map((meeting) => ({ id: meeting.meetingId, icon: meeting.icon, title: meeting.title, localDate: meeting.localDate, startsMs: meeting.startsMs, audience: meeting.audience })),
        people: replies.map((reply) => ({ id: reply.person.id, name: reply.person.name, paired: Boolean(reply.person.discordUserId), labelIds: reply.person.labelIds.filter((id) => week.labelIds.includes(id)), status: reply.status, setHere: reply.setHere, answers: Object.fromEntries(reply.answers) })),
        unpaired: [...reactions.values()],
      };
    }),
  };
}

export async function pageRoute(context: RouteContext, path: string, now = Date.now()): Promise<Response | undefined> {
  const { userId } = await context.requireRole(["admin", "operator"]);
  const db = context.db as Database; const { method } = context.request;
  if (path === "" && method === "GET") return json(await pageBody(db, context.url.searchParams.get("week"), now));
  const target = /^\/weeks\/([0-9a-f-]{36})\/(check|remind|post|replies)$/.exec(path);
  if (!target || !(target[2] === "replies" ? method === "PUT" : method === "POST")) return undefined;
  context.requireDashboardOrigin("RSVP changes require the dashboard origin");
  const [, id, action] = target;
  const row = await db.prepare("SELECT week_start AS weekStart FROM rsvps_weeks WHERE installation_id=? AND id=? AND test=0").bind(installationId, id).first<{ weekStart: string }>();
  const week: Week | undefined = row ? (await readWeeks(db, row.weekStart, row.weekStart)).find((item) => item.id === id) : undefined;
  if (!week) return refuse(404, "not_found", "That RSVP post no longer exists.");
  const audit = (name: string, targetType: string, targetId: string, metadata: Record<string, unknown> = {}) => auditEntryStatement(sdk(db), installationId, { actorUserId: userId, action: `rsvps.${name}`, targetType, targetId, metadata, onlyIfChanged: true }) as unknown as Statement;
  const update = (sql: string, where: string, ...values: unknown[]) => db.prepare(`UPDATE rsvps_weeks SET ${sql} WHERE installation_id=? AND id=? AND ${where}`).bind(...values, installationId, id);
  const done = async () => json(await pageBody(db, week.weekStart, now));
  const over = week.meetings.every((meeting) => meeting.removed || meeting.startsMs <= now);

  if (action === "check") {
    if (week.state !== "posted" || over) return refuse(409, "over", "Every meeting in this week has started, so its replies no longer change.");
    await update("synced_ms=0,full_ms=0,read_retry_ms=0", "state='posted'").run();
    return done();
  }
  if (action === "remind") {
    if (week.state !== "posted" || over) return refuse(409, "over", "Every meeting in this week has started, so there is nothing left to remind people about.");
    const [changed] = await db.batch([update("reminder_state='waiting',reminder_due_ms=?,remind_retry_ms=0", "state='posted' AND reminder_state IN ('off','waiting','none')", now), audit("remind", "rsvps_week", id!)]);
    return changed?.meta?.changes === 1 ? done() : refuse(409, "reminded", "This week's reminder has already been sent.");
  }
  if (action === "post") {
    // Only when RSVPs couldn't tell whether the post arrived, and a person has looked.
    const [changed] = await db.batch([update("state='ready',unclear=0,error=NULL,retry_ms=0", "state='sending' AND unclear=1"), audit("post_again", "rsvps_week", id!)]);
    return changed?.meta?.changes === 1 ? done() : refuse(409, "not_needed", "This post doesn't need to be sent again.");
  }
  const body = object(await context.json(4096)); const memberId = String(body.memberId ?? "");
  const person = (await listActiveRosterWithLabels(sdk(db), installationId, localDate(now, await installationTimeZone(sdk(db), installationId)))).map(asPerson).find((item) => item.id === memberId);
  if (week.state !== "posted" || !person || !week.labelIds.some((label) => person.labelIds.includes(label))) return refuse(404, "not_found", "That person isn't asked in this RSVP.");
  if (body.meetingIds === null) {
    await db.batch([db.prepare("DELETE FROM rsvps_replies WHERE installation_id=? AND week_id=? AND member_id=?").bind(installationId, id, memberId), audit("reply.clear", "member", memberId, { weekId: id })]);
    return done();
  }
  const open = new Set(week.meetings.filter((meeting) => !meeting.removed && (!meeting.audience || meeting.audience.some((label) => person.labelIds.includes(label)))).map((meeting) => meeting.meetingId));
  const chosen = Array.isArray(body.meetingIds) ? [...new Set(body.meetingIds.map(String))] : undefined;
  if (!chosen || chosen.some((meeting) => !open.has(meeting))) return refuse(400, "invalid", "Choose from the meetings this person is asked about.");
  await db.batch([
    db.prepare("INSERT INTO rsvps_replies(installation_id,week_id,member_id,meeting_ids_json,asked_ids_json,set_by,updated_ms) VALUES (?,?,?,?,?,?,?) ON CONFLICT(installation_id,week_id,member_id) DO UPDATE SET meeting_ids_json=excluded.meeting_ids_json,asked_ids_json=excluded.asked_ids_json,set_by=excluded.set_by,updated_ms=excluded.updated_ms").bind(installationId, id, memberId, JSON.stringify(chosen), JSON.stringify([...open]), userId, now),
    audit("reply.set", "member", memberId, { weekId: id, meetings: chosen.length }),
  ]);
  return done();
}
