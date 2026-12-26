// Discord through Core's shared connection (`services.discord`). RSVPs keeps no Discord token. A new message names exactly
// the roles or people it may ping; an edit pings no one.
import { HttpError } from "@lancerlogin/module-sdk/api";
import { emojiName, noneEmoji } from "./post.ts";

export type DiscordClient = { readonly guildId: string; request<T = Record<string, unknown>>(path: string, init: RequestInit): Promise<{ readonly body: T }> };
export type DiscordService = { ready(): Promise<boolean>; client(): Promise<DiscordClient>; providerStatus(error: unknown): number | undefined; retryAfterMs(error: unknown): number | undefined };
export type Reactor = { readonly id: string; readonly name: string };
export type Channel = { readonly id: string; readonly name: string; readonly category: string | null };

export const snowflake = (value: unknown): value is string => typeof value === "string" && /^\d{17,20}$/.test(value);
const at = encodeURIComponent;
const get = { method: "GET" } as const;

/**
 * Whether a failed send certainly sent nothing. Discord refused it (a 4xx, or Core's own error for a missing permission, a bad
 * token or a rate limit), so it may be tried again. Anything else, such as a dropped connection or a 5xx, is unclear.
 */
export function certainlyNotSent(discord: DiscordService, error: unknown): boolean {
  const status = discord.providerStatus(error);
  return status === undefined ? error instanceof HttpError : status < 500;
}

type RawChannel = { id?: unknown; name?: unknown; type?: unknown; parent_id?: unknown; position?: unknown; guild_id?: unknown; permission_overwrites?: { id?: unknown; allow?: unknown; deny?: unknown }[] };

/** The server's text channels in Discord's order. */
export async function listChannels(client: DiscordClient): Promise<Channel[]> {
  const { body } = await client.request<RawChannel[]>(`/guilds/${at(client.guildId)}/channels`, get);
  const raw = Array.isArray(body) ? body : [];
  const categories = new Map(raw.filter((item) => item.type === 4).map((item) => [String(item.id), { name: String(item.name ?? ""), position: Number(item.position) || 0 }]));
  // Text channels only: an announcement channel's threads are a different kind.
  return raw.filter((item) => item.type === 0 && snowflake(item.id) && typeof item.name === "string").map((item) => {
    const parent = categories.get(String(item.parent_id));
    return { id: String(item.id), name: String(item.name), category: parent?.name ?? null, order: [parent?.position ?? -1, Number(item.position) || 0] as const };
  }).sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.name.localeCompare(b.name)).map(({ order: _order, ...channel }) => channel);
}

const permission = { administrator: 1n << 3n, addReactions: 1n << 6n, view: 1n << 10n, send: 1n << 11n, history: 1n << 16n, mentionEveryone: 1n << 17n, createThreads: 1n << 35n, sendInThreads: 1n << 38n };
const bits = (value: unknown) => { try { return BigInt(String(value ?? "0")); } catch { return 0n; } };

export type ChannelAccess = { readonly name: string; readonly missing: readonly string[]; readonly missingThreads: readonly string[]; readonly unpingableRoles: readonly string[] };

/** What the bot may do in a channel, by Discord's rules, or undefined when it can't see the channel. Four requests. */
export async function channelAccess(discord: DiscordService, channelId: string, roleIds: readonly string[]): Promise<ChannelAccess | undefined> {
  const client = await discord.client();
  let channel: RawChannel;
  try { channel = (await client.request<RawChannel>(`/channels/${at(channelId)}`, get)).body; }
  catch (error) { if (discord.providerStatus(error) === 404 || discord.providerStatus(error) === undefined && error instanceof HttpError) return undefined; throw error; }
  if (String(channel.guild_id) !== client.guildId || channel.type !== 0) return undefined;
  const me = String((await client.request<{ id?: unknown }>("/users/@me", get)).body.id);
  const [roles, member] = await Promise.all([
    client.request<{ id?: unknown; permissions?: unknown; mentionable?: unknown }[]>(`/guilds/${at(client.guildId)}/roles`, get),
    client.request<{ roles?: unknown[] }>(`/guilds/${at(client.guildId)}/members/${at(me)}`, get),
  ]);
  const mine = new Set([client.guildId, ...(member.body.roles ?? []).map(String)]);
  let allowed = roles.body.filter((role) => mine.has(String(role.id))).reduce((sum, role) => sum | bits(role.permissions), 0n);
  if (allowed & permission.administrator) allowed = ~0n;
  else {
    const overwrites = channel.permission_overwrites ?? [];
    const apply = (items: typeof overwrites) => { allowed = allowed & ~items.reduce((sum, item) => sum | bits(item.deny), 0n) | items.reduce((sum, item) => sum | bits(item.allow), 0n); };
    apply(overwrites.filter((item) => String(item.id) === client.guildId));
    apply(overwrites.filter((item) => String(item.id) !== client.guildId && mine.has(String(item.id))));
    apply(overwrites.filter((item) => String(item.id) === me));
  }
  const lacking = (wanted: readonly (readonly [bigint, string])[]) => wanted.filter(([bit]) => !(allowed & bit)).map(([, name]) => name);
  return {
    name: String(channel.name),
    missing: lacking([[permission.view, "View Channel"], [permission.send, "Send Messages"], [permission.history, "Read Message History"], [permission.addReactions, "Add Reactions"]]),
    missingThreads: lacking([[permission.createThreads, "Create Public Threads"], [permission.sendInThreads, "Send Messages in Threads"]]),
    unpingableRoles: allowed & permission.mentionEveryone ? [] : roleIds.filter((id) => !roles.body.some((role) => String(role.id) === id && role.mentionable === true)),
  };
}

/** The bot's own (application) emojis with RSVPs' names. These don't appear in the server's emoji list or use its slots. */
export async function uploadedIcons(client: DiscordClient): Promise<{ applicationId: string; icons: Map<string, string> }> {
  const applicationId = String((await client.request<{ id?: unknown }>("/applications/@me", get)).body.id);
  const { body } = await client.request<{ items?: { id?: unknown; name?: unknown }[] }>(`/applications/${at(applicationId)}/emojis`, get);
  return { applicationId, icons: new Map((body.items ?? []).filter((item) => /^rsvp_[a-z]{2}[1-3]?$/.test(String(item.name)) && snowflake(item.id)).map((item) => [String(item.name).slice(5), String(item.id)])) };
}

export async function uploadIcon(client: DiscordClient, applicationId: string, icon: string, png: string): Promise<string> {
  const { body } = await client.request<{ id?: unknown }>(`/applications/${at(applicationId)}/emojis`, { method: "POST", body: JSON.stringify({ name: emojiName(icon), image: `data:image/png;base64,${png}` }) });
  if (!snowflake(body.id)) throw new Error("Discord did not return the icon");
  return body.id;
}

/** Send one message that may ping only the roles and people listed. */
export async function sendMessage(client: DiscordClient, channelId: string, content: string, pings: { roles?: readonly string[]; users?: readonly string[] }, nonce: string): Promise<string> {
  const { body } = await client.request<{ id?: unknown }>(`/channels/${at(channelId)}/messages`, {
    method: "POST", body: JSON.stringify({ content, nonce: nonce.slice(0, 25), enforce_nonce: true, allowed_mentions: { parse: [], roles: [...(pings.roles ?? [])], users: [...(pings.users ?? [])] } }),
  });
  if (!snowflake(body.id)) throw new Error("Discord did not return the message");
  return body.id;
}

export async function editMessage(client: DiscordClient, channelId: string, messageId: string, content: string): Promise<void> {
  await client.request(`/channels/${at(channelId)}/messages/${at(messageId)}`, { method: "PATCH", body: JSON.stringify({ content, allowed_mentions: { parse: [] } }) });
}

const discordEpoch = 1_420_070_400_000;
const sentAt = (id: string) => Number(BigInt(id) >> 22n) + discordEpoch;
/**
 * Look for a message whose send had no clear answer, in the first 100 messages after the send. Returns its ID; "absent"
 * when it certainly never arrived; or "unknown" when more than 100 messages came within a minute of it. `known` holds
 * messages that belong to other posts, which can have the same text.
 */
export async function findSent(client: DiscordClient, channelId: string, content: string, sendingMs: number, known: ReadonlySet<string> = new Set()): Promise<{ id: string } | "absent" | "unknown"> {
  // A minute's allowance for the difference between this clock and Discord's.
  const after = String(BigInt(sendingMs - 60_000 - discordEpoch) << 22n);
  const { body } = await client.request<{ id?: unknown; content?: unknown; author?: { bot?: unknown } }[]>(`/channels/${at(channelId)}/messages?limit=100&after=${after}`, get);
  if (!Array.isArray(body)) return "unknown";
  const messages = body.filter((item) => snowflake(item.id));
  const found = messages.find((item) => item.author?.bot === true && !known.has(String(item.id)) && String(item.content).trim() === content.trim());
  if (found) return { id: String(found.id) };
  return body.length < 100 || Math.max(...messages.map((item) => sentAt(String(item.id)))) > sendingMs + 60_000 ? "absent" : "unknown";
}

/** How a reaction is named in a request: `rsvp_mo:123`, or the "can't make any" emoji. */
export const reactionPath = (icon: string | null, emojiId: string | null) => at(icon ? `${emojiName(icon)}:${emojiId}` : noneEmoji);

export async function addReaction(client: DiscordClient, channelId: string, messageId: string, reaction: string): Promise<void> {
  await client.request(`/channels/${at(channelId)}/messages/${at(messageId)}/reactions/${reaction}/@me`, { method: "PUT" });
}

/** How many reactions each icon has, by emoji ID, or by name for the "can't make any" emoji. */
export async function reactionCounts(client: DiscordClient, channelId: string, messageId: string): Promise<Map<string, number>> {
  const { body } = await client.request<{ reactions?: { count?: unknown; emoji?: { id?: unknown; name?: unknown } }[] }>(`/channels/${at(channelId)}/messages/${at(messageId)}`, get);
  return new Map((body.reactions ?? []).map((item) => [String(item.emoji?.id ?? item.emoji?.name ?? ""), Number(item.count) || 0]));
}

/** Who reacted with one icon, without bots: up to 500 people. */
export async function reactors(client: DiscordClient, channelId: string, messageId: string, reaction: string): Promise<Reactor[]> {
  const people = new Map<string, Reactor>();
  for (let after = "0", page = 0; page < 5; page++) {
    const { body } = await client.request<{ id?: unknown; username?: unknown; global_name?: unknown; bot?: unknown }[]>(`/channels/${at(channelId)}/messages/${at(messageId)}/reactions/${reaction}?limit=100&after=${after}`, get);
    if (!Array.isArray(body)) throw new Error("Discord did not return the reactions");
    for (const user of body) if (snowflake(user.id) && !user.bot) people.set(user.id, { id: user.id, name: String(user.global_name || user.username || user.id).slice(0, 80) });
    if (body.length < 100) break;
    after = String(body.at(-1)!.id);
  }
  return [...people.values()];
}

/** The thread on a message, created if needed. Discord gives such a thread the message's own ID. */
export async function reminderThread(discord: DiscordService, client: DiscordClient, channelId: string, messageId: string): Promise<string> {
  try {
    const { body } = await client.request<{ id?: unknown }>(`/channels/${at(channelId)}/messages/${at(messageId)}/threads`, { method: "POST", body: JSON.stringify({ name: "RSVP reminder", auto_archive_duration: 4320 }) });
    return snowflake(body.id) ? body.id : messageId;
  } catch (error) {
    // The post already has a thread, from someone else or an earlier try.
    if (discord.providerStatus(error) === 400) {
      try { if (snowflake((await client.request<{ id?: unknown }>(`/channels/${at(messageId)}`, get)).body.id)) return messageId; } catch { /* report the first error */ }
    }
    throw error;
  }
}
