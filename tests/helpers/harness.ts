// Runs the plugin's job and routes as Core does, against an in-memory database, a settable clock and a stand-in Discord that
// keeps messages, reactions, threads and the bot's icons. Every person is synthetic.
import "./sdk-hooks.ts";
import { createTestDatabase } from "./d1.ts";
import { HttpError, world, type Meeting } from "./module-sdk-stub.ts";

const { default: api } = await import("../../src/api.ts") as { default: any };
export const dashboard = "https://site.example.test";
const epoch = 1_420_070_400_000;

export class DiscordFailure extends HttpError { readonly discord: number; constructor(discord: number) { super(502, `Discord rejected the request (${discord})`); this.discord = discord; } }
type Message = { id: string; channel: string; content: string; mentions: { roles: string[]; users: string[] }; reactions: Map<string, Set<string>>; edits: number; bot: boolean };

export const guildId = "100000000000000001", channelId = "200000000000000001", botId = "300000000000000001", otherChannelId = "200000000000000002";
export const at = (local: string) => Date.parse(`${local}:00-05:00`);
export const meeting = (id: string, localDate: string, start: string, end: string, extra: Partial<Meeting> = {}): Meeting => ({ id, title: `Test ${id}`, localDate, startsAt: new Date(at(`${localDate}T${start}`)).toISOString(), endsAt: new Date(at(`${localDate}T${end}`)).toISOString(), required: true, audienceMode: "all", audienceLabelIds: [], ...extra });

export function createHarness(start: string) {
  const db = createTestDatabase();
  const clock = { now: at(start) };
  let sequence = 0;
  const id = () => String((BigInt(clock.now - epoch) << 22n) + BigInt(++sequence));
  const label = (key: string, name: string, role: string) => ({ id: key, name, active: true, color: null, discordRole: { id: role, name, guildId } });
  world.zone = "America/New_York"; world.attendance = true;
  world.labels = [label("l-mentor", "Mentor", "400000000000000001"), label("l-drive", "Drive team", "400000000000000002")];
  world.roster = [];
  world.meetings = [meeting("mon", "2027-01-04", "18:00", "21:00"), meeting("wed", "2027-01-06", "18:00", "21:00"), meeting("sat", "2027-01-09", "09:00", "13:00")];
  const person = (letter: string, labels: string[], paired = true) => addPerson(letter, labels, paired ? `50000000000000000${letter.charCodeAt(0) - 96}` : null);
  const addPerson = (letter: string, labels: string[], discordUserId: string | null) => {
    const member = { id: `m-${letter}`, firstName: "Test Member", lastName: letter.toUpperCase(), discordUserId, labels: labels.map((key) => ({ id: key, name: key })) };
    db.run("INSERT INTO members(id,installation_id,external_id,first_name,last_name) VALUES (?,?,?,?,?)", member.id, "primary", member.id, member.firstName, member.lastName);
    world.roster.push(member);
    return member;
  };

  const discord = {
    messages: [] as Message[], icons: new Map<string, string>(), threads: new Set<string>(), requests: [] as string[],
    /** Asked before each request. "refuse" answers 403 without doing it; "lost" does it but loses the answer; a number is Discord's status. */
    fault: undefined as ((method: string, path: string) => "refuse" | "lost" | "dropped" | number | undefined) | undefined,
    ready: true,
  };
  const reactionKey = (path: string) => { const text = decodeURIComponent(path); return text.includes(":") ? text.split(":")[1]! : text; };
  function answer(method: string, path: string, body: any): unknown {
    let match: RegExpExecArray | null;
    if (path === "/applications/@me") return { id: botId };
    if (path === "/users/@me") return { id: botId };
    if (/^\/applications\/\d+\/emojis$/.test(path)) {
      if (method === "GET") return { items: [...discord.icons].map(([name, key]) => ({ id: key, name })) };
      if (!/^data:image\/png;base64,iVBOR/.test(body.image)) throw new DiscordFailure(400);
      const key = id(); discord.icons.set(body.name, key); return { id: key };
    }
    if (path === `/guilds/${guildId}/channels`) return [{ id: channelId, name: "mentors", type: 0, position: 1 }, { id: otherChannelId, name: "drivers", type: 0, position: 2 }, { id: "200000000000000009", name: "voice", type: 2 }];
    if ((match = /^\/channels\/(\d+)$/.exec(path))) { if (match[1] === channelId || match[1] === otherChannelId) return { id: channelId, guild_id: guildId, type: 0, name: "mentors" }; if (discord.threads.has(match[1]!)) return { id: match[1] }; throw new DiscordFailure(404); }
    if ((match = /^\/channels\/(\d+)\/messages(?:\?limit=100&after=(\d+))?$/.exec(path))) {
      const channel = match[1]!;
      if (method === "GET") return discord.messages.filter((item) => item.channel === channel && BigInt(item.id) > BigInt(match![2]!)).sort((a, b) => a.id < b.id ? -1 : 1).slice(0, 100).reverse().map((item) => ({ id: item.id, content: item.content, author: { bot: item.bot } }));
      const message: Message = { id: id(), channel, content: body.content, mentions: { roles: body.allowed_mentions.roles, users: body.allowed_mentions.users }, reactions: new Map(), edits: 0, bot: true };
      discord.messages.push(message); return { id: message.id };
    }
    const message = discord.messages.find((item) => item.id === /\/messages\/(\d+)/.exec(path)?.[1]);
    if (!message) throw new DiscordFailure(404);
    if (/\/messages\/\d+$/.test(path)) {
      if (method === "PATCH") { if (body.allowed_mentions.parse.length || body.allowed_mentions.roles || body.allowed_mentions.users) throw new Error("an edit must not ping"); message.content = body.content; message.edits += 1; return {}; }
      return { reactions: [...message.reactions].map(([key, users]) => ({ count: users.size, emoji: /^\d+$/.test(key) ? { id: key, name: "x" } : { id: null, name: key } })) };
    }
    if (/\/threads$/.test(path)) { if (discord.threads.has(message.id)) throw new DiscordFailure(400); discord.threads.add(message.id); return { id: message.id }; }
    if ((match = /\/reactions\/([^/?]+)\/@me$/.exec(path))) { const key = reactionKey(match[1]!); message.reactions.set(key, (message.reactions.get(key) ?? new Set()).add(botId)); return {}; }
    if ((match = /\/reactions\/([^/?]+)\?/.exec(path))) return [...(message.reactions.get(reactionKey(match[1]!)) ?? [])].map((user) => ({ id: user, username: `user-${user.slice(-2)}`, bot: user === botId }));
    throw new Error(`unexpected ${method} ${path}`);
  }
  const client = {
    guildId,
    async request(path: string, init: RequestInit) {
      const method = init.method ?? "GET"; discord.requests.push(`${method} ${path}`);
      const fault = discord.fault?.(method, path);
      if (fault === "refuse") throw new HttpError(502, "Discord denied this request because the bot is missing a required permission.");
      if (fault === "dropped") throw new TypeError("fetch failed");
      if (typeof fault === "number") throw new DiscordFailure(fault);
      const body = structuredClone(answer(method, path, init.body ? JSON.parse(String(init.body)) : undefined));
      if (fault === "lost") throw new TypeError("fetch failed");
      return { body };
    },
  };
  const service = { ready: async () => discord.ready, client: async () => client, providerStatus: (error: unknown) => error instanceof DiscordFailure ? error.discord : undefined, retryAfterMs: () => undefined };

  const RealDate = Date.now;
  const withClock = async <T>(run: () => Promise<T>) => { Date.now = () => clock.now; try { return await run(); } finally { Date.now = RealDate; } };
  let mostRequests = 0;
  /** Run the job until it has nothing left, a second a slice, as the scheduler does. */
  async function run() {
    let cursor: string | undefined;
    for (let slice = 0; slice < 200; slice++) {
      const before = discord.requests.length;
      const result = await withClock(() => api.jobs["rsvps.run"]({ db, services: { discord: service }, scheduler: { steps: true, ...(cursor ? { cursor } : {}) } }));
      cursor = result.cursor;
      mostRequests = Math.max(mostRequests, discord.requests.length - before);
      if (!result.more) return;
      clock.now += 1000;
    }
    throw new Error("the job never ran out of work");
  }
  /** One run where Core's cron does the work, without the scheduler that continues at once. */
  const cron = () => withClock(() => api.jobs["rsvps.run"]({ db, services: { discord: service }, scheduler: { steps: false } }));
  const goTo = async (local: string) => { clock.now = at(local); await run(); };
  async function call(method: string, path: string, body?: unknown, options: { role?: "admin" | "operator"; origin?: string } = {}) {
    const url = new URL(`https://worker.example.test/admin/rsvps${path}`); const role = options.role ?? "admin";
    try {
      const response: Response | undefined = await withClock(() => api.routes["/admin/rsvps"]({
        request: new Request(url, { method }), url, db, services: { discord: service }, json: async () => body,
        async requireRole(roles: string[]) { if (!roles.includes(role)) throw new HttpError(403, "Your role cannot perform this action"); return { userId: "u-admin", role }; },
        requireDashboardOrigin(message: string) { if ((options.origin ?? dashboard) !== dashboard) throw new HttpError(403, message); },
      }));
      return response ? { status: response.status, body: await response.json() as any } : { status: 404, body: undefined };
    } catch (error) { if (error instanceof HttpError) return { status: error.status, body: { error: error.message } as any }; throw error; }
  }
  const setup = async (extra: Record<string, unknown> = {}) => {
    const reply = await call("POST", "/settings/setups", { enabled: true, labelIds: ["l-mentor"], channelId, postWeekday: 4, postTime: "18:00", message: "Which meetings can you be at next week?", pingRoles: true, remind: true, remindDays: 2, ...extra });
    clock.now += 1000;
    if (reply.status !== 201) throw new Error(JSON.stringify(reply));
    return reply.body.setups.at(-1);
  };
  const isPost = (item: Message) => item.channel === channelId || item.channel === otherChannelId;
  const posts = () => discord.messages.filter(isPost);
  const reminders = () => discord.messages.filter((item) => !isPost(item));
  /** A person clicks an icon, or takes it back. "none" is "can't make any". */
  const react = (member: { discordUserId: string | null }, icon: string, message = posts().at(-1)!, on = true) => {
    const key = icon === "none" ? "❌" : discord.icons.get(`rsvp_${icon}`)!; const users = message.reactions.get(key);
    if (!users) throw new Error(`no ${icon} on the post`);
    if (on) users.add(member.discordUserId!); else users.delete(member.discordUserId!);
  };
  const page = async (week = "2027-01-04") => (await call("GET", `?week=${week}`)).body;
  return { api, db, clock, discord, world, person, addPerson, run, cron, goTo, call, setup, posts, reminders, react, page, mostRequests: () => mostRequests };
}
