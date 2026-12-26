// The plugin's rows as the job and the routes read them.
import { installationId, list, type Database } from "./http.ts";
import type { Reactor } from "./discord.ts";
import type { Person, WeekPost } from "./replies.ts";

export type Setup = { id: string; enabled: boolean; labelIds: string[]; channelId: string; channelName: string; postWeekday: number; postTime: string; message: string; pingRoles: boolean; remind: boolean; remindDays: number; revision: number; sinceMs: number };
export type WeekState = "icons" | "ready" | "sending" | "posted" | "missed";
export type ReminderState = "off" | "waiting" | "thread" | "ready" | "sending" | "sent" | "none";
export type MeetingRow = { weekId: string; icon: string; position: number; meetingId: string; title: string; localDate: string; startsMs: number; endsMs: number; audience: string[] | null; emojiId: string | null; removed: boolean; late: string[]; seeded: boolean; count: number; users: Reactor[]; noneAtStart: string[] | null; readNeeded: boolean };
export type Week = {
  id: string; setupId: string; weekStart: string; test: boolean; labelIds: string[]; channelId: string; channelName: string; message: string; pingRoles: boolean; state: WeekState; messageId: string | null; sendingMs: number | null; postedMs: number | null; content: string | null; leftOut: number;
  noneSeeded: boolean; noneCount: number; noneUsers: Reactor[]; noneRead: boolean; syncedMs: number; countedMs: number; fullMs: number; checkedMs: number;
  reminderState: ReminderState; reminderDueMs: number | null; reminderTargets: string[]; reminderIndex: number; reminderSentMs: number | null; threadId: string | null; reminderFreshMs: number; reminderListedMs: number; adding: boolean; unclear: boolean; retryMs: number; error: string | null; readRetryMs: number; readError: string | null; remindRetryMs: number; remindError: string | null; createdMs: number; meetings: MeetingRow[];
};

type Raw = Record<string, any>;
const setupColumns = "id,enabled,label_ids_json AS labelIds,channel_id AS channelId,channel_name AS channelName,post_weekday AS postWeekday,post_time AS postTime,message,ping_roles AS pingRoles,remind,remind_days AS remindDays,revision,since_ms AS sinceMs";
const weekColumns = `id,setup_id AS setupId,week_start AS weekStart,test,label_ids_json AS labelIds,channel_id AS channelId,channel_name AS channelName,message,ping_roles AS pingRoles,state,message_id AS messageId,sending_ms AS sendingMs,posted_ms AS postedMs,content,left_out AS leftOut,
  none_seeded AS noneSeeded,none_count AS noneCount,none_users_json AS noneUsers,none_read AS noneRead,synced_ms AS syncedMs,counted_ms AS countedMs,full_ms AS fullMs,checked_ms AS checkedMs,
  reminder_state AS reminderState,reminder_due_ms AS reminderDueMs,reminder_targets_json AS reminderTargets,reminder_index AS reminderIndex,reminder_sent_ms AS reminderSentMs,thread_id AS threadId,reminder_fresh_ms AS reminderFreshMs,reminder_listed_ms AS reminderListedMs,adding,unclear,retry_ms AS retryMs,error,read_retry_ms AS readRetryMs,read_error AS readError,remind_retry_ms AS remindRetryMs,remind_error AS remindError,created_ms AS createdMs`;
const meetingColumns = "week_id AS weekId,icon,position,meeting_id AS meetingId,title,local_date AS localDate,starts_ms AS startsMs,ends_ms AS endsMs,audience_json AS audience,emoji_id AS emojiId,removed,late_json AS late,seeded,count,users_json AS users,none_at_start_json AS noneAtStart,read_needed AS readNeeded";

const setup = (row: Raw): Setup => ({ ...row, enabled: Boolean(row.enabled), labelIds: list(row.labelIds), pingRoles: Boolean(row.pingRoles), remind: Boolean(row.remind) }) as Setup;
const meeting = (row: Raw): MeetingRow => ({ ...row, audience: row.audience === null ? null : list(row.audience), removed: Boolean(row.removed), late: list(row.late), seeded: Boolean(row.seeded), users: list<Reactor>(row.users), noneAtStart: row.noneAtStart === null ? null : list(row.noneAtStart), readNeeded: Boolean(row.readNeeded) }) as MeetingRow;
const week = (row: Raw, meetings: MeetingRow[]): Week => ({ ...row, test: Boolean(row.test), labelIds: list(row.labelIds), pingRoles: Boolean(row.pingRoles), noneSeeded: Boolean(row.noneSeeded), noneUsers: list<Reactor>(row.noneUsers), noneRead: Boolean(row.noneRead), adding: Boolean(row.adding), unclear: Boolean(row.unclear), reminderTargets: list(row.reminderTargets), meetings }) as Week;

export async function readSetups(db: Database): Promise<Setup[]> {
  return ((await db.prepare(`SELECT ${setupColumns} FROM rsvps_setups WHERE installation_id=? ORDER BY created_ms,id LIMIT 20`).bind(installationId).all<Raw>()).results ?? []).map(setup);
}

/** Weeks from `from` to `to`, oldest first, with their meetings in icon order. One batch. */
export async function readWeeks(db: Database, from: string, to: string): Promise<Week[]> {
  const range = "installation_id=? AND week_start>=? AND week_start<=?";
  const [weeks, meetings] = await Promise.all([
    db.prepare(`SELECT ${weekColumns} FROM rsvps_weeks WHERE ${range} ORDER BY week_start,created_ms,id LIMIT 60`).bind(installationId, from, to).all<Raw>(),
    db.prepare(`SELECT ${meetingColumns} FROM rsvps_meetings WHERE installation_id=? AND week_id IN (SELECT id FROM rsvps_weeks WHERE ${range}) ORDER BY week_id,position`).bind(installationId, installationId, from, to).all<Raw>(),
  ]);
  const byWeek = new Map<string, MeetingRow[]>();
  for (const row of (meetings.results ?? []).map(meeting)) byWeek.set(row.weekId, [...(byWeek.get(row.weekId) ?? []), row]);
  return (weeks.results ?? []).map((row) => week(row, byWeek.get(row.id) ?? []));
}

export type SetReply = { weekId: string; memberId: string; meetingIds: string[]; askedIds: string[] };
export async function readSetReplies(db: Database, weekStart: string): Promise<SetReply[]> {
  const rows = await db.prepare("SELECT week_id AS weekId,member_id AS memberId,meeting_ids_json AS meetingIds,asked_ids_json AS askedIds FROM rsvps_replies WHERE installation_id=? AND week_id IN (SELECT id FROM rsvps_weeks WHERE installation_id=? AND week_start=?)").bind(installationId, installationId, weekStart).all<Raw>();
  return (rows.results ?? []).map((row) => ({ weekId: row.weekId, memberId: row.memberId, meetingIds: list(row.meetingIds), askedIds: list(row.askedIds) }));
}

/** A stored week as the reply rules read it. */
export const asPost = (item: Week, set: readonly SetReply[]): WeekPost => ({
  id: item.id, labelIds: item.labelIds, noneUsers: new Set(item.noneUsers.map((user) => user.id)),
  meetings: item.meetings.map((row) => ({ icon: row.icon, meetingId: row.meetingId, startsMs: row.startsMs, audience: row.audience, removed: row.removed, late: row.late, users: new Set(row.users.map((user) => user.id)), noneAtStart: row.noneAtStart && new Set(row.noneAtStart) })),
  set: new Map(set.filter((reply) => reply.weekId === item.id).map((reply) => [reply.memberId, { coming: reply.meetingIds, asked: reply.askedIds }])),
});

type RosterMember = { id: string; firstName: string; lastName: string; discordUserId?: string | null; labels: readonly { id: string }[] };
export const asPerson = (member: RosterMember): Person => ({ id: member.id, name: `${member.firstName} ${member.lastName}`.trim(), discordUserId: member.discordUserId ?? null, labelIds: member.labels.map((label) => label.id) });
