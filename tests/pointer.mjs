/**
 * The pointer over a cell, through pi's real renderer: a move renders nothing, and a right-click opens the
 * cell's menu.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, src } from "./harness.mjs";
import { agent, api, boot } from "./support/session.mjs";

const { checkAsync, finish } = createReporter();

const { state: actionState } = await jiti.import(src("src/actions/state.ts"));

await checkAsync("a pointer move over a cell renders nothing", async () => {
	const { chat, tui, modes, frame, move } = await boot({ columns: 60, rows: 24 });
	const tool = new agent.ToolExecutionComponent("bash", "review-move", { command: "echo hi" }, {}, undefined, tui, process.cwd());
	tool.updateResult({ toolCallId: "review-move", content: [{ type: "text", text: "out" }] });
	chat.addChild(tool);
	tui.requestRender(true);
	frame();
	let renders = 0;
	const proto = agent.ToolExecutionComponent.prototype;
	Object.defineProperty(tool, "render", {
		configurable: true,
		writable: true,
		value: function (width) {
			renders++;
			return proto.render.call(this, width);
		},
	});
	const span = modes.contentSpan(tool);
	for (const x of [5, 57, 58, 59]) {
		renders = 0;
		move(x, span.top + 2);
		assert.equal(renders, 0, "a move at x=" + x + " rendered the cell");
	}
});

await checkAsync("a right-click in fullscreen opens the cell's menu and draws no chip", async () => {
	const { chat, tui, ui, modes, frame, plain } = await boot({ columns: 60, rows: 24 });
	actionState.ui = ui;
	const cell = new agent.UserMessageComponent("clickable cell");
	chat.addChild(cell);
	tui.requestRender(true);
	frame();
	const row = modes.contentSpan(cell).top;
	assert.ok(!plain().some((line) => line.includes("⋯")), "no chip appears on any cell");
	tui.handleMouseEvent({ x: 5, y: row, button: 2, release: false });
	frame();
	frame();
	const menu = api.listWins().find((win) => win.buf.context === "menu.cell");
	assert.ok(menu, "the right-click opened the cell's menu float");
	assert.equal(api.getCurrentWin(), menu, "the menu float did not take the keys");
	assert.equal(api.rectOf(menu)?.y, row + 1, "the menu opens under the pointer row");
	assert.ok(!plain().some((line) => line.includes("⋯")), "the right-click draws no chip");
	tui.handleMouseEvent({ x: 5, y: row, button: 2, release: true });
	frame();
});

finish("neo-pi pointer");
