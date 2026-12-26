// What happens when something is held up, changed or canceled part-way through a week. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { postContent, planMeetings } from "../src/post.ts";
import { createHarness, meeting, otherChannelId } from "./helpers/harness.ts";

const before = "2026-12-30T12:00", thursday = "2026-12-31T18:01", saturday = "2027-01-02T18:01";
const statusOf = (page: any, name: string, index = 0) => page.posts[index].people.find((person: any) => person.name === `Test Member ${name}`);
const mentors = ["l-mentor"], both = ["l-mentor", "l-drive"];

test("a reminder held up for a day pings only people who still haven't replied, and replies are read meanwhile", async () => {
  const h = createHarness(before); const [a, b, c] = ["a", "b", "c"].map((letter) => h.person(letter, mentors)) as any[]; await h.setup(); await h.goTo(thursday);
  h.discord.fault = (method, path) => method === "POST" && path.endsWith("/threads") ? "refuse" : undefined;
  await h.goTo(saturday); h.react(a, "mo"); h.react(b, "none"); await h.goTo("2027-01-02T18:20"); await h.goTo("2027-01-03T12:00");
  const page = await h.page(); assert.equal(statusOf(page, "A").status, "replied"); assert.match(page.posts[0].error, /missing a required permission/);
  h.discord.fault = undefined; await h.goTo("2027-01-03T12:15"); await h.goTo("2027-01-03T12:30");
  assert.deepEqual(h.reminders().map((item) => item.mentions.users), [[c.discordUserId]]);
  assert.equal((await h.page()).posts[0].error, null);
  const all = createHarness(before); const only = all.person("a", mentors); await all.setup(); await all.goTo(thursday); all.discord.fault = h.discord.fault = (method, path) => method === "POST" && path.endsWith("/threads") ? "refuse" : undefined;
  await all.goTo(saturday); all.react(only, "mo"); await all.goTo("2027-01-02T18:20"); await all.goTo("2027-01-02T18:40");
  const settled = (await all.page()).posts[0]; assert.deepEqual([settled.reminder.state, settled.error], ["none", null]);
});

test("a reminder still held up when the last meeting starts is dropped", async () => {
  const h = createHarness(before); h.person("a", mentors); await h.setup(); await h.goTo(thursday);
  h.discord.fault = (method, path) => method === "POST" && path.endsWith("/threads") ? "refuse" : undefined; await h.goTo(saturday);
  h.discord.fault = undefined; await h.goTo("2027-01-09T09:30"); await h.goTo("2027-01-09T10:00");
  assert.deepEqual([h.reminders().length, (await h.page()).posts[0].reminder.state], [0, "none"]);
});

test("a second reminder message held up doesn't ping the first one's people again", async () => {
  const h = createHarness(before); await h.setup();
  for (let index = 0; index < 70; index++) h.addPerson(`p${index}`, mentors, String(600000000000000000n + BigInt(index)));
  await h.goTo(thursday); let sends = 0;
  h.discord.fault = (method, path) => method === "POST" && path.endsWith("/messages") && ++sends >= 2 && sends < 4 ? "refuse" : undefined;
  await h.goTo(saturday); h.react({ discordUserId: "600000000000000069" }, "mo");
  for (const time of ["18:15", "18:30", "18:45", "19:00", "19:15"]) await h.goTo(`2027-01-02T${time}`);
  const pinged = h.reminders().flatMap((item) => item.mentions.users);
  assert.deepEqual([h.reminders().length, pinged.length, new Set(pinged).size, pinged.includes("600000000000000069")], [2, 69, 69, false]);
});

test("an icon that can't be added doesn't stop replies being read, and is replaced once it can be", async () => {
  const h = createHarness(before); const a = h.person("a", mentors); await h.setup();
  let broken = true; h.discord.fault = (method, path) => broken && method === "PUT" && path.includes("rsvp_we") ? 400 : undefined;
  await h.goTo(thursday); h.react(a, "mo"); await h.goTo("2026-12-31T18:10");
  assert.equal(statusOf(await h.page(), "A").status, "replied");
  broken = false; h.discord.icons.delete("rsvp_we"); await h.goTo("2026-12-31T18:25"); await h.goTo("2026-12-31T18:40");
  assert.ok(h.posts()[0]!.reactions.has(h.discord.icons.get("rsvp_we")!)); assert.ok(h.posts()[0]!.content.includes(h.discord.icons.get("rsvp_we")!)); assert.equal(h.posts().length, 1);
});

test("canceling every meeting updates the post, and a meeting added later in the week is still asked about", async () => {
  const h = createHarness(before); const a = h.person("a", mentors); const [monday] = h.world.meetings; h.world.meetings = [monday!]; await h.setup(); await h.goTo(thursday);
  h.world.meetings = []; await h.goTo("2026-12-31T18:20"); assert.match(h.posts()[0]!.content, /canceled or moved/);
  h.world.meetings = [meeting("new", "2027-01-07", "18:00", "20:00")]; await h.goTo("2027-01-05T12:00"); await h.goTo("2027-01-05T12:10");
  assert.match(h.posts()[0]!.content, /Thursday, Jan 7/); h.react(a, "th"); await h.goTo("2027-01-05T12:20");
  assert.equal(statusOf(await h.page(), "A").answers.new, "coming"); assert.equal(h.posts().length, 1);
  const count = h.discord.requests.length; await h.goTo("2027-01-11T00:10"); await h.goTo("2027-01-11T00:20"); assert.equal(h.discord.requests.length, count, "nothing is read once the week is over");
});

test("a post that couldn't be sent goes out with the settings saved since, in the channel chosen since", async () => {
  const h = createHarness(before); h.person("a", mentors); const setup = await h.setup();
  h.discord.fault = (method, path) => method === "POST" && path.endsWith("/messages") && !path.includes(otherChannelId) ? "refuse" : undefined; await h.goTo(thursday);
  assert.equal((await h.call("PUT", `/settings/setups/${setup.id}`, { ...setup, channelId: otherChannelId, pingRoles: false, message: "New text", postTime: "17:00" })).status, 200);
  await h.run();
  assert.deepEqual(h.posts().map((item) => [item.channel, item.mentions.roles, item.content.startsWith("New text")]), [[otherChannelId, [], true]]);
});

test("settings changed after the post reach its reminder, and never send one whose time has passed", async () => {
  const change = async (h: any, part: object) => { const [current] = (await h.call("GET", "/settings")).body.setups; assert.equal((await h.call("PUT", `/settings/setups/${current.id}`, { ...current, ...part })).status, 200); await h.run(); };
  const start = async () => { const h = createHarness(before); h.person("a", mentors); await h.setup(); await h.goTo(thursday); return h; };
  let h = await start(); await change(h, { remind: false }); await h.goTo(saturday); assert.equal(h.reminders().length, 0);
  h = await start(); await change(h, { remindDays: 3 }); await h.goTo(saturday); assert.equal(h.reminders().length, 0); await h.goTo("2027-01-03T18:01"); assert.equal(h.reminders().length, 1);
  h = await start(); await change(h, { enabled: false }); await h.goTo("2027-01-03T12:00"); await change(h, { enabled: true }); await h.goTo("2027-01-03T12:30"); assert.equal(h.reminders().length, 0);
  h = await start(); await h.goTo("2027-01-02T12:00"); await change(h, { remindDays: 1 }); assert.equal(h.reminders().length, 0);
  h = await start(); await change(h, { message: "Other text" }); await h.goTo(saturday); assert.equal(h.reminders().length, 1);
});

test("❌ added after Monday's meeting means the rest of the week, not Monday", async () => {
  const h = createHarness(before); const a = h.person("a", mentors); await h.setup(); await h.goTo(thursday); h.react(a, "mo"); await h.goTo("2027-01-04T17:50"); await h.goTo("2027-01-04T18:05");
  h.react(a, "none"); await h.goTo("2027-01-04T18:15");
  const reply = statusOf(await h.page(), "A"); assert.deepEqual([reply.status, reply.answers], ["replied", { mon: "coming", wed: "not_coming", sat: "not_coming" }]);
});

test("Post again isn't offered while RSVPs is still checking for the message", async () => {
  const h = createHarness(before); h.person("a", mentors); await h.setup(); let failures = 1;
  h.discord.fault = (method, path) => method === "POST" && path.endsWith("/messages") && failures-- > 0 ? "lost" : undefined; await h.goTo(thursday);
  const post = (await h.page()).posts[0]; assert.deepEqual([post.state, post.unclearSend], ["sending", false]);
  assert.equal((await h.call("POST", `/weeks/${post.id}/post`)).status, 409); await h.goTo("2026-12-31T18:05"); assert.equal(h.posts().length, 1); assert.equal((await h.page()).posts[0].state, "posted");
});

test("two RSVPs with the same text in one channel never take each other's message", async () => {
  const h = createHarness(before); h.person("a", both); await h.setup({ pingRoles: false }); await h.setup({ pingRoles: false }); let sends = 0;
  h.discord.fault = (method, path) => method === "POST" && path.endsWith("/messages") && ++sends === 1 ? "dropped" : undefined;
  await h.goTo(thursday); await h.goTo("2026-12-31T18:10");
  assert.equal(h.posts().length, 2); assert.equal(new Set(h.db.rows<{ id: string }>("SELECT message_id AS id FROM rsvps_weeks").map((row) => row.id)).size, 2);
});

test("a post with many labels and meetings always fits in one message", () => {
  const labels = ["a", "b", "c", "d", "e", "f"]; const names = new Map(labels.map((id) => [id, `Label name long ${id}`]));
  const all = Array.from({ length: 21 }, (_, index) => meeting(`m${index}`, `2027-09-${27 + Math.floor(index / 7) > 30 ? 30 : 27 + Math.floor(index / 7)}`, `${10 + (index % 3)}:00`, `${12 + (index % 3)}:30`, { title: "*".repeat(200), audienceMode: "labels", audienceLabelIds: labels.slice(1) }));
  const days = all.map((item, index) => { const date = new Date(Date.UTC(2027, 8, 27 + Math.floor(index / 3), 12)).toISOString().slice(0, 10); return meeting(item.id, date, `${10 + (index % 3)}:00`, `${12 + (index % 3)}:30`, { title: item.title, audienceMode: "labels", audienceLabelIds: labels.slice(1) }); });
  const plan = planMeetings(days, labels).meetings; assert.equal(plan.length, 19);
  for (const removed of [false, true]) {
    const text = postContent({ message: "M".repeat(300), roleIds: Array(10).fill("4".repeat(20)), test: false, zone: "America/New_York", labelIds: labels, labelNames: names, meetings: plan.map((item, index) => ({ ...item, emojiId: "5".repeat(20), removed: removed && index < 5 })) });
    assert.ok(text.length <= 2000, String(text.length)); assert.match(text, /Can't make any of them$/);
  }
});

test("a meeting added after the post isn't asked of anyone who had replied, on this post, another one, or by hand", async () => {
  const added = meeting("new", "2027-01-08", "18:00", "20:00");
  // Replied since the last reading.
  let h = createHarness(before); let a = h.person("a", mentors); await h.setup(); await h.goTo(thursday); await h.goTo("2026-12-31T18:10");
  h.react(a, "mo"); h.world.meetings.push(added); await h.goTo("2026-12-31T18:20"); assert.equal(statusOf(await h.page(), "A").answers.new, "not_asked");
  // Replied on the other post.
  h = createHarness(before); a = h.person("a", both); await h.setup(); await h.setup({ labelIds: ["l-drive"] }); await h.goTo(thursday); h.react(a, "mo", h.posts()[0]); await h.goTo("2026-12-31T18:10");
  h.world.meetings.push(added); await h.goTo("2026-12-31T18:20"); await h.goTo("2026-12-31T18:30");
  const page = await h.page(); assert.deepEqual([statusOf(page, "A", 0).answers.new, statusOf(page, "A", 1).answers.new], ["not_asked", "not_asked"]); await h.goTo(saturday); assert.equal(h.reminders().length, 0);
  // Set by hand.
  h = createHarness(before); a = h.person("a", mentors); await h.setup(); await h.goTo(thursday); const { id } = (await h.page()).posts[0];
  await h.call("PUT", `/weeks/${id}/replies`, { memberId: a.id, meetingIds: ["mon"] }); h.world.meetings.push(added); await h.goTo("2026-12-31T18:20");
  assert.equal(statusOf(await h.page(), "A").answers.new, "not_asked");
  await h.call("PUT", `/weeks/${id}/replies`, { memberId: a.id, meetingIds: ["mon"] }); assert.equal(statusOf(await h.page(), "A").answers.new, "not_coming");
});

test("one RSVP that can't be planned doesn't stop another", async () => {
  const h = createHarness(before); h.person("a", mentors); await h.setup(); await h.setup();
  h.world.meetings.push(meeting("no-end", "2027-01-08", "18:00", "20:00", { endsAt: null as any }));
  await h.goTo(thursday); assert.equal(h.posts().length, 2); assert.match(h.posts()[0]!.content, /Friday, Jan 8\*\* · 6:00 PM\n/);
});

test("on Core's cron alone, the post and its reminder still go out once", async () => {
  const h = createHarness("2026-12-31T17:55"); h.person("a", mentors); await h.setup();
  for (let run = 0; run < 12 * 52; run++) { await h.cron(); h.clock.now += 300_000; }
  assert.deepEqual([h.posts().length, h.reminders().length], [1, 1]);
});

test("turning reminders off between two messages of one reminder stops the second", async () => {
  const h = createHarness(before); const setup = await h.setup();
  for (let index = 0; index < 70; index++) h.addPerson(`p${index}`, mentors, String(600000000000000000n + BigInt(index)));
  await h.goTo(thursday); let sends = 0; h.discord.fault = (method, path) => method === "POST" && path.endsWith("/messages") && ++sends === 2 ? "refuse" : undefined;
  await h.goTo(saturday); assert.equal((await h.call("PUT", `/settings/setups/${setup.id}`, { ...setup, remind: false })).status, 200); await h.goTo("2027-01-02T18:30");
  assert.deepEqual([h.reminders().length, (await h.page()).posts[0].reminder.state], [1, "sent"]);
});
