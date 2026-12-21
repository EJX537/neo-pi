/**
 * A tool name as the transcript shows it: the label registered for it, else words split on `_`
 * and `-`, each capitalised. `web_fetch` → `Web Fetch`, `read` → `Read`. `ls` stays as the shell
 * command it names.
 *
 * A renderer is handed a tool's name, not its definition, so a label the tool declares elsewhere
 * cannot reach `toolLabel` at that point. An extension registers the label of its own tools with
 * `registerTool` (`tool-style.ts`); pi's own tools split correctly and need none.
 */

import { toolStyle } from "./tool-style.ts";

export function toolLabel(name: string): string {
	const declared = toolStyle(name)?.label;
	if (declared !== undefined) return declared;
	if (name === "ls") return name;
	return name
		.split(/[_-]+/)
		.filter(Boolean)
		.map((word) => word[0].toUpperCase() + word.slice(1))
		.join(" ");
}
