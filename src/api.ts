// Worker contribution. The page is for Admins and Operators with the module's capability; settings are for Admins.
import { defineApiModule, type ModuleRouteContext } from "@lancerlogin/module-sdk/api";
import { backupTables, neutralize, pausedOperations } from "./backup.ts";
import { rsvpsJob, type JobContext } from "./job.ts";
import { pageRoute } from "./page.ts";
import { settingsRoute, type RouteContext } from "./settings.ts";

const root = "/admin/rsvps";

const api = defineApiModule({
  moduleId: "rsvps",
  routes: {
    [root]: (context: ModuleRouteContext<unknown>) => {
      const path = context.url.pathname.slice(root.length); const route = context as unknown as RouteContext;
      return path === "/settings" || path.startsWith("/settings/") ? settingsRoute(route, path.slice("/settings".length)) : pageRoute(route, path);
    },
  },
  privateResponseRoutes: [root],
  jobs: { "rsvps.run": (context: unknown) => rsvpsJob(context as JobContext) },
  setup: { predicates: {}, stepValid: async () => true },
  // Append only: Core stores deletion progress by position.
  cleanup: {
    steps: [
      { kind: "delete", table: "rsvps_replies" }, { kind: "delete", table: "rsvps_meetings" }, { kind: "delete", table: "rsvps_weeks" }, { kind: "delete", table: "rsvps_setups" }, { kind: "delete", table: "rsvps_icons" },
      { kind: "assignments" },
    ],
  },
  backup: { version: 1, tables: backupTables, neutralize, pausedOperations },
});

export default api;
