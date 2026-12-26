// /admin/rsvps/settings, Admin only: the RSVPs, the server's channels, the checks before it can ping, and a test post.
import { auditEntryStatement, installationTimeZone, listActiveRosterWithLabels, listLabels, type D1Database } from "@lancerlogin/module-sdk/api";
import { channelAccess, listChannels, snowflake, uploadedIcons, type DiscordService } from "./discord.ts";
import { installationId, json, object, refuse, type Database } from "./http.ts";
import { planWeek } from "./job.ts";
import { dayIcons, messageLimit } from "./post.ts";
import { asPerson, readSetups, readWeeks, type Setup } from "./store.ts";
import { addDays, localDate, mondayOf, nextSlot, reminderTime } from "./time.ts";

export type RouteContext = {
  readonly request: Request; readonly url: URL; readonly db: unknown; readonly services: { readonly discord: DiscordService };
  requireRole(roles: readonly ("admin" | "operator")[]): Promise<{ readonly userId: string }>;
  json<T = unknown>(maxBytes?: number): Promise<T>;
  requireDashboardOrigin(message: string): void;
};
const maximumSetups = 10;
const sdk = (db: Database) => db as unknown as D1Database;

type Input = Omit<Setup, "id" | "revision" | "sinceMs" | "channelName">;
/** Check the fields of an RSVP, or say which one is wrong. */
export function parseSetup(value: unknown, labels: ReadonlySet<string>): Input | { readonly field: string; readonly error: string } {
  const body = object(value);
  const labelIds = Array.isArray(body.labelIds) ? [...new Set(body.labelIds.map(String))] : [];
  if (!labelIds.length || labelIds.length > 10 || labelIds.some((id) => !labels.has(id))) return { field: "labelIds", error: "Choose at least one label." };
  if (!snowflake(body.channelId)) return { field: "channelId", error: "Choose a Discord channel." };
  const postWeekday = Number(body.postWeekday);
  if (!Number.isInteger(postWeekday) || postWeekday < 0 || postWeekday > 6) return { field: "postWeekday", error: "Choose the day to post." };
  if (typeof body.postTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.postTime)) return { field: "postTime", error: "Enter the time to post." };
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message || message.length > messageLimit) return { field: "message", error: `Enter a message of at most ${messageLimit} characters.` };
  const remindDays = Number(body.remindDays);
  if (!Number.isInteger(remindDays) || remindDays < 1 || remindDays > 6) return { field: "remindDays", error: "Remind 1 to 6 days after the post." };
  return { enabled: body.enabled === true, labelIds, channelId: body.channelId, postWeekday, postTime: body.postTime, message, pingRoles: body.pingRoles !== false, remind: body.remind !== false, remindDays };
}

async function settingsBody(db: Database, now: number) {
  const zone = await installationTimeZone(sdk(db), installationId).catch(() => "UTC");
  const today = localDate(now, zone);
  const [setups, labels, roster, weeks, icons] = await Promise.all([
    readSetups(db), listLabels(sdk(db), installationId), listActiveRosterWithLabels(sdk(db), installationId, today), readWeeks(db, mondayOf(today), addDays(today, 14)),
    db.prepare("SELECT icon FROM rsvps_icons WHERE installation_id=?").bind(installationId).all<{ icon: string }>(),
  ]);
  return {
    timeZone: zone,
    labels: labels.map((label) => ({ id: label.id, name: label.name, active: label.active, color: label.color, role: label.discordRole?.name ?? null })),
    people: roster.map(asPerson).filter((person) => person.labelIds.length).map((person) => ({ name: person.name, labelIds: person.labelIds, paired: Boolean(person.discordUserId) })),
    icons: (icons.results ?? []).map((row) => row.icon),
    setups: setups.map(({ sinceMs: _since, ...setup }) => {
      const next = nextSlot(setup.postWeekday, setup.postTime, zone, now);
      const test = weeks.filter((week) => week.test && week.setupId === setup.id).at(-1);
      return { ...setup, next: { atMs: next.atMs, weekStart: next.weekStart, reminderMs: setup.remind ? reminderTime(next.atMs, setup.postTime, setup.remindDays, zone) : null }, test: test ? { state: test.state === "posted" && !test.noneSeeded ? "sending" : test.state, error: test.error } : null };
    }),
  };
}

const connected = async (discord: DiscordService) => await discord.ready() ? undefined : refuse(409, "discord_not_connected", "Discord isn't connected. Set it up in Settings > Integrations > Discord.");
const stale = () => refuse(409, "stale", "Someone else changed this RSVP. Reload it, then try again.");

export async function settingsRoute(context: RouteContext, path: string, now = Date.now()): Promise<Response | undefined> {
  const { userId } = await context.requireRole(["admin"]);
  const db = context.db as Database; const { method } = context.request; const { discord } = context.services;
  if (method !== "GET") context.requireDashboardOrigin("RSVP settings changes require the dashboard origin");
  const audit = (action: string, id: string, metadata: Record<string, unknown> = {}, onlyIfChanged = true) => auditEntryStatement(sdk(db), installationId, { actorUserId: userId, action: `rsvps.settings.${action}`, targetType: "rsvps_setup", targetId: id, metadata, onlyIfChanged }) as unknown as ReturnType<Database["prepare"]>;

  if (path === "" && method === "GET") return json(await settingsBody(db, now));
  if (path === "/channels" && method === "GET") return await connected(discord) ?? json({ channels: await listChannels(await discord.client()) });
  if (path === "/checks" && method === "GET") {
    const channelId = context.url.searchParams.get("channel"); const wanted = (context.url.searchParams.get("labels") ?? "").split(",");
    if (!snowflake(channelId)) return refuse(400, "channel", "Choose a Discord channel.");
    const refused = await connected(discord); if (refused) return refused;
    const labels = (await listLabels(sdk(db), installationId)).filter((label) => wanted.includes(label.id) && label.discordRole);
    const access = await channelAccess(discord, channelId, labels.map((label) => label.discordRole!.id));
    if (!access) return json({ channel: null });
    const { icons } = await uploadedIcons(await discord.client());
    return json({ channel: { name: access.name, missing: access.missing, missingThreads: access.missingThreads, unpingable: labels.filter((label) => access.unpingableRoles.includes(label.discordRole!.id)).map((label) => label.discordRole!.name) }, icons: dayIcons.filter((icon) => icons.has(icon)) });
  }

  const target = /^\/setups(?:\/([0-9a-f-]{36})(\/test)?)?$/.exec(path);
  if (!target) return undefined;
  const [, id, test] = target;
  const setups = await readSetups(db); const current = setups.find((setup) => setup.id === id);
  if (id && !current) return refuse(404, "not_found", "That RSVP no longer exists.");

  if (test && method === "POST") {
    const refused = await connected(discord); if (refused) return refused;
    // Next week's meetings, or this week's when next week has none yet.
    const zone = await installationTimeZone(sdk(db), installationId).catch(() => "UTC"); const monday = mondayOf(localDate(now, zone));
    const old = "SELECT id FROM rsvps_weeks WHERE installation_id=? AND setup_id=? AND test=1";
    await db.batch([
      db.prepare(`DELETE FROM rsvps_meetings WHERE installation_id=? AND week_id IN (${old})`).bind(installationId, installationId, id),
      db.prepare("DELETE FROM rsvps_weeks WHERE installation_id=? AND setup_id=? AND test=1").bind(installationId, id),
    ]);
    let planned = await planWeek(db, current!, addDays(monday, 7), true, now);
    if (planned === "no_meetings") planned = await planWeek(db, current!, monday, true, now);
    if (planned === "no_meetings") return refuse(409, "no_meetings", "There are no upcoming meetings for these labels this week or next, so there is nothing to post.");
    if (planned !== "planned") return refuse(409, "attendance_unavailable", "Attendance isn't available, so RSVPs can't read the meetings.");
    await audit("test", id!, {}, false).run();
    return json(await settingsBody(db, now), 202);
  }
  if (test) return undefined;

  if (id && method === "DELETE") {
    const weeks = "SELECT id FROM rsvps_weeks WHERE installation_id=? AND setup_id=?";
    await db.batch([
      ...["rsvps_replies", "rsvps_meetings"].map((table) => db.prepare(`DELETE FROM ${table} WHERE installation_id=? AND week_id IN (${weeks})`).bind(installationId, installationId, id)),
      db.prepare("DELETE FROM rsvps_weeks WHERE installation_id=? AND setup_id=?").bind(installationId, id),
      db.prepare("DELETE FROM rsvps_setups WHERE installation_id=? AND id=?").bind(installationId, id), audit("delete", id),
    ]);
    return json(await settingsBody(db, now));
  }
  if (!(id ? method === "PUT" : method === "POST")) return undefined;
  if (!id && setups.length >= maximumSetups) return refuse(409, "too_many", `An installation can have at most ${maximumSetups} RSVPs.`);
  const body = await context.json(8192);
  const labels = await listLabels(sdk(db), installationId);
  const input = parseSetup(body, new Set(labels.filter((label) => label.active || current?.labelIds.includes(label.id)).map((label) => label.id)));
  if ("error" in input) return refuse(400, "invalid", input.error, { field: input.field });
  // The channel's name is read once here, and only when the channel changes.
  let channelName = current?.channelId === input.channelId ? current.channelName : undefined;
  if (!channelName) {
    const refused = await connected(discord); if (refused) return refused;
    channelName = (await listChannels(await discord.client())).find((channel) => channel.id === input.channelId)?.name;
    if (!channelName) return refuse(400, "invalid", "The bot can't see that channel. Choose another one.", { field: "channelId" });
  }
  const values = [input.enabled ? 1 : 0, JSON.stringify(input.labelIds), input.channelId, channelName, input.postWeekday, input.postTime, input.message, input.pingRoles ? 1 : 0, input.remind ? 1 : 0, input.remindDays];
  const metadata = { enabled: input.enabled, labels: input.labelIds.length, pingRoles: input.pingRoles, remind: input.remind, remindDays: input.remindDays };
  if (!current) {
    const created = crypto.randomUUID();
    await db.batch([db.prepare("INSERT INTO rsvps_setups(installation_id,id,enabled,label_ids_json,channel_id,channel_name,post_weekday,post_time,message,ping_roles,remind,remind_days,since_ms,created_ms,updated_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(installationId, created, ...values, now, now, now), audit("create", created, metadata)]);
    return json(await settingsBody(db, now), 201);
  }
  // Turning it on or moving its posting time starts from now, so a time that has already passed doesn't post at once. A
  // post that was due but couldn't be sent is planned again with the new settings.
  const zone = await installationTimeZone(sdk(db), installationId).catch(() => "UTC"); const today = localDate(now, zone);
  const weeks = (await readWeeks(db, mondayOf(today), addDays(today, 14))).filter((week) => week.setupId === id && !week.test);
  const turnedOn = input.enabled && !current.enabled; const moved = input.postWeekday !== current.postWeekday || input.postTime !== current.postTime;
  const since = turnedOn || moved && !weeks.some((week) => week.state === "icons" || week.state === "ready") ? now : current.sinceMs;
  const revision = Number(object(body).revision);
  // The rest applies only if this save did.
  const saving = "EXISTS(SELECT 1 FROM rsvps_setups WHERE installation_id=? AND id=? AND revision=? AND updated_ms=?)"; const savedValues = [installationId, id, revision + 1, now];
  const unsent = "SELECT id FROM rsvps_weeks WHERE installation_id=? AND setup_id=? AND test=0 AND state IN ('icons','ready')";
  const remindOn = input.remind && !current.remind; const retimed = remindOn || input.remindDays !== current.remindDays || input.postTime !== current.postTime;
  const [saved] = await db.batch([
    db.prepare("UPDATE rsvps_setups SET enabled=?,label_ids_json=?,channel_id=?,channel_name=?,post_weekday=?,post_time=?,message=?,ping_roles=?,remind=?,remind_days=?,since_ms=?,revision=revision+1,updated_ms=? WHERE installation_id=? AND id=? AND revision=?").bind(...values, since, now, installationId, id, revision),
    audit("update", id!, metadata),
    db.prepare(`DELETE FROM rsvps_meetings WHERE installation_id=? AND week_id IN (${unsent}) AND ${saving}`).bind(installationId, installationId, id, ...savedValues),
    db.prepare(`DELETE FROM rsvps_weeks WHERE installation_id=? AND id IN (${unsent}) AND ${saving}`).bind(installationId, installationId, id, ...savedValues),
    // Reminders that haven't gone out follow the new settings. One whose time has passed isn't sent by a change of settings.
    ...weeks.filter((week) => week.state === "posted" && (!week.reminderIndex || !input.remind) && (["waiting", "thread", "ready"].includes(week.reminderState) || remindOn && week.reminderState === "off")).flatMap((week) => {
      const due = retimed ? reminderTime(week.postedMs ?? now, input.postTime, input.remindDays, zone) : week.reminderDueMs;
      // Turned off between two messages of one reminder: the rest isn't sent.
      const state = week.reminderIndex ? "sent" : !input.remind || (retimed || turnedOn) && (due ?? 0) <= now ? "off" : retimed ? "waiting" : week.reminderState;
      return state === week.reminderState && due === week.reminderDueMs ? [] : [db.prepare(`UPDATE rsvps_weeks SET reminder_state=?,reminder_due_ms=?,remind_retry_ms=0,remind_error=NULL WHERE installation_id=? AND id=? AND reminder_state=? AND ${saving}`).bind(state, due, installationId, week.id, week.reminderState, ...savedValues)];
    }),
  ]);
  return saved?.meta?.changes === 1 ? json(await settingsBody(db, now)) : stale();
}
