// The weekly cycle through the real job and routes: post, read, remind. The week asked about is Monday, January 4, 2027.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { channelId, createHarness, meeting } from "./helpers/harness.ts";

const before = "2026-12-30T12:00", thursday = "2026-12-31T18:01", saturday = "2027-01-02T18:01";
const mentorRole = "400000000000000001", driveRole = "400000000000000002";
const statusOf = (page: any, name: string) => page.posts[0].people.find((person: any) => person.name === `Test Member ${name}`);

test("a week: one post that pings the role, icons in order, replies read, and one reminder in a thread to the right people", async () => {
  const h = createHarness(before); const [a, b, c, d] = ["a", "b", "c", "d"].map((letter) => h.person(letter, ["l-mentor"])) as any[]; h.person("e", ["l-mentor"], false); h.person("f", []);
  await h.setup(); await h.goTo("2026-12-31T17:55"); assert.equal(h.posts().length, 0);
  await h.goTo(thursday); await h.goTo("2026-12-31T18:10");
  assert.equal(h.posts().length, 1);
  assert.deepEqual(h.posts()[0]!.mentions, { roles: [mentorRole], users: [] });
  assert.deepEqual([...h.posts()[0]!.reactions.keys()], [...["mo", "we", "sa"].map((icon) => h.discord.icons.get(`rsvp_${icon}`)!), "❌"]);
  h.react(a, "mo"); h.react(a, "sa"); h.react(b, "none"); h.react(c, "mo"); h.react(c, "none"); h.react({ discordUserId: "599999999999999999" }, "we");
  await h.goTo("2026-12-31T18:20");
  const page = await h.page();
  assert.deepEqual(page.posts[0].people.map((person: any) => [person.name.at(-1), person.status, person.paired]), [["A", "replied", true], ["B", "none", true], ["C", "unclear", true], ["D", "no_reply", true], ["E", "no_reply", false]]);
  assert.deepEqual(statusOf(page, "A").answers, { mon: "coming", wed: "not_coming", sat: "coming" });
  assert.deepEqual(page.posts[0].unpaired, [{ name: "user-99", icons: ["we"] }]);
  assert.equal(page.posts[0].reminder.people, 2);
  // D replies just before the reminder is due: the fresh reading finds it, so only C is pinged.
  h.clock.now += 0; await h.goTo("2027-01-02T17:59"); h.react(d, "we");
  await h.goTo(saturday);
  assert.equal(h.reminders().length, 1);
  assert.deepEqual(h.reminders()[0]!.mentions, { roles: [], users: [c.discordUserId] });
  assert.match(h.reminders()[0]!.content, /reply for next week\. React on \[the weekly post\]/);
  assert.equal(h.reminders()[0]!.channel, h.posts()[0]!.id, "in the thread on the post");
  for (const time of ["2027-01-02T18:30", "2027-01-03T18:00", "2027-01-05T18:00"]) await h.goTo(time);
  assert.deepEqual([h.posts().length, h.reminders().length], [1, 1]);
  assert.ok(h.mostRequests() <= 3, `a slice made ${h.mostRequests()} Discord requests`);
});

test("no thread or reminder when everyone has replied", async () => {
  const h = createHarness(before); const a = h.person("a", ["l-mentor"]); await h.setup(); await h.goTo(thursday); h.react(a, "mo"); await h.goTo(saturday);
  assert.deepEqual([h.discord.threads.size, h.reminders().length, (await h.page()).posts[0].reminder.state], [0, 0, "none"]);
});

test("a send whose answer is lost is found in the channel, never sent twice; one that never arrived is sent again", async () => {
  for (const [fault, where] of [["lost", "post"], ["dropped", "post"], ["lost", "reminder"], ["dropped", "reminder"]] as const) {
    const h = createHarness(before); h.person("a", ["l-mentor"]); await h.setup();
    let failures = 1;
    const sends = (path: string) => path.endsWith("/messages") && path.includes(channelId) === (where === "post");
    h.discord.fault = (method, path) => method === "POST" && sends(path) && failures-- > 0 ? fault : undefined;
    await h.goTo(thursday); await h.goTo("2026-12-31T18:15"); await h.goTo("2026-12-31T18:30");
    await h.goTo(saturday); await h.goTo("2027-01-02T18:15"); await h.goTo("2027-01-02T18:30");
    assert.deepEqual([h.posts().length, h.reminders().length], [1, 1], `${where} ${fault}`);
    assert.equal(h.posts()[0]!.reactions.size, 4, `${where} ${fault}`);
  }
});

test("when the channel can't settle it, nothing is sent until a person chooses Post again", async () => {
  const h = createHarness(before); h.person("a", ["l-mentor"]); await h.setup();
  let failures = 1; h.discord.fault = (method, path) => method === "POST" && path.endsWith("/messages") && failures-- > 0 ? "dropped" : undefined;
  await h.goTo(thursday);
  for (let index = 0; index < 120; index++) h.discord.messages.push({ id: String((BigInt(h.clock.now + index - 1_420_070_400_000) << 22n) + 5n), channel: channelId, content: "chat", mentions: { roles: [], users: [] }, reactions: new Map(), edits: 0, bot: false });
  await h.goTo("2026-12-31T18:15"); await h.goTo("2027-01-01T18:15");
  const post = (await h.page()).posts[0]; assert.equal(post.unclearSend, true);
  assert.equal(h.posts().filter((item) => item.bot).length, 0);
  assert.equal((await h.call("POST", `/weeks/${post.id}/post`)).status, 200);
  await h.run(); assert.equal(h.posts().filter((item) => item.bot).length, 1);
  assert.equal((await h.call("POST", `/weeks/${post.id}/post`)).status, 409);
});

test("a refused post is explained, tried again, posted late, and dropped once the week has started", async () => {
  const h = createHarness(before); h.person("a", ["l-mentor"]); await h.setup();
  h.discord.fault = (method, path) => method === "POST" && path.endsWith("/messages") ? "refuse" : undefined;
  await h.goTo(thursday); assert.match((await h.page()).posts[0].error, /missing a required permission/);
  h.discord.fault = undefined; await h.goTo("2027-01-03T23:00"); assert.equal(h.posts().length, 1);
  const late = createHarness(before); late.person("a", ["l-mentor"]); await late.setup(); late.discord.ready = false;
  await late.goTo("2027-01-03T12:00"); late.discord.ready = true; await late.goTo("2027-01-04T00:05");
  assert.deepEqual([late.posts().length, (await late.page()).posts[0].state], [0, "missed"]);
});

test("a week without meetings isn't posted until one is added, and turning an RSVP on never posts for a time already past", async () => {
  const h = createHarness(before); h.person("a", ["l-mentor"]); const meetings = h.world.meetings; h.world.meetings = [];
  const setup = await h.setup(); await h.goTo(thursday); assert.equal(h.posts().length, 0);
  h.world.meetings = meetings; await h.goTo("2027-01-01T09:00"); assert.equal(h.posts().length, 1);
  const off = createHarness("2027-01-01T09:00"); off.person("a", ["l-mentor"]); const made = await off.setup({ enabled: false });
  assert.equal((await off.call("PUT", `/settings/setups/${made.id}`, { ...made, enabled: true })).status, 200);
  await off.run(); await off.goTo("2027-01-02T09:00"); assert.equal(off.posts().length, 0);
  assert.equal((await h.call("PUT", `/settings/setups/${setup.id}`, { ...setup, revision: 9 })).status, 409);
});

test("meetings changed after the post: the text follows, a new icon is added, nobody is pinged and earlier replies stand", async () => {
  const h = createHarness(before); const a = h.person("a", ["l-mentor"]), b = h.person("b", ["l-mentor"]); await h.setup(); await h.goTo(thursday);
  h.react(a, "we"); await h.goTo("2026-12-31T18:10");
  h.world.meetings = [...h.world.meetings.filter((item) => item.id !== "wed"), meeting("mon-early", "2027-01-04", "16:00", "17:30")];
  await h.goTo("2026-12-31T18:20"); await h.goTo("2026-12-31T18:30");
  const text = h.posts()[0]!.content;
  assert.match(text, /~~\*\*Wednesday, Jan 6\*\*.*~~ canceled or moved/); assert.match(text, /rsvp_mo2:\d+> \*\*Monday, Jan 4\*\* · Test mon-early, 4:00 to 5:30 PM/); assert.match(text, /rsvp_mo:\d+> \*\*Monday/);
  assert.ok(h.posts()[0]!.reactions.has(h.discord.icons.get("rsvp_mo2")!)); assert.equal(h.posts().length, 1);
  const page = await h.page();
  assert.deepEqual(statusOf(page, "A").answers, { mon: "not_coming", sat: "not_coming", "mon-early": "not_asked" });
  assert.deepEqual([statusOf(page, "A").status, statusOf(page, "B").status], ["none", "no_reply"]);
  h.react(a, "mo2"); await h.goTo("2026-12-31T18:40"); assert.equal(statusOf(await h.page(), "A").answers["mon-early"], "coming");
  await h.goTo(saturday); assert.deepEqual(h.reminders().map((item) => item.mentions.users), [[b.discordUserId]]);
});

test("two labels: one post, one reply each, and a meeting for one label isn't asked of the other", async () => {
  const h = createHarness(before); h.world.meetings.push(meeting("drive", "2027-01-09", "14:00", "17:00", { audienceMode: "labels", audienceLabelIds: ["l-drive"] }));
  const mentor = h.person("a", ["l-mentor"]), both = h.person("b", ["l-mentor", "l-drive"]); h.person("c", ["l-drive"]);
  await h.setup({ labelIds: ["l-mentor", "l-drive"] }); await h.goTo(thursday);
  assert.deepEqual(h.posts().map((item) => item.mentions.roles), [[mentorRole, driveRole]]);
  h.react(mentor, "sa2"); h.react(both, "sa2"); await h.goTo("2026-12-31T18:10");
  const page = await h.page();
  assert.deepEqual([statusOf(page, "A").answers.drive, statusOf(page, "A").status], ["not_asked", "no_reply"], "a reaction to someone else's meeting isn't a reply");
  assert.deepEqual([statusOf(page, "B").answers.drive, statusOf(page, "B").status], ["coming", "replied"]);
});

test("two separate RSVPs: a reply on either answers the meetings on both, and reminders cover only what is unanswered", async () => {
  const h = createHarness(before); h.world.meetings.push(meeting("drive", "2027-01-08", "18:00", "20:00", { audienceMode: "labels", audienceLabelIds: ["l-drive"] }));
  const both = h.person("a", ["l-mentor", "l-drive"]), other = h.person("b", ["l-mentor", "l-drive"]);
  await h.setup(); await h.setup({ labelIds: ["l-drive"] }); await h.goTo(thursday); await h.goTo("2026-12-31T18:10");
  const [mentors, drive] = h.posts(); h.react(both, "mo", mentors); h.react(other, "fr", drive); await h.goTo("2026-12-31T18:20");
  const page = await h.page(); const find = (index: number, name: string) => page.posts[index].people.find((person: any) => person.name.endsWith(name));
  assert.equal(find(0, "B").status, "none"); assert.deepEqual([find(1, "A").status, find(1, "A").answers.mon, find(1, "A").answers.drive], ["partial", "coming", "unknown"]);
  await h.goTo(saturday); assert.deepEqual(h.reminders().map((item) => [item.channel, item.mentions.users]), [[drive!.id, [both.discordUserId]]]);
});

test("replies are fixed once a meeting starts; an Operator can set and clear one", async () => {
  const h = createHarness(before); const a = h.person("a", ["l-mentor"]); await h.setup(); await h.goTo(thursday); h.react(a, "mo"); h.react(a, "we"); await h.goTo("2027-01-04T17:55");
  await h.goTo("2027-01-04T18:01"); h.react(a, "mo", undefined, false); h.react(a, "we", undefined, false); await h.goTo("2027-01-04T20:00");
  let page = await h.page(); assert.deepEqual([statusOf(page, "A").answers.mon, statusOf(page, "A").answers.wed], ["coming", "not_coming"]);
  const path = `/weeks/${page.posts[0].id}/replies`; const operator = { role: "operator" as const };
  page = (await h.call("PUT", path, { memberId: a.id, meetingIds: ["sat"] }, operator)).body;
  assert.deepEqual([statusOf(page, "A").answers.sat, statusOf(page, "A").answers.mon, statusOf(page, "A").setHere], ["coming", "not_coming", true]);
  assert.equal((await h.call("PUT", path, { memberId: a.id, meetingIds: ["nope"] }, operator)).status, 400);
  page = (await h.call("PUT", path, { memberId: a.id, meetingIds: null }, operator)).body; assert.equal(statusOf(page, "A").answers.mon, "coming");
  assert.deepEqual(h.db.rows<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'rsvps.reply%' ORDER BY rowid").map((row) => row.action), ["rsvps.reply.set", "rsvps.reply.clear"]);
});

test("Send reminder now works once, and a test post pings nobody and never counts", async () => {
  const h = createHarness(before); h.person("a", ["l-mentor"]); const setup = await h.setup({ remind: false });
  assert.equal((await h.call("POST", `/settings/setups/${setup.id}/test`)).status, 202); await h.run();
  assert.deepEqual(h.posts().map((item) => [item.mentions.roles.length, item.content.startsWith("**Test.**"), item.content.includes("<@&"), item.reactions.size]), [[0, true, false, 4]]);
  assert.equal((await h.page()).posts.length, 0);
  await h.goTo(thursday); assert.equal(h.posts().length, 2); await h.goTo(saturday); assert.equal(h.reminders().length, 0);
  const { id } = (await h.page()).posts[0];
  assert.equal((await h.call("POST", `/weeks/${id}/remind`)).status, 200); await h.run(); assert.equal(h.reminders().length, 1);
  assert.equal((await h.call("POST", `/weeks/${id}/remind`)).status, 409); await h.run(); assert.equal(h.reminders().length, 1);
});

test("a restore never sends what was waiting: not the post, not the reminder", async () => {
  const { neutralize, pausedOperations, backupTables } = await import("../src/backup.ts");
  for (const stop of ["2026-12-31T18:10", "2026-12-31T17:00"]) {
    const h = createHarness(before); h.person("a", ["l-mentor"]); await h.setup(); await h.goTo(stop);
    const rows = Object.fromEntries(Object.entries(backupTables).map(([table, columns]) => [table, h.db.rows(`SELECT ${columns.join(",")} FROM ${table}`)]));
    assert.equal(pausedOperations(rows), stop.endsWith("18:10") ? 1 : 0);
    const restored = neutralize(rows, { restoredAt: new Date(Date.parse("2027-01-02T12:00:00-05:00")).toISOString() });
    for (const table of Object.keys(backupTables).reverse()) h.db.run(`DELETE FROM ${table}`);
    for (const [table, items] of Object.entries(restored)) for (const row of items) h.db.run(`INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row) as any[]);
    const count = h.posts().length; await h.goTo("2027-01-02T12:01"); await h.goTo(saturday); await h.goTo("2027-01-03T12:00");
    assert.deepEqual([h.posts().length, h.reminders().length], [count, 0]);
  }
});

test("settings are for Admins, changes need the dashboard, wrong fields are named, and deleting an RSVP removes its posts", async () => {
  const h = createHarness(before); h.person("a", ["l-mentor"]); const setup = await h.setup(); await h.goTo(thursday);
  assert.equal((await h.call("GET", "/settings", undefined, { role: "operator" })).status, 403);
  assert.equal((await h.call("DELETE", `/settings/setups/${setup.id}`, undefined, { origin: "https://elsewhere.example.test" })).status, 403);
  for (const [field, value] of [["labelIds", []], ["labelIds", ["l-nope"]], ["channelId", "x"], ["postWeekday", 7], ["postTime", "25:00"], ["message", " "], ["message", "x".repeat(301)], ["remindDays", 0]] as const)
    assert.deepEqual([(await h.call("PUT", `/settings/setups/${setup.id}`, { ...setup, [field]: value })).body.field], [field]);
  assert.equal((await h.call("GET", "", undefined, { role: "operator" })).status, 200);
  assert.equal((await h.call("DELETE", `/settings/setups/${setup.id}`)).body.setups.length, 0);
  for (const table of ["setups", "weeks", "meetings"]) assert.equal(h.db.rows(`SELECT 1 FROM rsvps_${table}`).length, 0);
});

test("a check with nothing new leaves the post's text alone; a change is shown at once and a renamed label within the hour", async () => {
  const h = createHarness(before); h.person("a", ["l-mentor"]);
  h.world.meetings[1] = meeting("wed", "2027-01-06", "18:00", "21:00", { audienceMode: "labels", audienceLabelIds: ["l-mentor"] });
  await h.setup({ labelIds: ["l-mentor", "l-drive"] }); await h.goTo(thursday); await h.goTo("2026-12-31T18:10");
  const post = h.posts()[0]!; assert.match(post.content, /Mentor only/);
  h.world.labels[0] = { ...h.world.labels[0]!, name: "Coach" };
  await h.goTo("2026-12-31T18:20"); assert.equal(post.edits, 0);
  h.world.meetings[0] = meeting("mon", "2027-01-04", "17:00", "21:00");
  await h.goTo("2026-12-31T18:26"); assert.match(post.content, /5:00 to 9:00 PM/); assert.match(post.content, /Coach only/); assert.equal(post.edits, 1);
  h.world.labels[0] = { ...h.world.labels[0]!, name: "Guide" };
  await h.goTo("2026-12-31T18:40"); assert.equal(post.edits, 1);
  await h.goTo("2026-12-31T19:02"); assert.match(post.content, /Guide only/); assert.equal(post.edits, 2);
});

test("a changed text that Discord refuses is sent again later in the same hour", async () => {
  const h = createHarness(before); h.person("a", ["l-mentor"]); await h.setup(); await h.goTo(thursday); await h.goTo("2026-12-31T18:10");
  let failures = 1; h.discord.fault = (method) => method === "PATCH" && failures-- > 0 ? "refuse" : undefined;
  h.world.meetings[0] = meeting("mon", "2027-01-04", "17:00", "21:00");
  await h.goTo("2026-12-31T18:16"); assert.equal(h.posts()[0]!.edits, 0);
  await h.goTo("2026-12-31T18:30"); assert.match(h.posts()[0]!.content, /5:00 to 9:00 PM/);
});
