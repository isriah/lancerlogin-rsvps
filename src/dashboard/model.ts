// What the pages show, worked out from the Worker's replies. Pure functions.
export type Label = { readonly id: string; readonly name: string; readonly active: boolean; readonly color: string | null; readonly role: string | null };
export type Person = { readonly name: string; readonly labelIds: readonly string[]; readonly paired: boolean };
export type SetupFields = { enabled: boolean; labelIds: string[]; channelId: string; postWeekday: number; postTime: string; message: string; pingRoles: boolean; remind: boolean; remindDays: number };
export type Setup = SetupFields & { readonly id: string; readonly channelName: string; readonly revision: number; readonly next: { readonly atMs: number; readonly weekStart: string; readonly reminderMs: number | null }; readonly test: { readonly state: string; readonly error: string | null } | null };
export type SettingsReply = { readonly timeZone: string; readonly labels: readonly Label[]; readonly people: readonly Person[]; readonly icons: readonly string[]; readonly setups: readonly Setup[] };
export type Channel = { readonly id: string; readonly name: string; readonly category: string | null };
export type ChecksReply = { readonly channel: { readonly name: string; readonly missing: readonly string[]; readonly missingThreads: readonly string[]; readonly unpingable: readonly string[] } | null; readonly icons?: readonly string[] };

export type Answer = "coming" | "not_coming" | "unknown" | "not_asked";
export type PostMeeting = { readonly id: string; readonly icon: string; readonly title: string; readonly localDate: string; readonly startsMs: number; readonly audience: readonly string[] | null };
export type PostPerson = { readonly id: string; readonly name: string; readonly paired: boolean; readonly labelIds: readonly string[]; readonly status: "replied" | "none" | "partial" | "unclear" | "no_reply"; readonly setHere: boolean; readonly answers: Readonly<Record<string, Answer>> };
export type Post = {
  readonly id: string; readonly state: string; readonly error: string | null; readonly unclearSend: boolean; readonly channel: string; readonly postedMs: number | null; readonly checkedMs: number; readonly reading: boolean; readonly leftOut: number;
  readonly labels: readonly { readonly id: string; readonly name: string; readonly color: string | null }[]; readonly reminder: { readonly state: string; readonly dueMs: number | null; readonly sentMs: number | null; readonly people: number };
  readonly meetings: readonly PostMeeting[]; readonly people: readonly PostPerson[]; readonly unpaired: readonly { readonly name: string; readonly icons: readonly string[] }[];
};
export type PageReply = { readonly timeZone: string; readonly weekStart: string; readonly previous: string; readonly next: string | null; readonly configured: boolean; readonly posts: readonly Post[] };

export const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const defaultMessage = "Which meetings can you be at next week? React with every one you'll be at.";
export const messageLimit = 300;
export const newSetup = (): SetupFields => ({ enabled: true, labelIds: [], channelId: "", postWeekday: 4, postTime: "18:00", message: defaultMessage, pingRoles: true, remind: true, remindDays: 2 });

export const and = (items: readonly string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;
const plain = (text: string) => text.replace(/\s/g, " ");
/** "Saturday, Jan 2 at 6:00 PM" in the installation's time zone. */
export const when = (ms: number, timeZone: string) => plain(`${new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "short", day: "numeric" }).format(ms)} at ${new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(ms)}`);
const dateText = (date: string, options: Intl.DateTimeFormatOptions) => plain(new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(new Date(`${date}T12:00:00Z`)));
export const weekTitle = (weekStart: string) => `Week of ${dateText(weekStart, { month: "long", day: "numeric" })}`;

const names = (ids: readonly string[], labels: readonly { readonly id: string; readonly name: string }[]) => ids.flatMap((id) => labels.find((label) => label.id === id)?.name ?? []);
export const setupTitle = (labelIds: readonly string[], labels: readonly Label[]) => labelIds.length ? `${and(names(labelIds, labels))} RSVPs` : "New RSVP";

/** "Asks 8 people: 5 Mentor and 5 Drive team, with 2 in both." */
export function asksText(labelIds: readonly string[], labels: readonly Label[], people: readonly Person[]): string {
  const asked = people.filter((person) => person.labelIds.some((id) => labelIds.includes(id)));
  if (labelIds.length < 2) return `Asks ${count(asked.length, "person", "people")}.`;
  const shared = asked.filter((person) => labelIds.filter((id) => person.labelIds.includes(id)).length > 1).length;
  return `Asks ${count(asked.length, "person", "people")}: ${and(labelIds.map((id) => `${asked.filter((person) => person.labelIds.includes(id)).length} ${names([id], labels)[0] ?? ""}`))}${shared ? `, with ${shared} in ${labelIds.length === 2 ? "both" : "more than one"}` : ""}.`;
}

export const nextText = (setup: Setup, timeZone: string) => `Next post: ${when(setup.next.atMs, timeZone)}, for the week of ${dateText(setup.next.weekStart, { month: "short", day: "numeric" })}.${setup.next.reminderMs ? ` Reminder: ${when(setup.next.reminderMs, timeZone)}.` : ""}`;

export type Check = { readonly text: string; readonly tone: "success" | "warning" | "error"; readonly pill: string };
/** The checks before an RSVP can ping, from the draft on screen and what Discord answered. */
export function checkList(draft: SetupFields, reply: SettingsReply, checks: ChecksReply | undefined): Check[] {
  const chosen = reply.labels.filter((label) => draft.labelIds.includes(label.id));
  const ready = (text: string): Check => ({ text, tone: "success", pill: "Ready" }), fix = (text: string): Check => ({ text, tone: "error", pill: "Fix" }), check = (text: string): Check => ({ text, tone: "warning", pill: "Check" });
  const result: Check[] = [];
  if (draft.pingRoles && chosen.length) {
    const unlinked = chosen.filter((label) => !label.role).map((label) => label.name);
    const roles = and(chosen.flatMap((label) => label.role ? [`@${label.role}`] : []));
    result.push(unlinked.length ? check(`${and(unlinked)} ${unlinked.length === 1 ? "isn't" : "aren't"} linked to a Discord role, so the post can't ping ${unlinked.length === 1 ? "it" : "them"}`)
      : ready(chosen.length === 1 ? `${chosen[0]!.name} is linked to the Discord role ${roles}` : `${chosen.length === 2 ? "Both" : "All"} labels are linked to Discord roles: ${roles}`));
  }
  if (checks && !checks.channel) result.push(fix("The bot can't see this channel"));
  if (checks?.channel) {
    const { name, missing, missingThreads, unpingable } = checks.channel;
    result.push(missing.length ? fix(`The bot needs ${and(missing)} in #${name}`) : ready(`The bot can post and add reactions in #${name}`));
    if (draft.pingRoles && unpingable.length) result.push(fix(`The bot can't ping ${and(unpingable.map((role) => `@${role}`))}. In Discord, allow anyone to mention the role, or give the bot Mention Everyone`));
    if (draft.remind) result.push(missingThreads.length ? fix(`The bot needs ${and(missingThreads)} in #${name} for the reminder`) : ready(`The bot can create threads and post in them in #${name}`));
  }
  const asked = reply.people.filter((person) => person.labelIds.some((id) => draft.labelIds.includes(id)));
  const unpaired = asked.filter((person) => !person.paired).map((person) => person.name);
  if (asked.length) result.push(unpaired.length ? check(`${unpaired.length} of ${asked.length} people ${unpaired.length === 1 ? "has" : "have"} no paired Discord account: ${and(unpaired.length > 5 ? [...unpaired.slice(0, 5), `${unpaired.length - 5} more`] : unpaired)}`)
    : ready(asked.length === 1 ? "The 1 person asked has a paired Discord account" : `All ${asked.length} people have paired Discord accounts`));
  else if (draft.labelIds.length) result.push(check("Nobody has these labels"));
  return result;
}

/** "Mon", or "Mon 1" and "Mon 2" on a day with several meetings. */
export const shortDay = (meeting: PostMeeting) => `${dateText(meeting.localDate, { weekday: "short" })}${/\d$/.test(meeting.icon) ? ` ${meeting.icon.at(-1)}` : ""}`;
export const cardTitle = (meeting: PostMeeting, timeZone: string) => `${shortDay(meeting)}, ${dateText(meeting.localDate, { month: "short", day: "numeric" })} · ${plain(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(meeting.startsMs))}`;
/** Several meetings on one day: their names are needed to tell them apart. */
export const showsTitle = (meeting: PostMeeting, meetings: readonly PostMeeting[]) => meetings.filter((item) => item.localDate === meeting.localDate).length > 1;
export const meetingOrder = (meetings: readonly PostMeeting[]) => [...meetings].sort((a, b) => a.startsMs - b.startsMs || a.icon.localeCompare(b.icon));

export const coming = (post: Post, meetingId: string, labelId?: string) => post.people.filter((person) => person.answers[meetingId] === "coming" && (!labelId || person.labelIds.includes(labelId))).length;

export const statusText = { replied: "Replied", none: "Replied: none", partial: "Partly replied", unclear: "Unclear", no_reply: "No reply" } as const;
export const statusTone = (status: PostPerson["status"]) => status === "replied" || status === "none" ? "success" as const : "warning" as const;
export const statusNote = (person: PostPerson) => person.setHere ? "Set in LancerLogin" : !person.paired ? "No paired Discord account" : person.status === "unclear" ? "Chose meetings and ❌" : "";

/** What the reminder will do or did. */
export function reminderText(post: Post, timeZone: string): string {
  const { state, dueMs, sentMs, people } = post.reminder;
  if (state === "sent" && sentMs) return `Reminder sent ${when(sentMs, timeZone)}.`;
  if (state === "none") return "No reminder was needed.";
  if (state === "off" || !dueMs) return "";
  return state === "waiting" && people ? `Reminder goes out ${when(dueMs, timeZone)} to ${count(people, "person", "people")}.` : state === "waiting" ? "" : "The reminder is being sent.";
}
export function checkedText(post: Post, now: number): string {
  if (!post.checkedMs) return "Reactions haven't been checked yet.";
  const minutes = Math.max(0, Math.round((now - post.checkedMs) / 60_000));
  return `Reactions last checked ${minutes < 1 ? "just now" : minutes < 60 ? `${count(minutes, "minute", "minutes")} ago` : minutes < 1440 ? `${count(Math.round(minutes / 60), "hour", "hours")} ago` : `${count(Math.round(minutes / 1440), "day", "days")} ago`}.`;
}
export const iconText = (icons: readonly string[]) => icons.map((icon) => icon === "none" ? "❌" : `${icon[0]!.toUpperCase()}${icon.slice(1, 2)}${icon[2] ? ` ${icon[2]}` : ""}`).join(", ");
export const reactionsOpen = (post: Post, now: number) => post.state === "posted" && post.meetings.some((meeting) => meeting.startsMs > now);
