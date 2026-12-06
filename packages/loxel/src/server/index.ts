// Process entry point. The same executable doubles as the terminal host, the bundled `loxel` CLI,
// and the LaunchServices helper process (see host-launcher.ts, cli.ts, launch-services-client.ts),
// so pick the role before loading any server modules.
import { LOXEL_CLI_FLAG } from "../cli-flag";
import { TERMINAL_HOST_FLAG } from "../terminal-host/host-flag";
import { LAUNCH_SERVICES_HELPER_FLAG } from "./launch-services-protocol";

if (process.argv[2] === TERMINAL_HOST_FLAG) {
  const { runTerminalHost } = await import("../terminal-host/main");
  await runTerminalHost(process.argv.slice(3));
} else if (process.argv[2] === LOXEL_CLI_FLAG) {
  const { runCli } = await import("../cli");
  await runCli(process.argv.slice(3)).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`loxel: ${message}\n`);
    process.exit(1);
  });
} else if (process.argv.includes(LAUNCH_SERVICES_HELPER_FLAG)) {
  const { runLaunchServicesHelper } = await import("./launch-services-helper");
  await runLaunchServicesHelper();
} else {
  await import("./server");
}
