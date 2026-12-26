// The post's plan, text and schedule. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { compareMeetings, planMeetings, postContent } from "../src/post.ts";
import { latestSlot, localDate, localInstant, mondayOf, nextMonday, nextSlot, reminderTime } from "../src/time.ts";
import { iconImages } from "../src/icons.ts";
import { meeting } from "./helpers/harness.ts";

const zone = "America/New_York";
const icons = (rows: readonly { icon: string }[]) => rows.map((row) => row.icon);

test("a day with one meeting gets its plain icon, a busy day numbered ones, and a fourth meeting is left out", () => {
  const day = "2027-01-04";
  const plan = planMeetings([meeting("late", day, "20:00", "21:00"), meeting("a", day, "09:00", "10:00"), meeting("b", day, "11:00", "12:00"), meeting("c", day, "13:00", "14:00"), meeting("fri", "2027-01-08", "18:00", "20:00")], ["l-mentor"]);
  assert.deepEqual(plan.meetings.map((item) => [item.icon, item.meetingId]), [["mo1", "a"], ["mo2", "b"], ["mo3", "c"], ["fr", "fri"]]);
  assert.equal(plan.leftOut, 1);
  for (const base of ["su", "mo", "tu", "we", "th", "fr", "sa"]) for (const number of ["", "1", "2", "3"]) assert.match(iconImages[base + number]!, /^iVBOR/);
});

test("a post asks only about meetings for its labels, and never needs more than Discord's 20 reactions", () => {
  const others = meeting("drive", "2027-01-09", "14:00", "17:00", { audienceMode: "labels", audienceLabelIds: ["l-drive"] });
  assert.deepEqual(icons(planMeetings([others], ["l-mentor"]).meetings), []);
  assert.deepEqual(icons(planMeetings([others], ["l-mentor", "l-drive"]).meetings), ["sa"]);
  const full = Array.from({ length: 21 }, (_, index) => meeting(`m${index}`, `2027-01-${String(4 + Math.floor(index / 3)).padStart(2, "0")}`, `${10 + (index % 3) * 2}:00`, `${11 + (index % 3) * 2}:00`));
  assert.deepEqual([planMeetings(full, []).meetings.length, planMeetings(full, []).leftOut], [19, 2]);
});

test("an icon never changes meaning: later meetings take the next number, and a moved one leaves its icon behind", () => {
  const monday = meeting("mon", "2027-01-04", "18:00", "21:00");
  const existing = [{ icon: "mo", meetingId: "mon", localDate: "2027-01-04", removed: false }];
  const earlier = compareMeetings(existing, [meeting("new", "2027-01-04", "08:00", "09:00"), monday], []);
  assert.deepEqual([icons(earlier.updated), icons(earlier.added), earlier.removed], [["mo"], ["mo2"], []]);
  const moved = compareMeetings(existing, [{ ...monday, localDate: "2027-01-05" }], []);
  assert.deepEqual([icons(moved.updated), icons(moved.added), moved.removed], [[], ["tu"], ["mo"]]);
  const busy = ["mo1", "mo2", "mo3"].map((icon) => ({ icon, meetingId: icon, localDate: "2027-01-04", removed: true }));
  assert.equal(compareMeetings(busy, [monday], []).leftOut, 1);
});

test("the text names meetings only on busy days, says who a meeting is for, escapes titles and fits in one message", () => {
  const plan = planMeetings([meeting("x", "2027-01-04", "18:00", "21:00"), meeting("a", "2027-01-09", "09:00", "13:00", { title: "Build **@everyone**" }), meeting("b", "2027-01-09", "14:00", "17:00", { audienceMode: "labels", audienceLabelIds: ["l-drive"] })], ["l-mentor", "l-drive"]);
  const names = new Map([["l-mentor", "Mentor"], ["l-drive", "Drive team"]]);
  const input = { message: "Hello", roleIds: ["1", "2"], test: false, zone, labelIds: ["l-mentor", "l-drive"], labelNames: names, meetings: plan.meetings.map((item) => ({ ...item, emojiId: "9" })) };
  assert.equal(postContent(input), [
    "<@&1> <@&2> Hello", "", "<:rsvp_mo:9> **Monday, Jan 4** · 6:00 to 9:00 PM", "<:rsvp_sa1:9> **Saturday, Jan 9** · Build \\*\\*\\@everyone\\*\\*, 9:00 AM to 1:00 PM",
    "<:rsvp_sa2:9> **Saturday, Jan 9** · Test b, 2:00 to 5:00 PM (Drive team only)", "❌ Can't make any of them"].join("\n"));
  const many = planMeetings(Array.from({ length: 21 }, (_, index) => meeting(`m${index}`, `2027-01-${String(4 + Math.floor(index / 3)).padStart(2, "0")}`, `${10 + (index % 3) * 2}:00`, `${11 + (index % 3) * 2}:00`, { title: "T".repeat(200) })), []).meetings;
  assert.ok(postContent({ ...input, message: "M".repeat(300), roleIds: Array(5).fill("400000000000000001"), labelIds: [], meetings: many.map((item) => ({ ...item, emojiId: "500000000000000001" })) }).length <= 2000);
});

test("the posting time follows local time across clock changes and always asks about the next Monday to Sunday", () => {
  const before = localInstant("2027-03-11", "18:00", zone), after = localInstant("2027-03-18", "18:00", zone);
  assert.equal(after - before, 7 * 86_400_000 - 3_600_000, "the clocks went forward on March 14");
  assert.deepEqual(latestSlot(4, "18:00", zone, before), { atMs: before, weekStart: "2027-03-15" });
  assert.equal(latestSlot(4, "18:00", zone, before - 1).weekStart, "2027-03-08");
  assert.deepEqual(nextSlot(4, "18:00", zone, before), { atMs: after, weekStart: "2027-03-22" });
  assert.equal(localDate(reminderTime(before, "18:00", 3, zone), zone), "2027-03-14");
  assert.deepEqual(["2027-01-03", "2027-01-04", "2027-01-09"].map(nextMonday), ["2027-01-04", "2027-01-11", "2027-01-11"]);
  assert.deepEqual(["2027-01-03", "2027-01-04"].map(mondayOf), ["2026-12-28", "2027-01-04"]);
});
