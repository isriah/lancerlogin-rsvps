// What a restore must not bring back: pending posts and reminders. A backup can be older than the messages Discord already
// has, so nothing that was waiting to be sent when it was made is sent after a restore.
type Tables = Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;

export const backupTables = {
  rsvps_setups: ["installation_id", "id", "enabled", "label_ids_json", "channel_id", "channel_name", "post_weekday", "post_time", "message", "ping_roles", "remind", "remind_days", "revision", "since_ms", "created_ms", "updated_ms"],
  rsvps_weeks: ["installation_id", "id", "setup_id", "week_start", "test", "label_ids_json", "channel_id", "channel_name", "message", "ping_roles", "state", "message_id", "sending_ms", "posted_ms", "content", "left_out", "none_seeded", "none_count", "none_users_json", "none_read", "synced_ms", "counted_ms", "full_ms", "checked_ms", "reminder_state", "reminder_due_ms", "reminder_targets_json", "reminder_index", "reminder_sent_ms", "thread_id", "reminder_fresh_ms", "reminder_listed_ms", "adding", "unclear", "retry_ms", "error", "read_retry_ms", "read_error", "remind_retry_ms", "remind_error", "created_ms"],
  rsvps_meetings: ["installation_id", "week_id", "icon", "position", "meeting_id", "title", "local_date", "starts_ms", "ends_ms", "audience_json", "emoji_id", "removed", "late_json", "seeded", "count", "users_json", "none_at_start_json", "read_needed"],
  rsvps_replies: ["installation_id", "week_id", "member_id", "meeting_ids_json", "asked_ids_json", "set_by", "updated_ms"],
};

const pendingReminder = (row: Readonly<Record<string, unknown>>) => row.reminder_state !== "sent" && row.reminder_state !== "none" && row.reminder_state !== "off";
const pendingPost = (row: Readonly<Record<string, unknown>>) => row.state !== "posted" && row.state !== "missed";

export const pausedOperations = (tables: Tables) => (tables.rsvps_weeks ?? []).filter((row) => pendingPost(row) || pendingReminder(row)).length;

export function neutralize(tables: Tables, context: { readonly restoredAt: string }): Tables {
  const restored = Date.parse(context.restoredAt);
  return {
    ...tables,
    // A posting time that passed before the restore never posts.
    rsvps_setups: (tables.rsvps_setups ?? []).map((row) => ({ ...row, since_ms: Math.max(restored, Number(row.since_ms) || 0) })),
    rsvps_weeks: (tables.rsvps_weeks ?? []).map((row) => ({ ...row, ...(pendingPost(row) ? { state: "missed" } : {}), ...(pendingReminder(row) ? { reminder_state: "off", reminder_targets_json: "[]" } : {}), sending_ms: null, unclear: 0, retry_ms: 0, read_retry_ms: 0, remind_retry_ms: 0 })),
  };
}
