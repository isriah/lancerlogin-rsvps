-- RSVPs schema. A setup is one weekly RSVP: who is asked, where and when. A week is one post of a setup, and its meetings
-- are the post's icons, in the order they appear. Reactions are kept as Discord returned them; replies are worked out from
-- them when they are read. Migrations are forward-only: never edit a released migration.
CREATE TABLE rsvps_setups (
  installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  label_ids_json TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  post_weekday INTEGER NOT NULL CHECK(post_weekday BETWEEN 0 AND 6),
  post_time TEXT NOT NULL,
  message TEXT NOT NULL,
  ping_roles INTEGER NOT NULL DEFAULT 1 CHECK(ping_roles IN (0,1)),
  remind INTEGER NOT NULL DEFAULT 1 CHECK(remind IN (0,1)),
  remind_days INTEGER NOT NULL DEFAULT 2 CHECK(remind_days BETWEEN 1 AND 6),
  revision INTEGER NOT NULL DEFAULT 1,
  -- A posting time before this never posts, so turning an RSVP on, changing its schedule or restoring a backup can't send an old post.
  since_ms INTEGER NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY(installation_id, id)
);

CREATE TABLE rsvps_weeks (
  installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  setup_id TEXT NOT NULL,
  -- The Monday the week starts on, in the installation's time zone.
  week_start TEXT NOT NULL,
  test INTEGER NOT NULL DEFAULT 0 CHECK(test IN (0,1)),
  label_ids_json TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  message TEXT NOT NULL,
  ping_roles INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('icons','ready','sending','posted','missed')),
  message_id TEXT,
  sending_ms INTEGER,
  posted_ms INTEGER,
  -- The content as last sent, to find an unclear send in the channel and to edit only when something changed.
  content TEXT,
  left_out INTEGER NOT NULL DEFAULT 0,
  -- The "can't make any" reaction, kept like a meeting's.
  none_seeded INTEGER NOT NULL DEFAULT 0,
  none_count INTEGER NOT NULL DEFAULT 0,
  none_users_json TEXT NOT NULL DEFAULT '[]',
  none_read INTEGER NOT NULL DEFAULT 0,
  -- One reading of the reactions: the meetings were compared, the counts were read, every changed icon was read.
  synced_ms INTEGER NOT NULL DEFAULT 0,
  counted_ms INTEGER NOT NULL DEFAULT 0,
  full_ms INTEGER NOT NULL DEFAULT 0,
  checked_ms INTEGER NOT NULL DEFAULT 0,
  reminder_state TEXT NOT NULL DEFAULT 'off' CHECK(reminder_state IN ('off','waiting','thread','ready','sending','sent','none')),
  reminder_due_ms INTEGER,
  reminder_targets_json TEXT NOT NULL DEFAULT '[]',
  reminder_index INTEGER NOT NULL DEFAULT 0,
  reminder_sent_ms INTEGER,
  thread_id TEXT,
  -- Earlier than this reading, the reminder's list of people is too old to ping.
  reminder_fresh_ms INTEGER NOT NULL DEFAULT 0,
  -- When that list was made.
  reminder_listed_ms INTEGER NOT NULL DEFAULT 0,
  -- A meeting was added after the post: the reactions are read once more before it is, to know who had already replied.
  adding INTEGER NOT NULL DEFAULT 0,
  -- Nobody can tell whether the post arrived: a person has to look.
  unclear INTEGER NOT NULL DEFAULT 0,
  -- Posting, reading and reminding fail and try again separately, so one of them never holds up the others.
  retry_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  read_retry_ms INTEGER NOT NULL DEFAULT 0,
  read_error TEXT,
  remind_retry_ms INTEGER NOT NULL DEFAULT 0,
  remind_error TEXT,
  created_ms INTEGER NOT NULL,
  PRIMARY KEY(installation_id, id)
);
CREATE UNIQUE INDEX rsvps_weeks_once ON rsvps_weeks(installation_id, setup_id, week_start) WHERE test=0;
CREATE INDEX rsvps_weeks_by_start ON rsvps_weeks(installation_id, week_start);

CREATE TABLE rsvps_meetings (
  installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  week_id TEXT NOT NULL,
  -- mo, or mo1 to mo3 on a day with several meetings. An icon never changes meaning once posted.
  icon TEXT NOT NULL,
  position INTEGER NOT NULL,
  meeting_id TEXT NOT NULL,
  title TEXT NOT NULL,
  local_date TEXT NOT NULL,
  starts_ms INTEGER NOT NULL,
  ends_ms INTEGER NOT NULL,
  -- Label IDs the meeting is for, or null when it is for everyone.
  audience_json TEXT,
  emoji_id TEXT,
  removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1)),
  -- Members who had already replied when this meeting was added after the post: they weren't asked about it.
  late_json TEXT NOT NULL DEFAULT '[]',
  seeded INTEGER NOT NULL DEFAULT 0,
  count INTEGER NOT NULL DEFAULT 0,
  users_json TEXT NOT NULL DEFAULT '[]',
  -- Who had "can't make any" when the meeting started. Later changes don't touch the answer for this meeting.
  none_at_start_json TEXT,
  read_needed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(installation_id, week_id, icon)
);

-- A reply an Admin or Operator set. It replaces the person's reactions on that post until it is cleared.
CREATE TABLE rsvps_replies (
  installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  week_id TEXT NOT NULL,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  meeting_ids_json TEXT NOT NULL,
  -- The meetings it answers: one added later isn't answered by it.
  asked_ids_json TEXT NOT NULL,
  set_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY(installation_id, week_id, member_id)
);

-- The calendar icons uploaded to the bot, each the first time it is needed.
CREATE TABLE rsvps_icons (
  installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  icon TEXT NOT NULL,
  application_id TEXT NOT NULL,
  emoji_id TEXT NOT NULL,
  PRIMARY KEY(installation_id, icon)
);
