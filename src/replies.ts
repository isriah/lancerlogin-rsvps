// Works out who replied what from the reactions on one week's posts. Pure functions, used by the page, the reminder and the
// comparison that finds meetings added after a post.
//
// The rules: a person is asked when they have one of a post's labels, about each meeting that is for everyone or for one of
// their labels. One or more meeting icons is a full reply, and the meetings not picked are "not coming". "Can't make any"
// is a full reply too, but together with an icon it is unclear and counts as no reply. A meeting listed on two posts needs
// one answer: a reply on either post answers it.
export type WeekMeeting = { readonly icon: string; readonly meetingId: string; readonly startsMs: number; readonly audience: readonly string[] | null; readonly removed: boolean; readonly late: readonly string[]; readonly users: ReadonlySet<string>; /** Who had "can't make any" when it started, once it has. */ readonly noneAtStart: ReadonlySet<string> | null };
export type WeekPost = { readonly id: string; readonly labelIds: readonly string[]; readonly meetings: readonly WeekMeeting[]; readonly noneUsers: ReadonlySet<string>; /** Replies set by an Admin or Operator: the meetings the member is coming to, and those it answers. */ readonly set: ReadonlyMap<string, { readonly coming: readonly string[]; readonly asked: readonly string[] }> };
export type Person = { readonly id: string; readonly name: string; readonly discordUserId: string | null; readonly labelIds: readonly string[] };

export type Answer = "coming" | "not_coming" | "unknown" | "not_asked";
export type ReplyStatus = "replied" | "none" | "partial" | "unclear" | "no_reply";
export type PersonReply = { readonly person: Person; readonly answers: ReadonlyMap<string, Answer>; readonly status: ReplyStatus; readonly setHere: boolean; /** Asked about a meeting that hasn't started, with no answer yet. */ readonly remind: boolean };

type OnPost = { readonly kind: "none" | "unclear" | "clear"; readonly answer: (meeting: WeekMeeting) => "coming" | "not_coming" | undefined };

function replyOn(post: WeekPost, person: Person, now: number): OnPost {
  const set = post.set.get(person.id);
  if (set) return { kind: "clear", answer: ({ meetingId }) => set.coming.includes(meetingId) ? "coming" : set.asked.includes(meetingId) ? "not_coming" : undefined };
  const id = person.discordUserId;
  if (!id) return { kind: "none", answer: () => undefined };
  const reacted = post.meetings.filter((meeting) => meeting.users.has(id) && isFor(meeting, person));
  const cannot = post.noneUsers.has(id);
  // Only meetings still ahead can make a reply unclear: "can't make any" after Monday's meeting means the rest of the week.
  const unclear = cannot && reacted.some((meeting) => !meeting.removed && meeting.startsMs > now);
  // Someone whose only pick was canceled has still replied.
  const kind = unclear ? "unclear" : reacted.length || cannot ? "clear" : "none";
  return {
    kind,
    answer: (meeting) => {
      const started = meeting.startsMs <= now;
      if (meeting.users.has(id)) return (started ? (meeting.noneAtStart ?? post.noneUsers).has(id) : unclear) ? undefined : "coming";
      if (meeting.late.includes(person.id)) return undefined;
      return kind === "clear" || started && kind === "unclear" ? "not_coming" : undefined;
    },
  };
}
const isFor = (meeting: WeekMeeting, person: Person) => !meeting.audience || meeting.audience.some((id) => person.labelIds.includes(id));
const has = (post: WeekPost, person: Person) => post.labelIds.some((id) => person.labelIds.includes(id));

/** Everyone one post asks, with their answer for each of its meetings. `posts` holds every post for the same week. */
export function repliesFor(post: WeekPost, posts: readonly WeekPost[], people: readonly Person[], now: number): PersonReply[] {
  const listed = post.meetings.filter((meeting) => !meeting.removed);
  return people.filter((person) => has(post, person)).flatMap((person) => {
    const mine = listed.filter((meeting) => isFor(meeting, person));
    if (!mine.length) return [];
    const replies = posts.map((item) => ({ item, reply: replyOn(item, person, now) }));
    const answers = new Map<string, Answer>(listed.map((meeting) => [meeting.meetingId, "not_asked"]));
    for (const meeting of mine) {
      const given = replies.flatMap(({ item, reply }) => item.meetings.filter((other) => !other.removed && other.meetingId === meeting.meetingId).map(reply.answer));
      const set = post.set.get(person.id);
      answers.set(meeting.meetingId, given.includes("coming") ? "coming" : given.includes("not_coming") ? "not_coming" : set || meeting.late.includes(person.id) ? "not_asked" : "unknown");
    }
    const asked = mine.filter((meeting) => answers.get(meeting.meetingId) !== "not_asked");
    const ahead = asked.filter((meeting) => meeting.startsMs > now);
    // While meetings are still ahead, only those need a reply.
    const pool = ahead.length ? ahead : asked;
    const unknown = pool.filter((meeting) => answers.get(meeting.meetingId) === "unknown");
    const unclear = replies.some(({ item, reply }) => reply.kind === "unclear" && item.meetings.some((meeting) => unknown.some((other) => other.meetingId === meeting.meetingId)));
    const status: ReplyStatus = unknown.length ? unclear ? "unclear" : unknown.length < pool.length ? "partial" : "no_reply" : [...answers.values()].includes("coming") ? "replied" : "none";
    return [{ person, answers, status, setHere: post.set.has(person.id), remind: ahead.some((meeting) => answers.get(meeting.meetingId) === "unknown") }];
  });
}

/** Members who have already replied on a post: a meeting added now doesn't ask them again. */
export const repliedOn = (post: WeekPost, people: readonly Person[], now: number) => people.filter((person) => has(post, person) && replyOn(post, person, now).kind === "clear").map((person) => person.id);
