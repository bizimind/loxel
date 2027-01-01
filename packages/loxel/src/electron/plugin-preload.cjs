/**
 * The plugin SDK (src/plugins/loxel-plugin.d.ts). Runs in every frame of a plugin's page before
 * its scripts. Nothing here is trusted: main checks every call.
 */
const { contextBridge, ipcRenderer, webFrame } = require("electron");

// Keep in sync with ipc-channels.ts. A sandboxed preload can't import it.
const PLUGIN_START = "plugin:start";
const PLUGIN_CALL = "plugin:call";
const PLUGIN_CONTEXT = "plugin:context";

// WebRTC looks up the host names of its servers, past the request filter, so a page could send data
// out in them. This runs in subframes too, which have a WebRTC of their own.
contextBridge.executeInMainWorld({
  func: () => {
    for (const name of Object.getOwnPropertyNames(globalThis)) {
      if (/^(webkit)?RTC/.test(name)) delete globalThis[name];
    }
  },
});

if (process.isMainFrame) exposeSdk();

function exposeSdk() {
  let context = ipcRenderer.sendSync(PLUGIN_START);
  if (!context) return;
  const listeners = new Set();
  let themeCss = null;

  // At the lowest priority, so the plugin's own styles win.
  const applyTheme = ({ type, values }) => {
    const variables = Object.entries(values).map(([name, value]) => `--loxel-${name}: ${value};`);
    const previous = themeCss;
    themeCss = webFrame.insertCSS(
      `:root { color-scheme: ${type}; ${variables.join(" ")} }
       html { background: var(--loxel-background); color: var(--loxel-foreground);
              font: 13px/1.5 var(--loxel-font, system-ui, sans-serif); }
       body { margin: 0; }`,
      { cssOrigin: "user" },
    );
    if (previous) webFrame.removeInsertedCSS(previous);
  };
  applyTheme(context.theme);

  ipcRenderer.on(PLUGIN_CONTEXT, (_event, next) => {
    context = next;
    applyTheme(context.theme);
    for (const listener of listeners) listener(context);
  });

  const call = async (method, args = {}) => {
    const answer = await ipcRenderer.invoke(PLUGIN_CALL, method, args);
    if (answer.ok) return answer.value;
    throw new Error(answer.error);
  };

  const toJson = (value) => {
    const text = JSON.stringify(value);
    if (text === undefined) throw new Error("The value can't be kept as JSON");
    return text;
  };

  contextBridge.exposeInMainWorld("loxel", {
    version: 1,
    onContext: (callback) => {
      listeners.add(callback);
      callback(context);
      return () => {
        listeners.delete(callback);
      };
    },
    openPanel: (panelId, input = null) => call("openPanel", { panelId, input: toJson(input) }),
    openLink: (url) => call("openLink", { url }),
    worktrees: { list: () => call("worktrees.list") },
    git: { status: () => call("git.status"), log: (options = {}) => call("git.log", options) },
    files: {
      read: (path) => call("files.read", { path }),
      list: (path = ".") => call("files.list", { path }),
    },
    request: (url, options = {}) => call("request", { ...options, url }),
    commands: { run: (name, values = {}) => call("commands.run", { ...values, name }) },
    storage: {
      get: (key) => call("storage.get", { key }),
      set: (key, value) => call("storage.set", { key, value: toJson(value) }),
      remove: (key) => call("storage.remove", { key }),
    },
  });
}
