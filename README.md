# LancerLogin RSVPs plugin

A LancerLogin module plugin that asks people with chosen roster labels which of the coming week's meetings they'll be at, with one Discord post they react to.

**Status: in development (0.1.0), not released.**

| Plugin | LancerLogin Core | Module SDK | Module contract |
| --- | --- | --- | --- |
| 0.1.x | the first release after 2.1.0-beta.25 | `^1.20.0` | 1 |

It needs module SDK 1.20.0 (`meetingsInLocalDateRange`, `listLabels` with each label's Discord role, `auditEntryStatement`), which no public Core release has yet.

## What it does

- **One post a week.** On the chosen day and time, RSVPs posts the following Monday to Sunday's meetings in a Discord channel and pings the roles linked to the chosen labels, once. A week without meetings for those labels isn't posted. If a meeting is added before the week starts, it posts then.
- **Replies are reactions.** Each meeting has a calendar icon (Mo, Tu, We...). ❌ means "Can't make any of them". One or more icons is a full reply. Icons together with ❌ are unclear and don't count as a reply.
- **Several meetings on a day** get numbered icons (Mo 1, Mo 2), at most 3 a day and 19 a post. The RSVPs page says when a meeting was left out. An icon never changes meaning after posting.
- **One reminder.** The chosen number of days later, RSVPs opens a thread on the post and pings only the people who haven't replied. No thread is made when everyone has.
- **Several labels in one RSVP.** Each person replies once. A meeting limited to some labels is marked and asked only of them. With separate RSVPs for the same week, a reply on either post counts for every meeting that is on both.
- **Changes after posting.** The post's text follows meetings that move, are renamed or canceled. An added meeting gets its own icon and nobody is pinged. Someone's answer to a meeting is fixed once it starts.
- **The RSVPs page** (Admins, and Operators given the capability) shows each week's replies, sets a reply by hand, checks reactions now and sends the reminder now.

The roster label decides who is asked, not the Discord role. RSVPs never changes attendance.

## Discord

RSVPs uses LancerLogin's own Discord connection and keeps no token. In the channel, the bot needs **View Channel**, **Send Messages**, **Read Message History** and **Add Reactions**, plus **Create Public Threads** and **Send Messages in Threads** for reminders. To ping a role that not everyone may mention, it needs **Mention Everyone**. Settings > RSVPs checks each of these.

The calendar icons are uploaded to the bot itself, not to the server, each the first time it is needed (28 at most).

## How sending works

The `rsvps.run` job runs every 5 minutes and does one small unit of work per scheduler slice, so it fits the Workers Free plan. A message is never sent again blindly: the week is marked as sending first, and when Discord's answer is lost RSVPs looks for the message in the channel. If it can't tell, the page asks an Admin or Operator to look and choose **Post again**.

Backups include settings, posts and replies. After a restore, nothing that was still waiting to be sent is sent.

## Develop

`awaitingCoreRelease` in `.github/plugin-release.json` marks that no public Core has the SDK this plugin needs. While it is set, CI runs the unit tests only, the release script refuses to release, and the plugin is composed and built locally with the command below. When that Core is out, pin it there and remove the field.

`npm test` runs the unit tests. To compose, type-check and build the committed plugin with a Core checkout that has SDK 1.20.0:

```sh
npm run verify:core -- <Core checkout>
```

Releases follow [docs/releases](docs/releases/README.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
