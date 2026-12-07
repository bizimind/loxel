// Process entry point. The same executable doubles as the terminal host and the LaunchServices
// helper process (see host-launcher.ts, launch-services-client.ts), so pick the role before
// loading any server modules.
import { TERMINAL_HOST_FLAG } from "../terminal-host/host-flag";
import { LAUNCH_SERVICES_HELPER_FLAG } from "./launch-services-protocol";

if (process.argv[2] === TERMINAL_HOST_FLAG) {
  const { runTerminalHost } = await import("../terminal-host/main");
  await runTerminalHost(process.argv.slice(3));
} else if (process.argv.includes(LAUNCH_SERVICES_HELPER_FLAG)) {
  const { runLaunchServicesHelper } = await import("./launch-services-helper");
  await runLaunchServicesHelper();
} else {
  await import("./server");
}
