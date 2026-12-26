// Works out who replied what from the reactions on one week's posts. Pure functions, used by the page, the reminder and the
// comparison that finds meetings added after a post.
//
// The rules: a person is asked when they have one of a post's labels, about each meeting that is for everyone or for one of
// their labels. One or more meeting icons is a full reply, and the meetings not picked are "not coming". "Can't make any"
// is a full reply too, but together with an icon it is unclear and counts as no reply. A meeting listed on two posts needs
// one answer: a reply on either post answers it.
export type WeekMeeting = { readonly icon: string; readonly meetingId: string; readonly startsMs: number; readonly audience: readonly string[] | null; readonly removed: boolean; readonly late: readonly string[]; readonly users: ReadonlySet<string> };
export type WeekPost = { readonly id: string; readonly labelIds: readonly string[]; readonly meetings: readonly WeekMeeting[]; readonly noneUsers: ReadonlySet<string>; /** Replies set by an Admin or Operator: the meeting IDs the member is coming to. */ readonly set: ReadonlyMap<string, readonly string[]> };
export type Person = { readonly id: string; readonly name: string; readonly discordUserId: string | null; readonly labelIds: readonly string[] };

export type Answer = "coming" | "not_coming" | "unknown" | "not_asked";
export type ReplyStatus = "replied" | "none" | "partial" | "unclear" | "no_reply";
export type PersonReply = { readonly person: Person; readonly answers: ReadonlyMap<string, Answer>; readonly status: ReplyStatus; readonly setHere: boolean; /** Asked about a meeting that hasn't started, with no answer yet. */ readonly remind: boolean };

type OnPost = { readonly kind: "none" | "unclear" | "clear"; readonly coming: ReadonlySet<string> };

function replyOn(post: WeekPost, person: Person): OnPost {
  const set = post.set.get(person.id);
  if (set) return { kind: "clear", coming: new Set(set) };
  const id = person.discordUserId;
  if (!id) return { kind: "none", coming: new Set() };
  const reacted = post.meetings.filter((meeting) => meeting.users.has(id) && isFor(meeting, person));
  const picked = reacted.filter((meeting) => !meeting.removed).map((meeting) => meeting.meetingId);
  const cannot = post.noneUsers.has(id);
  if (picked.length && cannot) return { kind: "unclear", coming: new Set() };
  // Someone whose only pick was canceled has still replied.
  return { kind: reacted.length || cannot ? "clear" : "none", coming: new Set(picked) };
}
const isFor = (meeting: WeekMeeting, person: Person) => !meeting.audience || meeting.audience.some((id) => person.labelIds.includes(id));
const has = (post: WeekPost, person: Person) => post.labelIds.some((id) => person.labelIds.includes(id));

/** Everyone one post asks, with their answer for each of its meetings. `posts` holds every post for the same week. */
export function repliesFor(post: WeekPost, posts: readonly WeekPost[], people: readonly Person[], now: number): PersonReply[] {
  return people.filter((person) => has(post, person)).flatMap((person) => {
    const replies = posts.map((item) => ({ item, reply: replyOn(item, person) }));
    const answers = new Map<string, Answer>();
    let remind = false;
    for (const meeting of post.meetings) {
      if (meeting.removed) continue;
      if (!isFor(meeting, person)) { answers.set(meeting.meetingId, "not_asked"); continue; }
      const listed = replies.filter(({ item, reply }) => reply.kind === "clear" && item.meetings.some((other) => !other.removed && other.meetingId === meeting.meetingId));
      if (listed.some(({ reply }) => reply.coming.has(meeting.meetingId))) answers.set(meeting.meetingId, "coming");
      else if (listed.some(({ item }) => item.set.has(person.id) || !item.meetings.some((other) => other.meetingId === meeting.meetingId && other.late.includes(person.id)))) answers.set(meeting.meetingId, "not_coming");
      else if (meeting.late.includes(person.id)) answers.set(meeting.meetingId, "not_asked");
      else { answers.set(meeting.meetingId, "unknown"); if (meeting.startsMs > now) remind = true; }
    }
    const asked = [...answers.values()].filter((answer) => answer !== "not_asked");
    if (!asked.length && ![...answers.keys()].some((id) => post.meetings.some((meeting) => meeting.meetingId === id && isFor(meeting, person)))) return [];
    const unknown = asked.filter((answer) => answer === "unknown").length;
    const unclear = replies.some(({ item, reply }) => reply.kind === "unclear" && item.meetings.some((meeting) => answers.get(meeting.meetingId) === "unknown"));
    const status: ReplyStatus = unknown ? unclear ? "unclear" : unknown < asked.length ? "partial" : "no_reply" : asked.includes("coming") ? "replied" : "none";
    return [{ person, answers, status, setHere: post.set.has(person.id), remind }];
  });
}

/** Members who have already replied on a post: a meeting added now doesn't ask them again. */
export const repliedOn = (post: WeekPost, people: readonly Person[]) => people.filter((person) => has(post, person) && replyOn(post, person).kind === "clear").map((person) => person.id);
