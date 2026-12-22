/**
 * The component pi builds for each message, recorded as `addMessageToChat` adds it.
 *
 * pi sets `messageId` on the components it rebuilds from the session, but a message added live
 * while the session runs has none. This layer records the message object and the entry id pi
 * passed for every component the call adds, so `entryOf` can resolve a live component later.
 * The records live on `globalThis`, where a module copy loaded after a `/reload` finds them.
 */

import {
	AssistantMessageComponent,
	BashExecutionComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	CustomMessageComponent,
	SkillInvocationMessageComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import { patch } from "./patch.ts";
import { type ChatMessageInternals, interactiveAddMessageToChat } from "./targets.ts";

const OWNER = "neo-pi.messages";
const CHAT = Symbol.for("pi-neo-pi/messages.v1");

/** What `addMessageToChat` built one component from. */
export interface ChatRecord {
	/** The entry id pi passed, when it rebuilt the component from the session. */
	readonly messageId?: string;
	/** The message object pi handed the component. */
	readonly message: ChatMessageInternals;
}

const MESSAGE_COMPONENTS = [
	UserMessageComponent,
	AssistantMessageComponent,
	CustomMessageComponent,
	SkillInvocationMessageComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	BashExecutionComponent,
];

function isMessageComponent(component: Component): boolean {
	return MESSAGE_COMPONENTS.some((cls) => component instanceof cls);
}

function records(): WeakMap<Component, ChatRecord> {
	return sharedState<WeakMap<Component, ChatRecord>>(CHAT, () => new WeakMap());
}

/** What `addMessageToChat` built `component` from, or undefined when pi built it elsewhere. */
export function chatRecord(component: Component): ChatRecord | undefined {
	return records().get(component);
}

patch(interactiveAddMessageToChat, {
	owner: OWNER,
	around(next, message, options) {
		const chat = this.chatContainer;
		if (!Array.isArray(chat?.children)) throw new Error("InteractiveMode.chatContainer internals changed");
		const before = new Set(chat.children);
		const result = next(message, options);
		const record: ChatRecord = {
			message,
			messageId: typeof options?.messageId === "string" ? options.messageId : undefined,
		};
		for (const child of chat.children) {
			if (!before.has(child) && isMessageComponent(child)) records().set(child, record);
		}
		return result;
	},
});
