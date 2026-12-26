// Module definition. It imports nothing, so the plugin's own unit tests can read it without a Core checkout.
const manifest = {
  id: "rsvps",
  label: "RSVPs",
  description: "Asks people with chosen labels which of the week's meetings they'll be at, with one Discord post they react to.",
  contractVersion: 1,
  available: true,
  dependencies: [],
  capabilities: [{ id: "rsvps.manage", label: "See RSVPs and set replies", operator: true }],
  navigation: [{ label: "RSVPs", path: "/rsvps" }],
  settings: [{ label: "RSVPs", path: "/settings/rsvps" }],
  setup: { version: 1, steps: [] },
  jobs: [{ id: "rsvps.run", interval: 300_000, label: "RSVPs: post, read reactions and remind" }],
  discordCommands: [],
  apiRoutes: [{ path: "/admin/rsvps", match: "prefix", access: "workspace" }],
  tablePrefix: "rsvps_",
  persistence: { tables: ["rsvps_setups", "rsvps_weeks", "rsvps_meetings", "rsvps_replies", "rsvps_icons"], sharedFields: [], transientAuthority: [] },
  // After a restore the icons are found on, or uploaded to, whichever bot is connected.
  backup: { version: 1, tables: ["rsvps_setups", "rsvps_weeks", "rsvps_meetings", "rsvps_replies"], nonPortableTables: ["rsvps_icons"] },
  lifecycle: { cleanupTargets: ["rsvps_replies", "rsvps_meetings", "rsvps_weeks", "rsvps_setups", "rsvps_icons", "platform_module_assignments:rsvps"] },
  deletedData: ["RSVP settings, weekly posts, replies and the record of uploaded icons. Messages and icons already in Discord stay there."],
} as const;

export default manifest;
