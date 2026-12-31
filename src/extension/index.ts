/**
 * Modal keys for pi. Three layers:
 *
 * - `core/`: the application-independent model (contexts, modes, commands, binding layers).
 * - `host/`: runs the core against pi's input, focus and UI, and loads `neo-pi.json`.
 * - `defaults/`: pi's native contexts, modes and bindings, registered through `api/`.
 *
 * Runs only in fullscreen mode: the session context drives pi's transcript viewport, which
 * regular mode leaves to the terminal's scrollback.
 */

// First: refuses a second copy before any module below installs a patch layer.
import { claimInstance, releaseInstance } from "./guard.ts";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { TuiAltScreen } from "@earendil-works/pi-tui";
// The barrel, not `patch/tui.ts`: its import of `reload.ts` installs the hold that refuses a
// reload, and this is the entry that must install it before pi starts. The interactive layer needs
// no barrel: `src/api/neo.ts` reaches `patch/interactive.ts` too, so installing the api installs it.
import { captureTui } from "../patch/index.ts";
import { dropHolds } from "../api/reload.ts";
import { describe, registerCommand, registry } from "../core/index.ts";
import { registerDefaults, SESSION } from "../defaults/index.ts";
import { installAutocompleteRefresh } from "../host/autocomplete.ts";
import { Host } from "../host/host.ts";
import { showIndicator } from "../host/indicator.ts";
import { onRendererStart } from "../host/renderer.ts";
import { setCopyCwd } from "../copy/settings.ts";
import { installBlockCells, installBlocks } from "../blocks/index.ts";
import { installLive } from "../live/index.ts";
import { installActions } from "../actions/index.ts";
import { installDisplay, startImageDownscale } from "../display/index.ts";
import { installUserCell } from "../user/index.ts";
import { installWheel } from "../wheel/index.ts";
import { installImageViewerClick } from "../viewer/click.ts";
import { startImageViewer } from "../viewer/viewer.ts";
import { adoptMounted, installWindows } from "../windows/index.ts";
import { installResize } from "../resize/index.ts";
import { installNotices } from "../notices/install.ts";
import { closePager, openPager } from "../notices/pager.ts";
import { setNoticeTheme } from "../notices/state.ts";
import { surfaces } from "../host/surfaces.ts";
import { installApi, queueUntilInstall, takeQueueErrors } from "../api/install.ts";
import { describeLog, installLog, record } from "../log/index.ts";
import { type CodeConfigResult, codeConfigPath, loadCodeConfig } from "../host/code-config.ts";
import { loadDisplaySettings, loadUserConfig, userConfigPath } from "../host/user-config.ts";
import { takePiVersionWarning } from "./pi-version.ts";

// After every import has evaluated: a copy whose later import throws leaves no claim.
claimInstance();

export default function neoPi(pi: ExtensionAPI) {
	// First: failures from here on reach the agent directory's log file, even before a session UI.
	installLog({ dir: getAgentDir() });
	// The api `neo-pi` forwards to, which replays what extensions loaded before this queued.
	installApi();
	// At load: pi may draw a transcript before session_start, and every reply goes through it.
	installBlocks();
	// At load too: the fences and tables neo-pi splits out of those replies.
	installBlockCells();
	// At load, before pi mounts the fullscreen layout: the window tree takes pi's root as it is set.
	installWindows();
	// At load, on the renderer's prototype: a resize draws the cells on screen before the others.
	installResize();
	// At load: layers on pi's showError, showWarning and showStatus, and keeps the notice views in step.
	installNotices();
	// Animation runs in fullscreen only, with or without the modal-keys host. At load there is no
	// renderer yet, so this installs the layer that strips the markers and `live()` stays plain; each
	// session starts it on pi's renderer, and shutdown stops the timer and the in-place writes.
	let stopLive = installLive(undefined);
	// At load, not at session start: it listens for session_start itself, and pi takes the
	// listeners when it emits, so one added later would miss this session's start. Its commands
	// and its session watching come off at shutdown; the patches stay. A listener
	// on a set that outlives the load would otherwise run once more per key press per /reload.
	let stopActions = installActions(pi);
	// At load: the one patch on a user message's render, which calls the renderer extensions
	// register. neo-pi's own layers stay above it.
	installUserCell(pi);
	// At load: the readable tool title, the `Thinking:` label and the image size. Their switches are read here,
	// since this drawing runs in regular mode too, where no session loads `neo-pi.json`.
	loadDisplaySettings();
	installDisplay(pi);
	// At load, on the renderer's prototype: a click on an inline image opens the viewer.
	installImageViewerClick();
	// macOS wheel acceleration in fullscreen. At load, as it listens for session_start itself.
	installWheel(pi);
	// At load, on the editor's prototype: a deleted word or line closes pi's autocomplete menu, in both TUI modes.
	installAutocompleteRefresh();
	let stop: (() => void) | undefined;
	// The images this instance's UI session resized; a child session without a UI has none to drop.
	let stopImages = () => {};
	// Closes the image viewer and lets go of this session's images.
	let stopViewer = () => {};
	let reloadUser: (() => Promise<void>) | undefined;

	pi.registerCommand("neo-pi", {
		description:
			"Modal keys: show contexts, bindings, commands and problems; `/neo-pi log` shows recorded failures; `/neo-pi messages` opens the message history; `/neo-pi reload` re-reads neo-pi.json and neo-pi.ts; `/neo-pi force-reload` reloads pi with every reload hold dropped",
		handler: async (args, ctx) => {
			if (args.trim() === "messages") {
				if (!openPager()) ctx.ui.notify("neo-pi: message history needs fullscreen mode", "warning");
				return;
			}
			if (args.trim() === "log") {
				await ctx.ui.editor("neo-pi log (read only)", describeLog());
				return;
			}
			if (args.trim() === "force-reload") {
				const dropped = dropHolds();
				const holds = dropped.length === 1 ? "hold" : "holds";
				ctx.ui.notify(
					dropped.length === 0 ? "neo-pi: reloading" : `neo-pi: dropped ${dropped.length} reload ${holds} (${dropped.join("; ")}); reloading`,
					dropped.length === 0 ? "info" : "warning",
				);
				await ctx.reload();
				return;
			}
			if (args.trim() === "reload") {
				if (!reloadUser) return ctx.ui.notify("neo-pi: not running (fullscreen only)", "warning");
				await reloadUser();
				return ctx.ui.notify(`neo-pi: reloaded ${userConfigPath()} and ${codeConfigPath()}`, "info");
			}
			let report: string;
			try {
				report = describe(registry());
			} catch (error) {
				report = `neo-pi: cannot describe the registry: ${error instanceof Error ? error.message : String(error)}`;
			}
			await ctx.ui.editor("neo-pi (read only)", report);
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		stop?.();
		stop = undefined;
		// The session's UI is the user's channel from here on; before it, the log's own copy warns.
		installLog({ dir: getAgentDir(), notice: (message, level) => ctx.ui.notify(message, level) });
		// Copy settings read the session's project, as pi does, and skip it when it is untrusted.
		setCopyCwd(ctx.isProjectTrusted?.() === false ? undefined : ctx.cwd);
		for (const problem of takeQueueErrors()) record("error", "api", `a queued registration failed: ${problem}`);
		const versionWarning = takePiVersionWarning();
		if (versionWarning) record("warning", "extension", versionWarning);
		if (ctx.mode !== "tui") return;
		const tui = captureTui(ctx.ui);
		if (!tui) return;
		setNoticeTheme(ctx.ui.theme);
		// The proxy, so `live()` reads the mode of whichever renderer /settings switched to.
		stopLive = installLive(tui);
		stopImages = startImageDownscale(tui);
		stopViewer = startImageViewer(ctx);
		// pi mounted its layout before this copy of neo-pi loaded: windows need it handed over.
		adoptMounted(tui);

		// Each step adds its undo before the next can throw, so a failed start cleans up after itself.
		const undo: (() => void)[] = [];
		let host: Host | undefined;
		const teardown = () => {
			reloadUser = undefined;
			host = undefined;
			for (const step of undo.reverse()) step();
			undo.length = 0;
		};
		stop = teardown;
		// `renderer` is the one pi has just started, when this is not the renderer of session start.
		const begin = async (renderer: TuiAltScreen | undefined): Promise<void> => {
			if (host) return;
			try {
				// Before the defaults, whose bindings name it. It reaches the config through reloadUser.
				undo.push(
					registerCommand("neo-pi.reload", {
						description: "Reload neo-pi.json and neo-pi.ts",
						run: async () => {
							if (!reloadUser) return false;
							await reloadUser();
							ctx.ui.notify(`neo-pi: reloaded ${userConfigPath()} and ${codeConfigPath()}`, "info");
						},
					}),
				);
				undo.push(
					registerCommand("neo-pi.reloadAll", {
						description: "Reload the neo-pi config, then pi (extensions, keys, themes)",
						// The config first, so its problems show even if pi cannot reload yet. pi's /reload
						// then restarts this extension, which reads the config again.
						run: async (h) => {
							const all = registry().commands;
							await all.get("neo-pi.reload")?.run(h as never);
							await all.get("slash.reload")?.run(h as never);
						},
					}),
				);
				undo.push(registerDefaults());
				undo.push(showIndicator(ctx.ui));
				const started = new Host(ctx, tui as TuiAltScreen, SESSION);
				undo.push(() => started.stop());
				// neo-pi.json first, then neo-pi.ts on top: code wins over data.
				let user = loadUserConfig();
				let code: CodeConfigResult = { dispose: () => {}, timeouts: {}, diagnostics: [] };
				undo.push(() => {
					code.dispose();
					user.dispose();
				});
				const apply = async (fresh: boolean) => {
					code.dispose();
					user.dispose();
					user = loadUserConfig();
					const loaded = await loadCodeConfig();
					// A shutdown during the load has run the undo steps already: nothing is left to dispose this.
					if (host !== started) return loaded.dispose();
					code = loaded;
					started.setTimeouts({ ...user.timeouts, ...code.timeouts });
					started.report("config", [...user.diagnostics, ...code.diagnostics], fresh);
				};
				reloadUser = () => apply(true);
				const shared = surfaces();
				shared.api = started;
				undo.push(() => {
					if (shared.api === started) shared.api = undefined;
				});
				undo.push(ctx.ui.onTerminalInput((data) => started.handle(data)));
				started.start(renderer);
				host = started;
				// After start, so the config can reach the running host through `m.modes()`.
				await apply(false);
			} catch (error) {
				teardown();
				stop = undefined;
				record("error", "extension", `not started: ${error instanceof Error ? error.message : String(error)}`, error);
			}
		};
		// pi builds a new renderer when /settings changes the TUI mode, and starts one when it starts
		// in regular mode and switches later: no session event comes then, so the host starts here.
		undo.push(
			onRendererStart((renderer) => {
				if (host) host.rendererStarted(renderer);
				else void begin(renderer);
			}),
		);
		if (tui.mode === "fullscreen") await begin(undefined);
	});

	pi.on("session_shutdown", (event) => {
		// The session UI is gone with the session: failures warn on the console until the next start.
		installLog({ notice: undefined });
		// Registrations from here on belong to the copies the reload loads: they wait for the new neo-pi.
		// Release this copy's claim too, so the reload may load neo-pi from another directory.
		if (event?.reason === "reload") {
			queueUntilInstall();
			releaseInstance();
		} else {
			stopImages();
		}
		stopImages = () => {};
		// The pager covers the whole screen: close it so its layout and cover token go with the session.
		closePager();
		// Before the modal host stops, while its context can still take the cursor back.
		stopViewer();
		stopViewer = () => {};
		stop?.();
		stop = undefined;
		stopLive();
		stopLive = () => {};
		stopActions();
		stopActions = () => {};
	});
}
