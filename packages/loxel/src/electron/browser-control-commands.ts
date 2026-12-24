/**
 * What browser control lets a client do on a controlled page's DevTools sessions (the page and its
 * child frames and workers), and what it sees of their events. Only commands listed here pass, by
 * name; one that names a request, a cookie or an origin passes only for the grant's sites, and a
 * few answers are cut down to them. Browser-level commands (no session) are the endpoint's own
 * (`browser-control-endpoint.ts`). See docs/BROWSER_CONTROL_SPEC.md#commands.
 */
import { cookieDomainInSites, urlInSites } from "./browser-site";

type Params = Record<string, unknown>;

export type CommandDecision =
  /** Send it on, then pass the result through `result` if given. */
  | { action: "forward"; result?: (result: unknown) => unknown }
  /** Answer it without sending it on. */
  | { action: "reply"; result: Params }
  | { action: "refuse"; message: string };

/** A command an event filter wants sent on the page's session (unseen by the client). */
export interface InternalCommand {
  method: string;
  params: Params;
}

const FORWARD: CommandDecision = { action: "forward" };
const NO_OP: CommandDecision = { action: "reply", result: {} };

const refuse = (message: string): CommandDecision => ({ action: "refuse", message });
const notAllowed = (method: string) =>
  refuse(`${method} is not allowed by Loxel's browser control`);
const offGrant = (what: string) =>
  refuse(`Loxel's browser control: ${what} is not on a site this tab's control covers`);

/** Commands that act only on the page, its documents and scripts, passed as they are. */
const PAGE_COMMANDS = new Set(
  [
    "Accessibility.disable enable getAXNodeAndAncestors getChildAXNodes getFullAXTree getPartialAXTree getRootAXNode queryAXTree",
    "Animation.disable enable getCurrentTime getPlaybackRate releaseAnimations resolveAnimation seekAnimations setPaused setPlaybackRate setTiming",
    "CSS.addRule createStyleSheet disable enable forcePseudoState getBackgroundColors getComputedStyleForNode getInlineStylesForNode getMatchedStylesForNode getMediaQueries getPlatformFontsForNode setEffectivePropertyValueForNode setKeyframeKey setMediaText setRuleSelector setStyleSheetText setStyleTexts startRuleUsageTracking stopRuleUsageTracking takeComputedStyleUpdates takeCoverageDelta trackComputedStyleUpdates",
    "Console.clearMessages disable enable",
    "DOM.collectClassNamesFromSubtree copyTo describeNode disable discardSearchResults enable focus getAttributes getBoxModel getContainerForNode getContentQuads getDocument getFileInfo getFlattenedDocument getFrameOwner getNodeForLocation getNodesForSubtreeByStyle getOuterHTML getQueryingDescendantsForContainer getRelayoutBoundary getSearchResults getTopLayerElements hideHighlight highlightNode highlightRect markUndoableState moveTo performSearch pushNodeByPathToFrontend pushNodesByBackendIdsToFrontend querySelector querySelectorAll redo removeAttribute removeNode requestChildNodes requestNode resolveNode scrollIntoViewIfNeeded setAttributeValue setAttributesAsText setInspectedNode setNodeName setNodeValue setOuterHTML undo",
    "DOMDebugger.getEventListeners removeDOMBreakpoint removeEventListenerBreakpoint removeXHRBreakpoint setDOMBreakpoint setEventListenerBreakpoint setXHRBreakpoint",
    "DOMSnapshot.captureSnapshot disable enable getSnapshot",
    "Debugger.continueToLocation disable enable evaluateOnCallFrame getPossibleBreakpoints pause removeBreakpoint restartFrame resume setAsyncCallStackDepth setBlackboxPatterns setBlackboxedRanges setBreakpoint setBreakpointByUrl setBreakpointOnFunctionCall setBreakpointsActive setInstrumentationBreakpoint setPauseOnExceptions setReturnValue setScriptSource setSkipAllPauses setVariableValue stepInto stepOut stepOver",
    "Emulation.clearDeviceMetricsOverride clearGeolocationOverride clearIdleOverride resetPageScaleFactor setAutoDarkModeOverride setAutomationOverride setCPUThrottlingRate setDefaultBackgroundColorOverride setDeviceMetricsOverride setDocumentCookieDisabled setEmitTouchEventsForMouse setEmulatedMedia setEmulatedVisionDeficiency setFocusEmulationEnabled setGeolocationOverride setHardwareConcurrencyOverride setIdleOverride setLocaleOverride setPageScaleFactor setScriptExecutionDisabled setScrollbarsHidden setTimezoneOverride setTouchEmulationEnabled setUserAgentOverride",
    "HeapProfiler.addInspectedHeapObject collectGarbage disable enable getHeapObjectId getObjectByHeapObjectId getSamplingProfile startSampling startTrackingHeapObjects stopSampling stopTrackingHeapObjects takeHeapSnapshot",
    "IO.close read resolveBlob",
    "Input.dispatchKeyEvent dispatchMouseEvent dispatchTouchEvent emulateTouchFromMouseEvent imeSetComposition insertText setInterceptDrags synthesizePinchGesture synthesizeScrollGesture synthesizeTapGesture",
    "Inspector.disable enable",
    "LayerTree.compositingReasons disable enable loadSnapshot makeSnapshot profileSnapshot releaseSnapshot replaySnapshot snapshotCommandLog",
    "Log.clear disable enable startViolationsReport stopViolationsReport",
    "Overlay.disable enable getHighlightObjectForTest hideHighlight highlightNode highlightQuad highlightRect setInspectMode setPausedInDebuggerMessage setShowDebugBorders setShowFPSCounter setShowGridOverlays setShowLayoutShiftRegions setShowPaintRects setShowScrollBottleneckRects setShowViewportSizeOnResize",
    "Page.addScriptToEvaluateOnNewDocument captureScreenshot createIsolatedWorld disable enable getAppManifest getLayoutMetrics handleJavaScriptDialog navigateToHistoryEntry printToPDF reload removeScriptToEvaluateOnNewDocument resetNavigationHistory screencastFrameAck setBypassCSP setDocumentContent setFontFamilies setFontSizes setInterceptFileChooserDialog setLifecycleEventsEnabled startScreencast stopLoading stopScreencast",
    "Performance.disable enable getMetrics",
    "PerformanceTimeline.enable",
    "Profiler.disable enable getBestEffortCoverage setSamplingInterval start startPreciseCoverage stop stopPreciseCoverage takePreciseCoverage",
    "Runtime.addBinding awaitPromise callFunctionOn compileScript disable discardConsoleEntries enable evaluate getExceptionDetails getHeapUsage getIsolateId getProperties globalLexicalScopeNames queryObjects releaseObject releaseObjectGroup removeBinding runIfWaitingForDebugger runScript setAsyncCallStackDepth setCustomObjectFormatterEnabled setMaxCallStackSizeToCapture",
    "Security.disable enable",
    "Network.clearAcceptedEncodingsOverride disable emulateNetworkConditions enable getSecurityIsolationStatus setAcceptedEncodings setAttachDebugStack setBlockedURLs setBypassServiceWorker setCacheDisabled setExtraHTTPHeaders setUserAgentOverride",
    "Fetch.disable enable",
  ].flatMap((line) => {
    const [first = "", ...rest] = line.split(" ");
    const [domain = ""] = first.split(".");
    return [first, ...rest.map((name) => `${domain}.${name}`)];
  }),
);

/** Commands answered with a harmless success: clients send them, but Loxel can't honor them. */
const NO_OP_COMMANDS = new Set([
  "Page.bringToFront",
  "Page.setDownloadBehavior",
  "Target.activateTarget",
]);

/** Network commands naming a request by `requestId`. */
const NETWORK_REQUEST_COMMANDS = new Set([
  "Network.getRequestPostData",
  "Network.getResponseBody",
  "Network.searchInResponseBody",
  "Network.streamResourceContent",
]);

/** Fetch commands naming a paused request by `requestId`. */
const FETCH_REQUEST_COMMANDS = new Set([
  "Fetch.continueRequest",
  "Fetch.continueResponse",
  "Fetch.continueWithAuth",
  "Fetch.failRequest",
  "Fetch.fulfillRequest",
  "Fetch.getResponseBody",
  "Fetch.takeResponseBodyAsStream",
]);

/** Commands that name an origin or storage key, allowed only for the grant's sites. */
const ORIGIN_COMMANDS = new Set([
  "CacheStorage.requestCacheNames",
  "DOMStorage.clear",
  "DOMStorage.getDOMStorageItems",
  "DOMStorage.removeDOMStorageItem",
  "DOMStorage.setDOMStorageItem",
  "IndexedDB.clearObjectStore",
  "IndexedDB.deleteDatabase",
  "IndexedDB.deleteObjectStoreEntries",
  "IndexedDB.getMetadata",
  "IndexedDB.requestData",
  "IndexedDB.requestDatabase",
  "IndexedDB.requestDatabaseNames",
  "Storage.clearDataForOrigin",
  "Storage.clearDataForStorageKey",
  "Storage.getUsageAndQuota",
  "Storage.trackCacheStorageForOrigin",
  "Storage.trackIndexedDBForOrigin",
  "Storage.untrackCacheStorageForOrigin",
  "Storage.untrackIndexedDBForOrigin",
]);

const STORAGE_ENABLE_COMMANDS = new Set([
  "DOMStorage.disable",
  "DOMStorage.enable",
  "IndexedDB.disable",
  "IndexedDB.enable",
  "Storage.getStorageKeyForFrame",
]);

/**
 * Page events naming a frame's URL or where a navigation goes, blanked when it is another site's
 * (an embedded frame's, or a destination that is about to pause the tab).
 */
const FRAME_URL_EVENTS = new Set([
  "Page.frameNavigated",
  "Page.navigatedWithinDocument",
  "Page.frameRequestedNavigation",
  "Page.frameScheduledNavigation",
  "Page.frameStartedNavigating",
]);

/**
 * Page events never relayed: downloads go through Loxel's own handling (clients get no download
 * events), and the back/forward cache report lists every frame's URL.
 */
const DROPPED_EVENTS = new Set([
  "Page.downloadWillBegin",
  "Page.downloadProgress",
  "Page.backForwardCacheNotUsed",
]);

/** Commands reading a stylesheet's or script's text, given out only for those of the grant's sites. */
const STYLE_SHEET_COMMANDS = new Set(["CSS.collectClassNames", "CSS.getStyleSheetText"]);
const SCRIPT_COMMANDS = new Set(["Debugger.getScriptSource", "Debugger.searchInContent"]);
/** Commands reading a resource the page loaded, by its URL. */
const RESOURCE_COMMANDS = new Set(["Page.getResourceContent", "Page.searchInResource"]);

/** A cache's `cacheId`, given out only for caches of the grant's sites. */
const CACHE_ID_COMMANDS = new Set([
  "CacheStorage.deleteCache",
  "CacheStorage.deleteEntry",
  "CacheStorage.requestCachedResponse",
  "CacheStorage.requestEntries",
]);

const isObject = (value: unknown): value is Params =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringParam = (params: Params, key: string): string | undefined =>
  typeof params[key] === "string" ? params[key] : undefined;

/**
 * The requests and caches a page's session has reported, and whether each is on the grant's
 * sites. A request counts as another site's if any hop of its redirect chain is: CDP keeps one
 * request ID across redirects.
 */
export class SessionLedger {
  readonly #requests = new Map<string, boolean>();
  readonly #fetches = new Map<string, boolean>();
  readonly #caches = new Set<string>();
  /** Stylesheets and scripts of the grant's sites (or inline), by id, from their events. */
  readonly #styleSheets = new Set<string>();
  readonly #scripts = new Set<string>();
  /** Events of requests not reported yet (their extra info can come first), held in order. */
  readonly #held = new Map<string, { method: string; params: Params }[]>();
  #heldCount = 0;

  constructor(private readonly sites: ReadonlySet<string>) {}

  /** Whether a URL a page loads is on the grant's sites; `data:`, `blob:` and `about:` are local. */
  allowsUrl(url: string): boolean {
    if (/^(data|blob|about):/i.test(url)) return true;
    return urlInSites(url, this.sites);
  }

  allowsOrigin(origin: string): boolean {
    // A storage key is its origin, with a partition after `^` when it has one.
    const [first = ""] = origin.split("^");
    return this.allowsUrl(first);
  }

  allowsRequest(id: string): boolean {
    return this.#requests.get(id) === true;
  }

  allowsFetch(id: string): boolean {
    return this.#fetches.get(id) === true;
  }

  allowsCache(id: string): boolean {
    return this.#caches.has(id);
  }

  allowsStyleSheet(id: string): boolean {
    return this.#styleSheets.has(id);
  }

  allowsScript(id: string): boolean {
    return this.#scripts.has(id);
  }

  /**
   * A frame or navigation event, with another site's URL blanked: an embedded
   * frame's address can carry what the page itself may not read (its location is cross-origin).
   */
  #blankFrameEvent(method: string, params: Params): Params {
    if (method === "Page.frameNavigated" && isObject(params.frame)) {
      const frame = params.frame;
      return frame.parentId === undefined ? params : { ...params, frame: this.#blankFrame(frame) };
    }
    // Any frame's, the main frame's included: these name where a navigation goes, which is off the
    // grant's sites exactly when it is about to pause the tab.
    const url = stringParam(params, "url");
    if (url === undefined || this.allowsUrl(url)) return params;
    return { ...params, url: "about:blank" };
  }

  #blankFrame(frame: Params): Params {
    const url = stringParam(frame, "url") ?? "";
    if (this.allowsUrl(url)) return frame;
    return {
      ...frame,
      url: "about:blank",
      urlFragment: undefined,
      unreachableUrl: undefined,
      securityOrigin: "null",
      domainAndRegistry: "",
    };
  }

  /**
   * A `Page.getFrameTree` or `Page.getResourceTree` answer with other sites' embedded frames
   * blanked and, in a resource tree, other sites' resources left out.
   */
  blankFrameTree(result: unknown): unknown {
    if (!isObject(result) || !isObject(result.frameTree)) return result;
    const walk = (node: Params, root: boolean): Params => {
      const frame = isObject(node.frame) ? node.frame : {};
      const children = Array.isArray(node.childFrames) ? node.childFrames : [];
      const resources = Array.isArray(node.resources)
        ? {
            resources: node.resources.filter(
              (resource: unknown) =>
                isObject(resource) && this.allowsUrl(stringParam(resource, "url") ?? ""),
            ),
          }
        : {};
      return {
        ...node,
        ...resources,
        frame: root ? frame : this.#blankFrame(frame),
        childFrames: children.map((child: unknown) =>
          isObject(child) ? walk(child, false) : child,
        ),
      };
    };
    return { ...result, frameTree: walk(result.frameTree, true) };
  }

  /** A loaded stylesheet's or script's URL: empty for one the page made itself (inline, eval). */
  #allowsSource(url: string): boolean {
    return url === "" || this.allowsUrl(url);
  }

  rememberCaches(ids: readonly string[]): void {
    for (const id of ids) this.#caches.add(id);
  }

  /**
   * An event of the session: the events to pass to the client now (this one, held ones it
   * releases, or none) and commands to send on the page's behalf (letting another site's paused
   * request go on unseen).
   */
  event(
    method: string,
    params: Params,
  ): { events: { method: string; params: Params }[]; commands: InternalCommand[] } {
    const pass = { events: [{ method, params }], commands: [] };
    const drop = { events: [], commands: [] };
    if (method === "Fetch.requestPaused" || method === "Fetch.authRequired") {
      const id = stringParam(params, "requestId") ?? "";
      const request = isObject(params.request) ? params.request : {};
      const allowed = this.allowsUrl(stringParam(request, "url") ?? "");
      this.#fetches.set(id, allowed);
      if (allowed) return pass;
      const command =
        method === "Fetch.authRequired"
          ? {
              method: "Fetch.continueWithAuth",
              params: { requestId: id, authChallengeResponse: { response: "Default" } },
            }
          : { method: "Fetch.continueRequest", params: { requestId: id } };
      return { events: [], commands: [command] };
    }
    if (method === "CSS.styleSheetAdded" && isObject(params.header)) {
      const { styleSheetId, sourceURL } = params.header;
      if (
        typeof styleSheetId === "string" &&
        this.#allowsSource(typeof sourceURL === "string" ? sourceURL : "")
      ) {
        this.#styleSheets.add(styleSheetId);
      }
      return pass;
    }
    if (method === "Debugger.scriptParsed") {
      const id = stringParam(params, "scriptId");
      if (id !== undefined && this.#allowsSource(stringParam(params, "url") ?? ""))
        this.#scripts.add(id);
      return pass;
    }
    if (method === "Log.entryAdded") {
      // A network entry names another site's request, and its status, which the page can't read.
      const entry = isObject(params.entry) ? params.entry : {};
      const requestId = stringParam(entry, "networkRequestId");
      const url = stringParam(entry, "url") ?? "";
      const allowed =
        (requestId === undefined || this.allowsRequest(requestId)) &&
        (url === "" || this.allowsUrl(url));
      return allowed ? pass : drop;
    }
    if (DROPPED_EVENTS.has(method)) return drop;
    if (method === "Network.webTransportCreated") {
      // Named by `transportId`, not `requestId`, and nothing later names its URL.
      return this.allowsUrl(stringParam(params, "url") ?? "") ? pass : drop;
    }
    if (FRAME_URL_EVENTS.has(method))
      return { events: [{ method, params: this.#blankFrameEvent(method, params) }], commands: [] };
    if (!method.startsWith("Network.")) return pass;
    const id = stringParam(params, "requestId");
    if (id === undefined) return pass;

    const url =
      method === "Network.requestWillBeSent" && isObject(params.request)
        ? stringParam(params.request, "url")
        : method === "Network.webSocketCreated"
          ? stringParam(params, "url")
          : undefined;
    if (url !== undefined) {
      const allowed = this.allowsUrl(url) && this.#requests.get(id) !== false;
      this.#requests.set(id, allowed);
      const held = this.#release(id);
      return allowed ? { events: [...held, { method, params }], commands: [] } : drop;
    }
    const known = this.#requests.get(id);
    if (known === true) return pass;
    if (known === false) return drop;
    this.#hold(id, method, params);
    return drop;
  }

  #hold(id: string, method: string, params: Params): void {
    // Bounded: a request never reported keeps nothing past this.
    if (this.#heldCount >= 500) return;
    const events = this.#held.get(id) ?? [];
    events.push({ method, params });
    this.#held.set(id, events);
    this.#heldCount++;
  }

  #release(id: string): { method: string; params: Params }[] {
    const events = this.#held.get(id) ?? [];
    this.#held.delete(id);
    this.#heldCount -= events.length;
    return events;
  }
}

/** The grant's sites' cookies of a `getCookies` answer. */
function filterCookies(sites: ReadonlySet<string>) {
  return (result: unknown): unknown => {
    if (!isObject(result) || !Array.isArray(result.cookies)) return { cookies: [] };
    return {
      ...result,
      cookies: result.cookies.filter(
        (cookie: unknown) =>
          isObject(cookie) &&
          typeof cookie.domain === "string" &&
          cookieDomainInSites(cookie.domain, sites),
      ),
    };
  };
}

/** Whether every cookie a command sets or deletes is on the grant's sites (by URL or domain). */
function cookiesOnGrant(
  cookies: unknown[],
  ledger: SessionLedger,
  sites: ReadonlySet<string>,
): boolean {
  return cookies.every((cookie) => {
    if (!isObject(cookie)) return false;
    const url = stringParam(cookie, "url");
    const domain = stringParam(cookie, "domain");
    if (url !== undefined && !ledger.allowsUrl(url)) return false;
    if (domain !== undefined && !cookieDomainInSites(domain, sites)) return false;
    return url !== undefined || domain !== undefined;
  });
}

/** Every origin or storage key a storage command names, wherever it puts it. */
function namedOrigins(params: Params): string[] {
  const origins: string[] = [];
  const collect = (value: Params) => {
    for (const key of ["origin", "securityOrigin", "storageKey"]) {
      const named = stringParam(value, key);
      if (named !== undefined) origins.push(named);
    }
  };
  collect(params);
  for (const key of ["storageId", "storageBucket"]) {
    const nested = params[key];
    if (isObject(nested)) collect(nested);
  }
  return origins;
}

/** History entries on other sites, blanked: earlier URLs often carry tokens. */
function filterHistory(ledger: SessionLedger) {
  return (result: unknown): unknown => {
    if (!isObject(result) || !Array.isArray(result.entries)) return result;
    return {
      ...result,
      entries: result.entries.map((entry: unknown) => {
        if (!isObject(entry)) return entry;
        const url = stringParam(entry, "url") ?? "";
        if (ledger.allowsUrl(url)) return entry;
        return { ...entry, url: "about:blank", userTypedURL: "about:blank", title: "" };
      }),
    };
  };
}

/** Remember the caches of a `requestCacheNames` answer, which it already limits to one origin. */
function rememberCaches(ledger: SessionLedger) {
  return (result: unknown): unknown => {
    if (isObject(result) && Array.isArray(result.caches)) {
      ledger.rememberCaches(
        result.caches.flatMap((cache: unknown) =>
          isObject(cache) && typeof cache.cacheId === "string" ? [cache.cacheId] : [],
        ),
      );
    }
    return result;
  };
}

/**
 * What to do with a client's command on a controlled page's session. Target commands on page
 * sessions are the endpoint's (it knows the session's children), except auto-attach, which goes on.
 */
export function decidePageCommand(
  method: string,
  params: Params,
  ledger: SessionLedger,
  sites: ReadonlySet<string>,
): CommandDecision {
  if (PAGE_COMMANDS.has(method)) return FORWARD;
  if (NO_OP_COMMANDS.has(method)) return NO_OP;

  if (method === "Input.dispatchDragEvent") {
    // Dropping files reads them from this machine, past a sandbox that hides them from the client.
    const data = isObject(params.data) ? params.data : {};
    const files = Array.isArray(data.files) ? data.files : [];
    return files.length === 0 ? FORWARD : refuse("Loxel's browser control drops no local files");
  }
  if (STYLE_SHEET_COMMANDS.has(method)) {
    return ledger.allowsStyleSheet(stringParam(params, "styleSheetId") ?? "")
      ? FORWARD
      : offGrant("This stylesheet");
  }
  if (SCRIPT_COMMANDS.has(method)) {
    return ledger.allowsScript(stringParam(params, "scriptId") ?? "")
      ? FORWARD
      : offGrant("This script");
  }
  if (RESOURCE_COMMANDS.has(method)) {
    return ledger.allowsUrl(stringParam(params, "url") ?? "") ? FORWARD : offGrant("This resource");
  }
  if (NETWORK_REQUEST_COMMANDS.has(method)) {
    return ledger.allowsRequest(stringParam(params, "requestId") ?? "")
      ? FORWARD
      : offGrant("This request");
  }
  if (FETCH_REQUEST_COMMANDS.has(method)) {
    if (!ledger.allowsFetch(stringParam(params, "requestId") ?? ""))
      return offGrant("This request");
    const url = stringParam(params, "url");
    return url === undefined || ledger.allowsUrl(url)
      ? FORWARD
      : offGrant("The URL to continue to");
  }
  if (ORIGIN_COMMANDS.has(method)) {
    const origins = namedOrigins(params);
    if (origins.length === 0 || !origins.every((origin) => ledger.allowsOrigin(origin))) {
      return offGrant("This origin");
    }
    return method === "CacheStorage.requestCacheNames"
      ? { action: "forward", result: rememberCaches(ledger) }
      : FORWARD;
  }
  if (STORAGE_ENABLE_COMMANDS.has(method)) return FORWARD;
  if (CACHE_ID_COMMANDS.has(method)) {
    return ledger.allowsCache(stringParam(params, "cacheId") ?? "")
      ? FORWARD
      : offGrant("This cache");
  }

  switch (method) {
    case "Network.getCookies":
      return { action: "forward", result: filterCookies(sites) };
    case "Network.setCookie":
    case "Network.deleteCookies":
      return cookiesOnGrant([params], ledger, sites) ? FORWARD : offGrant("This cookie");
    case "Network.setCookies":
    case "Storage.setCookies": {
      const cookies = Array.isArray(params.cookies) ? params.cookies : [];
      return cookiesOnGrant(cookies, ledger, sites) ? FORWARD : offGrant("A cookie");
    }
    case "Page.navigate": {
      const url = stringParam(params, "url") ?? "";
      // Another site's page pauses control as it starts loading; non-web pages are refused.
      return /^(https?:|about:blank$)/i.test(url)
        ? FORWARD
        : refuse("Loxel's browser control opens only web pages");
    }
    case "Page.getNavigationHistory":
      return { action: "forward", result: filterHistory(ledger) };
    case "Page.getFrameTree":
    case "Page.getResourceTree":
      return { action: "forward", result: (result) => ledger.blankFrameTree(result) };
    case "Target.setAutoAttach":
      return params.flatten === true
        ? FORWARD
        : refuse("Loxel's browser control needs flat sessions (flatten: true)");
    default:
      return notAllowed(method);
  }
}
