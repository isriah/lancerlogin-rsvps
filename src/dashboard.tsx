// Dashboard contribution. It imports only the module SDK, React and the plugin's own files.
import { defineDashboardModule } from "@lancerlogin/module-sdk/dashboard";
import { RsvpsPage } from "./dashboard/page.tsx";
import { RsvpsSettings } from "./dashboard/settings.tsx";
import "./rsvps.css";

const dashboard = defineDashboardModule({
  moduleId: "rsvps",
  routes: [{ path: "/rsvps", render: ({ role, navigate }) => <RsvpsPage role={role} navigate={navigate} /> }],
  // Not marked `operator`, so Core shows it only to Admins. The routes behind it also require an Admin.
  settingsPages: [{ path: "/settings/rsvps", render: () => <RsvpsSettings /> }],
});

export default dashboard;
