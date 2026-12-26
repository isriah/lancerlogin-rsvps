// What a weekly post says: which meetings it asks about, the icon each one gets, and the text. Pure functions.
export type PostMeeting = {
  readonly icon: string; readonly emojiId: string | null; readonly title: string; readonly localDate: string; readonly startsMs: number; readonly endsMs: number;
  /** Label IDs the meeting is for, or null for everyone. */
  readonly audience: readonly string[] | null;
};
export type Upcoming = { readonly id: string; readonly title: string; readonly localDate: string; readonly startsAt: string; readonly endsAt: string; readonly audienceMode: "all" | "labels"; readonly audienceLabelIds: readonly string[] };
export type Planned = Omit<PostMeeting, "emojiId"> & { readonly meetingId: string };

export const dayIcons = ["su", "mo", "tu", "we", "th", "fr", "sa"] as const;
export const perDay = 3;
/** Discord allows 20 different reactions on a message; one is "can't make any". */
export const perPost = 19;
export const noneEmoji = "❌";
export const messageLimit = 300;
export const defaultMessage = "Which meetings can you be at next week? React with every one you'll be at.";
export const emojiName = (icon: string) => `rsvp_${icon}`;

const iconDay = (date: string) => dayIcons[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
/** Whether a post for these labels asks about a meeting: it is for everyone, or for at least one of the labels. */
export const concerns = (audience: readonly string[] | null, labelIds: readonly string[]) => !audience || audience.some((id) => labelIds.includes(id));

// An older meeting can have no end: it then ends when it starts, and only its start is shown.
const planned = (meeting: Upcoming, icon: string): Planned => ({
  meetingId: meeting.id, icon, title: meeting.title, localDate: meeting.localDate, startsMs: Date.parse(meeting.startsAt), endsMs: Date.parse(meeting.endsAt ?? "") || Date.parse(meeting.startsAt),
  audience: meeting.audienceMode === "labels" ? [...meeting.audienceLabelIds] : null,
});
const inOrder = (meetings: readonly Upcoming[]) => [...meetings].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));

/** The meetings a new post asks about, with their icons: a plain day icon, or numbered ones on a day with several. */
export function planMeetings(meetings: readonly Upcoming[], labelIds: readonly string[]): { meetings: Planned[]; leftOut: number } {
  const wanted = inOrder(meetings.filter((meeting) => concerns(meeting.audienceMode === "labels" ? meeting.audienceLabelIds : null, labelIds)));
  const days = new Map<string, Upcoming[]>();
  for (const meeting of wanted) days.set(meeting.localDate, [...(days.get(meeting.localDate) ?? []), meeting]);
  const chosen = [...days.values()].flatMap((onDay) => onDay.slice(0, perDay).map((meeting, index) => planned(meeting, onDay.length > 1 ? `${iconDay(meeting.localDate)}${index + 1}` : iconDay(meeting.localDate)))).slice(0, perPost);
  return { meetings: chosen, leftOut: wanted.length - chosen.length };
}

export type Existing = { readonly icon: string; readonly meetingId: string; readonly localDate: string; readonly removed: boolean };
/**
 * What changed since the post. A meeting that is gone, or moved to another day, keeps its icon and is marked removed. A new
 * one takes the day's next unused icon, so an icon never changes meaning; `leftOut` counts those with no icon left.
 */
export function compareMeetings(existing: readonly Existing[], meetings: readonly Upcoming[], labelIds: readonly string[]) {
  const wanted = inOrder(meetings.filter((meeting) => concerns(meeting.audienceMode === "labels" ? meeting.audienceLabelIds : null, labelIds)));
  const updated: Planned[] = []; const added: Planned[] = []; const kept = new Set<string>(); const used = new Set(existing.map((row) => row.icon));
  let leftOut = 0;
  for (const meeting of wanted) {
    const row = existing.find((item) => !item.removed && item.meetingId === meeting.id && item.localDate === meeting.localDate);
    if (row) { kept.add(row.icon); updated.push(planned(meeting, row.icon)); continue; }
    const base = iconDay(meeting.localDate);
    const onDay = [...used].filter((icon) => icon.startsWith(base)).length;
    // After the plain icon comes 2: "Mo" was the day's first.
    const icon = onDay === 0 ? base : [1, 2, 3].map((number) => `${base}${number}`).find((item) => !used.has(item) && !(item.endsWith("1") && used.has(base)));
    if (!icon || onDay >= perDay || used.size >= perPost) { leftOut += 1; continue; }
    used.add(icon); added.push(planned(meeting, icon));
  }
  return { updated, added, removed: existing.filter((row) => !row.removed && !kept.has(row.icon)).map((row) => row.icon), leftOut };
}

/** Discord escapes: a title or label can't add formatting, mentions or links. */
const escape = (text: string) => text.replace(/[\\*_~`|>\[\]()<@#:]/g, (character) => `\\${character}`).replace(/\s+/g, " ").trim();
const shorten = (text: string, limit: number) => text.length > limit ? `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…` : text;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(value: number, options: Intl.DateTimeFormatOptions): string {
  const key = JSON.stringify(options);
  let found = formats.get(key);
  if (!found) { found = new Intl.DateTimeFormat("en-US", options); formats.set(key, found); }
  return found.format(value).replace(/\s/g, " ");
}

/** "6:00 to 9:00 PM", or "9:00 AM to 1:00 PM" across noon. */
export function timeRange(startsMs: number, endsMs: number, zone: string): string {
  const [start, end] = [startsMs, endsMs].map((ms) => format(ms, { hour: "numeric", minute: "2-digit", timeZone: zone })) as [string, string];
  if (endsMs <= startsMs) return start;
  return start.slice(-2) === end.slice(-2) ? `${start.slice(0, -3)} to ${end}` : `${start} to ${end}`;
}
export const dayName = (date: string, weekday: "long" | "short" = "long") => format(Date.parse(`${date}T12:00:00Z`), { timeZone: "UTC", weekday, month: "short", day: "numeric" });

export type PostInput = {
  readonly message: string; readonly roleIds: readonly string[]; readonly test: boolean; readonly zone: string; readonly meetings: readonly (PostMeeting & { readonly removed?: boolean })[];
  readonly labelIds: readonly string[]; readonly labelNames: ReadonlyMap<string, string>;
};

/** How much to say, most first. The last one always fits: 19 bare lines, ten role pings and the longest message. */
const fits = [{ title: 80, label: 30 }, { title: 40, label: 30 }, { title: 20, label: 12 }, { title: 0, label: 12 }, { title: 0, label: 0 }, { title: 0, label: 0, bare: true }] as const;

/** The post's text, within Discord's 2,000 characters: titles are shortened first, then who a meeting is for, then the rest. */
export function postContent(input: PostInput): string {
  const shared = new Map<string, number>();
  for (const meeting of input.meetings) shared.set(meeting.localDate, (shared.get(meeting.localDate) ?? 0) + 1);
  const line = (meeting: PostInput["meetings"][number], limit: { title: number; label: number; bare?: boolean }) => {
    const emoji = meeting.emojiId ? `<:${emojiName(meeting.icon)}:${meeting.emojiId}>` : "";
    const time = timeRange(meeting.startsMs, meeting.endsMs, input.zone);
    if (limit.bare) return `${emoji} ${dayName(meeting.localDate, "short")} · ${time}`.trim();
    const title = limit.title && (shared.get(meeting.localDate) ?? 0) > 1 ? `${escape(shorten(meeting.title, limit.title))}, ` : "";
    // Named only when the post also asks people the meeting is not for.
    const limited = meeting.audience && input.labelIds.some((id) => !meeting.audience!.includes(id));
    const names = limited && limit.label ? input.labelIds.filter((id) => meeting.audience!.includes(id)).map((id) => escape(shorten(input.labelNames.get(id) ?? "", limit.label))).filter(Boolean) : [];
    const text = `**${dayName(meeting.localDate)}** · ${title}${time}${names.length ? ` (${names.join(" and ")} only)` : ""}`;
    return `${emoji} ${meeting.removed ? `~~${text}~~ canceled or moved` : text}`.trim();
  };
  const lead = [input.test ? "**Test.** Reactions here aren't counted." : "", [...input.roleIds.map((id) => `<@&${id}>`), input.message.trim()].join(" ")].filter(Boolean).join("\n");
  let text = "";
  for (const limit of fits) {
    const meetings = "bare" in limit ? input.meetings.filter((meeting) => !meeting.removed) : input.meetings;
    text = `${lead}\n\n${[...meetings.map((meeting) => line(meeting, limit)), `${noneEmoji} Can't make any of them`].join("\n")}`;
    if (text.length <= 2000) break;
  }
  return text;
}
