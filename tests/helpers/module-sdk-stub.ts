// The part of @lancerlogin/module-sdk/api that the plugin uses at run time. Core provides the real SDK in a composed build.
// Meetings, the roster and labels are settable fixtures. Every person is synthetic.
export class HttpError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export const defineApiModule = <T>(contribution: T): T => contribution;
export type Meeting = { id: string; title: string; localDate: string; startsAt: string; endsAt: string; required: boolean; audienceMode: "all" | "labels"; audienceLabelIds: string[] };
export const world: { zone: string; attendance: boolean; meetings: Meeting[]; roster: { id: string; firstName: string; lastName: string; discordUserId: string | null; labels: { id: string; name: string }[] }[]; labels: { id: string; name: string; active: boolean; color: string | null; discordRole: { id: string; name: string; guildId: string } | null }[] } = { zone: "America/New_York", attendance: true, meetings: [], roster: [], labels: [] };
export const installationTimeZone = async () => world.zone;
export const listLabels = async () => world.labels;
export const listActiveRosterWithLabels = async () => world.roster;
export const meetingsInLocalDateRange = async (_db: unknown, _id: string, from: string, to: string) => world.attendance ? world.meetings.filter((meeting) => meeting.localDate >= from && meeting.localDate <= to).sort((a, b) => a.startsAt.localeCompare(b.startsAt)) : undefined;
export const auditEntryStatement = (db: any, installationId: string, entry: any) => db.prepare(`INSERT INTO audit_log(id,installation_id,actor_user_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,?,?,?,?,?,?,?${entry.onlyIfChanged ? " WHERE changes()=1" : ""}`)
  .bind(crypto.randomUUID(), installationId, entry.actorUserId, entry.action, entry.targetType, entry.targetId ?? null, JSON.stringify(entry.metadata ?? {}), new Date().toISOString());
