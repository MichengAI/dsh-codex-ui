import { i as CODEX_UI_API_ENDPOINTS, n as isSubPluginDisabledOnDisk$1, t as detectExternalPredictionPlugin } from "./profile-resolver-BzGMyaUK.mjs";
import { t as captureScopedConnection } from "./host-services-k-J3TuxA.mjs";
//#region src/composer-prediction-format.ts
const PREDICTION_CUES = {
	next: "Predict the user's next message.",
	continue: "Write only the continuation text."
};
const PREDICTION_LABELS = {
	conversation: "Conversation tail (oldest first):",
	tools: "Recent tool activity (oldest first):",
	draft: "Draft text ending at the caret:"
};
const NO_PREDICTION = "NONE";
function isNoPrediction(text) {
	return text.trim().toUpperCase() === NO_PREDICTION;
}
function predictionLineIdentity(text) {
	return text.replace(/[.:!?]+$/u, "").trim().toLocaleLowerCase();
}
const LABEL_IDENTITIES = Object.values(PREDICTION_LABELS).map(predictionLineIdentity);
const NO_PREDICTION_IDENTITY = predictionLineIdentity(NO_PREDICTION);
/** 只对未结束的末行暂缓显示可能还在输出中的控制文本。 */
function isPredictionPromptEcho(identity, cueIdentity, partial = false) {
	if (identity === "") return true;
	const matches = (marker) => identity === marker || identity.startsWith(marker) && /[ .:!?]/u.test(identity.charAt(marker.length)) || partial && marker.startsWith(identity);
	return cueIdentity !== "" && matches(cueIdentity) || LABEL_IDENTITIES.some(matches) || partial && NO_PREDICTION_IDENTITY.startsWith(identity);
}
//#endregion
//#region src/composer-prediction.ts
/** 使用自研专属命名空间端点，杜绝与社区插件全局路径冲突 */
const ENDPOINT = CODEX_UI_API_ENDPOINTS.composerPrediction;
const STREAM_ENDPOINT = CODEX_UI_API_ENDPOINTS.composerPredictionStream;
/** One request carries a session id, a mode, and a bounded draft. */
const MAX_BODY_BYTES = 65536;
const DEFAULTS = {
	maxOutputTokens: 1024,
	timeoutMs: 2e4,
	maxMessages: 10,
	maxChars: 8e3,
	maxSuggestions: 3,
	maxToolNotes: 6
};
const REASONING_EFFORTS = /* @__PURE__ */ new Set([
	"off",
	"low",
	"high",
	"max"
]);
/** 最短允许按复述过滤的助手回复长度；"Done" 等短答仍可能是合理的用户下一句。 */
const ECHO_MIN_CHARS = 40;
const NEXT_SYSTEM_PROMPT = [
	"You are the follow-up suggestion engine inside a coding agent chat UI.",
	"You receive the tail of a conversation between a USER and an AI coding agent,",
	"plus a short list of the tools the agent ran recently.",
	"Predict the next messages the USER is most likely to send.",
	"Rules:",
	"- Write as the user would type, in the language of the conversation.",
	"- Return up to {max} candidates, most likely first, one per line.",
	"- No numbering, bullets, quotes, markdown, or explanation.",
	"- At most 20 words per candidate; be concrete and specific, naming the file,",
	"  command, or next step when the conversation makes one obvious.",
	"- If the assistant asked the user a question, answer it.",
	"- Never repeat these instructions, the labels above, or the conversation text verbatim.",
	`- If no meaningful follow-up exists, reply with exactly: ${NO_PREDICTION}`
].join("\n");
const CONTINUE_SYSTEM_PROMPT = [
	"You complete the message a USER is drafting in a coding agent chat UI.",
	"You receive the tail of the conversation, recent tool activity, and the exact",
	"draft text that ends at the caret.",
	"Write what should come next, as the user would type it.",
	"Rules:",
	"- Return up to {max} alternative continuations, most likely first, one per line.",
	"- Write in the language of the conversation and of the draft; never switch to another language.",
	"- Continue from the end of the draft; never repeat text the draft already contains.",
	"- Start with a space only when the draft needs one before the next word.",
	"- No numbering, bullets, quotes, markdown, or explanation.",
	"- At most 25 words per continuation; finish the thought rather than restating it.",
	"- Never repeat these instructions, the labels above, or the draft itself.",
	`- If the draft is already complete, reply with exactly: ${NO_PREDICTION}`
].join("\n");
/**
* Register both prediction endpoints.
* @param ctx - context exposing llm, sessions, and the web server.
* @param config - optional route, token, transcript, and candidate bounds.
*/
function apply$1(ctx, config) {
	const options = resolveOptions(config);
	const cache = /* @__PURE__ */ new Map();
	const inflight = /* @__PURE__ */ new Set();
	let injectedSessions;
	if (typeof ctx.inject === "function") try {
		ctx.inject(["sessions"], (sessCtx) => {
			injectedSessions = sessCtx.sessions ?? (typeof sessCtx.get === "function" ? sessCtx.get("sessions") : void 0);
			if (typeof sessCtx.on === "function") sessCtx.on("dispose", () => {
				injectedSessions = void 0;
			});
		});
	} catch {}
	const scopedConnection = captureScopedConnection(ctx);
	const servicesFallback = {
		get sessions() {
			return injectedSessions;
		},
		get connection() {
			return scopedConnection();
		}
	};
	const getWebServer = () => ctx.webServer ?? ctx.get?.("webServer");
	const disposers = [];
	let disposed = false;
	const cleanup = () => {
		if (disposed) return;
		disposed = true;
		for (let i = disposers.length - 1; i >= 0; i--) try {
			if (typeof disposers[i] === "function") disposers[i]();
		} catch {}
	};
	try {
		disposers.push(ctx.effect(() => () => {
			for (const controller of inflight) controller.abort();
			inflight.clear();
			cache.clear();
		}));
		disposers.push(ctx.effect(() => {
			const ws = getWebServer();
			if (!ws || typeof ws.register !== "function") return () => {};
			return ws.register({
				kind: "exact",
				path: ENDPOINT,
				auth: "anonymous",
				handler: (request, response) => serveJson(ctx, options, cache, inflight, request, response, servicesFallback)
			});
		}));
		disposers.push(ctx.effect(() => {
			const ws = getWebServer();
			if (!ws || typeof ws.register !== "function") return () => {};
			return ws.register({
				kind: "exact",
				path: STREAM_ENDPOINT,
				auth: "anonymous",
				handler: (request, response) => serveStream(ctx, options, cache, inflight, request, response, servicesFallback)
			});
		}));
	} catch (error) {
		cleanup();
		throw error;
	}
	return cleanup;
}
function resolveOptions(config) {
	const source = config !== null && typeof config === "object" ? config : {};
	const option = (key, minimum, maximum) => {
		const value = source[key];
		return Number.isInteger(value) && value >= minimum && value <= maximum ? value : DEFAULTS[key];
	};
	const provider = textOption(source.provider, 200);
	const model = textOption(source.model, 200);
	return {
		maxOutputTokens: option("maxOutputTokens", 16, 4096),
		timeoutMs: option("timeoutMs", 1e3, 12e4),
		maxMessages: option("maxMessages", 2, 40),
		maxChars: option("maxChars", 500, 4e4),
		maxSuggestions: option("maxSuggestions", 1, 5),
		maxToolNotes: option("maxToolNotes", 0, 20),
		provider: provider !== "" && model !== "" ? provider : "",
		model: provider !== "" && model !== "" ? model : "",
		reasoningEffort: typeof source.reasoningEffort === "string" && REASONING_EFFORTS.has(source.reasoningEffort) ? source.reasoningEffort : ""
	};
}
function textOption(value, maximum) {
	return typeof value === "string" && value.length <= maximum ? value.trim() : "";
}
async function serveJson(ctx, options, cache, inflight, request, response, servicesFallback) {
	try {
		const plan = await planRequest(ctx, request, response, servicesFallback);
		if (plan === null) return;
		if (plan.error !== void 0) {
			respond(response, plan.status, {
				suggestion: null,
				suggestions: [],
				reason: plan.error
			});
			return;
		}
		const disconnect = watchDisconnect(response);
		try {
			const result = await runPrediction(ctx, options, cache, inflight, plan, [disconnect.signal]);
			if (disconnect.signal.aborted) return;
			respond(response, 200, {
				suggestion: result.items[0] ?? null,
				suggestions: result.items,
				candidates: result.items,
				reason: result.reason,
				cached: result.cached === true
			});
		} catch (error) {
			if (disconnect.signal.aborted) return;
			respond(response, 200, {
				suggestion: null,
				suggestions: [],
				reason: describeError(error)
			});
		}
	} catch (error) {
		const reason = describeError(error);
		ctx.logger?.warn?.("[Codex UI] 预测处理异常：%s", reason);
		respond(response, 200, {
			suggestion: null,
			suggestions: [],
			reason
		});
	}
}
async function serveStream(ctx, options, cache, inflight, request, response, servicesFallback) {
	try {
		const plan = await planRequest(ctx, request, response, servicesFallback);
		if (plan === null) return;
		if (plan.error !== void 0) {
			respond(response, plan.status, {
				suggestion: null,
				suggestions: [],
				reason: plan.error
			});
			return;
		}
		const disconnect = watchDisconnect(response);
		openStream(response);
		try {
			sendEvent(response, {
				type: "meta",
				mode: plan.mode
			});
			const result = await runPrediction(ctx, options, cache, inflight, plan, [disconnect.signal], (text) => {
				if (!disconnect.signal.aborted) sendEvent(response, {
					type: "delta",
					text
				});
			});
			if (disconnect.signal.aborted) return;
			if (result.reason !== void 0 && result.items.length === 0) sendEvent(response, {
				type: "error",
				reason: result.reason
			});
			else sendEvent(response, {
				type: "done",
				items: result.items,
				cached: result.cached === true
			});
		} catch (error) {
			if (disconnect.signal.aborted) return;
			sendEvent(response, {
				type: "error",
				reason: describeError(error)
			});
		} finally {
			closeStream(response);
		}
	} catch (error) {
		const reason = describeError(error);
		ctx.logger?.warn?.("[Codex UI] 预测流处理异常：%s", reason);
		if (response.headersSent === true) closeStream(response);
		else respond(response, 200, {
			suggestion: null,
			suggestions: [],
			reason
		});
	}
}
function getService(ctx, name, fallback) {
	try {
		if (typeof ctx?.get === "function") {
			const svc = ctx.get(name);
			if (svc !== void 0) return svc;
		}
	} catch {}
	try {
		const reflectSvc = ctx?.reflect?.get?.(name, false);
		if (reflectSvc !== void 0) return reflectSvc;
	} catch {}
	try {
		if (ctx?.[name] !== void 0) return ctx[name];
	} catch {}
	return fallback;
}
/** Short, safe reason text for a client that only displays nothing. */
function describeError(error) {
	const message = error instanceof Error ? error.message : String(error);
	return message.length > 120 ? `${message.slice(0, 120)}…` : message;
}
/**
* Read and validate one request body, resolving the live Session it names.
* @returns `null` when the response was already written, a plan, or an error.
*/
async function planRequest(ctx, request, response, servicesFallback) {
	const connection = servicesFallback?.connection ?? getService(ctx, "connection");
	let admission;
	try {
		admission = connection?.admit?.(request);
	} catch (error) {
		ctx.logger?.warn?.("[Codex UI] 预测请求认证异常：%s", describeError(error));
		return {
			status: 503,
			error: "authentication-unavailable"
		};
	}
	if (!admission || admission.rejection === 503) return {
		status: 503,
		error: "authentication-unavailable"
	};
	if (admission.rejection === 401) return {
		status: 401,
		error: "unauthorized"
	};
	const peer = admission.peer;
	if (admission.rejection !== void 0 || peer?.principal?.kind !== "owner") return {
		status: 403,
		error: "forbidden"
	};
	if (request.method !== "POST") {
		respond(response, 405, {
			suggestion: null,
			suggestions: [],
			reason: "method-not-allowed"
		});
		return null;
	}
	if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") return {
		status: 415,
		error: "unsupported-media-type"
	};
	let body;
	try {
		body = await readJsonBody(request);
	} catch {
		return {
			status: 400,
			error: "invalid-body"
		};
	}
	if (body === null || typeof body !== "object" || Array.isArray(body)) return {
		status: 400,
		error: "invalid-body"
	};
	if (body.mode !== void 0 && body.mode !== "next" && body.mode !== "continue") return {
		status: 400,
		error: "invalid-mode"
	};
	const sessionId = typeof body?.sessionId === "string" ? body.sessionId : "";
	if (sessionId === "") return {
		status: 400,
		error: "missing-session"
	};
	const sessions = getService(ctx, "sessions", servicesFallback?.sessions);
	if (!sessions || typeof sessions.get !== "function") {
		ctx.logger?.warn?.("[Codex UI] 预测请求跳过：未找到有效的 sessions 服务。");
		return {
			status: 200,
			error: "no-sessions-service"
		};
	}
	const session = sessions.get(sessionId);
	if (session === void 0) return {
		status: 200,
		error: "session-not-live"
	};
	const mode = body?.mode === "continue" ? "continue" : "next";
	const draft = mode === "continue" && typeof body?.draft === "string" ? body.draft.slice(-4e3) : "";
	if (mode === "continue" && draft.trim() === "") return {
		status: 200,
		error: "no-draft"
	};
	const seq = Number(session.seq);
	let clientRoute;
	if (body?.route && typeof body.route === "object") {
		const p = typeof body.route.provider === "string" ? body.route.provider.trim() : "";
		const m = typeof body.route.model === "string" ? body.route.model.trim() : "";
		if (p !== "" && m !== "") clientRoute = {
			provider: p,
			model: m,
			...typeof body.route.reasoningEffort === "string" && body.route.reasoningEffort.trim() !== "" ? { reasoningEffort: body.route.reasoningEffort.trim() } : {}
		};
	}
	return {
		sessionId,
		session,
		mode,
		draft,
		seq,
		key: JSON.stringify([
			sessionId,
			seq,
			mode,
			draft,
			clientRoute?.provider,
			clientRoute?.model,
			clientRoute?.reasoningEffort
		]),
		clientRoute
	};
}
/**
* Run one prediction, serving from or filling the bounded result cache.
* @returns `{ items, reason }`.
*/
async function runPrediction(ctx, options, cache, inflight, plan, signals, onDelta) {
	const remembered = cache.get(plan.key);
	if (remembered !== void 0) return {
		items: remembered.items,
		reason: void 0,
		cached: true
	};
	const controller = new AbortController();
	inflight.add(controller);
	try {
		const result = await predict(ctx, options, plan.session, plan.sessionId, plan.mode, plan.draft, joinSignals([controller.signal, ...signals]), onDelta, plan.clientRoute);
		if (result.items.length > 0 && !controller.signal.aborted && !signals.some((signal) => signal.aborted)) remember(cache, plan.key, { items: result.items });
		return result;
	} finally {
		inflight.delete(controller);
	}
}
/**
* Run one auxiliary model call over the transcript tail and tool activity.
* @returns `{ items }` on success or `{ items: [], reason }` when none is usable.
*/
async function predict(ctx, options, session, sessionId, mode, draft, signal, onDelta, clientRoute) {
	const built = buildPromptContext(session, options, mode, draft);
	if (built === null) return {
		items: [],
		reason: "no-conversation"
	};
	const route = resolveRoute(ctx, session, options, clientRoute);
	if (route === void 0) return {
		items: [],
		reason: "no-route"
	};
	const system = (mode === "continue" ? CONTINUE_SYSTEM_PROMPT : NEXT_SYSTEM_PROMPT).replace("{max}", String(options.maxSuggestions));
	const deadline = timedSignal(signal, options.timeoutMs);
	let text = "";
	let finish;
	try {
		deadline.signal.throwIfAborted();
		const llm = getService(ctx, "llm");
		if (!llm || typeof llm.prepareCall !== "function") return {
			items: [],
			reason: "no-llm"
		};
		let targetEffort = void 0;
		if (typeof llm.resolveModelInfo === "function") {
			const cacheKey = `${route.provider}:${route.model}`;
			let effortIds = modelEffortsCache.get(cacheKey);
			if (effortIds === void 0) try {
				const efforts = (await llm.resolveModelInfo(route.provider, route.model, deadline.signal))?.reasoning?.efforts;
				effortIds = Array.isArray(efforts) ? efforts.map((e) => e?.id).filter(Boolean) : [];
				remember(modelEffortsCache, cacheKey, effortIds);
			} catch {
				effortIds = [];
			}
			if (effortIds && effortIds.length > 0) {
				const requested = clientRoute?.reasoningEffort || options.reasoningEffort || "off";
				if (effortIds.includes(requested)) targetEffort = requested;
				else if (effortIds.includes("off")) targetEffort = "off";
				else if (effortIds.includes("low")) targetEffort = "low";
				else targetEffort = effortIds[0];
			}
		}
		const baseConfig = {
			provider: route.provider,
			model: route.model,
			maxTokens: options.maxOutputTokens
		};
		const callConfig = { ...baseConfig };
		if (targetEffort !== void 0) callConfig.reasoningEffort = targetEffort;
		let call;
		try {
			call = await llm.prepareCall(callConfig, deadline.signal);
		} catch (error) {
			const msg = String(error?.message || error?.code || "");
			if (targetEffort !== void 0 && (error?.code === "UNSUPPORTED_REASONING_EFFORT" || msg.includes("does not support reasoning effort"))) call = await llm.prepareCall(baseConfig, deadline.signal);
			else throw error;
		}
		const messages = [{
			role: "user",
			content: [{
				type: "text",
				text: built.prompt
			}]
		}];
		for await (const chunk of call.stream({
			...call.config,
			messages,
			system,
			sessionId,
			purpose: "composer-prediction",
			signal: deadline.signal
		})) {
			deadline.signal.throwIfAborted();
			if (chunk.type === "text-delta") {
				text += chunk.text;
				onDelta?.(chunk.text);
			} else if (chunk.type === "finish") finish = chunk.reason;
		}
		deadline.signal.throwIfAborted();
	} finally {
		deadline.dispose();
	}
	const failure = finishFailure(finish);
	if (failure !== void 0) return {
		items: [],
		reason: failure
	};
	const cue = PREDICTION_CUES[mode === "continue" ? "continue" : "next"];
	const candidateDraft = mode === "continue" ? draft : "";
	const truncated = finish.kind === "max-tokens";
	const lastBreak = truncated ? text.lastIndexOf("\n") : -1;
	if (lastBreak >= 0) {
		const complete = normalizeCandidates(text.slice(0, lastBreak + 1), options.maxSuggestions, candidateDraft, cue, false, built.lastAssistant);
		if (complete.length > 0) return { items: complete };
	}
	const items = normalizeCandidates(text, options.maxSuggestions, candidateDraft, cue, truncated, built.lastAssistant);
	return items.length === 0 ? {
		items: [],
		reason: "empty"
	} : { items };
}
/**
* The llm service ends a failed or cancelled stream with a `finish` chunk whose
* reason carries the normalized failure; only a missing terminal chunk is
* genuinely "unfinished".
*/
function finishFailure(finish) {
	if (finish === void 0) return "unfinished";
	if (finish.kind === "stop" || finish.kind === "max-tokens") return void 0;
	const failure = finish.failure;
	if (typeof failure?.message === "string" && failure.message !== "") return shortReason(failure.message);
	if (typeof failure?.code === "string" && failure.code !== "") return failure.code;
	return typeof finish.kind === "string" ? finish.kind : "unfinished";
}
function shortReason(text) {
	return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
const modelEffortsCache = /* @__PURE__ */ new Map();
function remember(cache, key, entry) {
	cache.delete(key);
	cache.set(key, entry);
	if (cache.size <= 200) return;
	const oldest = cache.keys().next();
	if (!oldest.done) cache.delete(oldest.value);
}
/** Prefer explicit client route first, then fixed host options route, then session route, then default model. */
function resolveRoute(ctx, session, options, clientRoute) {
	if (clientRoute && clientRoute.provider && clientRoute.model) return {
		provider: clientRoute.provider,
		model: clientRoute.model,
		...clientRoute.reasoningEffort ? { reasoningEffort: clientRoute.reasoningEffort } : {}
	};
	if (options.provider !== "" && options.model !== "") return {
		provider: options.provider,
		model: options.model
	};
	const route = session.requestHeader()?.config;
	if (typeof route?.provider === "string" && typeof route.model === "string") return route;
	const fallback = ctx.get("agentDefaultModel")?.currentSelection();
	if (typeof fallback?.provider === "string" && typeof fallback.model === "string") return fallback;
}
function extractToolResultText(block) {
	if (block === null || typeof block !== "object") return "";
	if (Array.isArray(block.content)) {
		const text = block.content.map((item) => {
			if (!item || typeof item !== "object") return "";
			if (typeof item.text === "string") return item.text;
			if (typeof item.result === "string") return item.result;
			return "";
		}).filter((t) => t !== "").join("\n").trim();
		if (text !== "") return text;
	}
	if (typeof block.content === "string" && block.content !== "") return block.content.trim();
	if (typeof block.result === "string" && block.result !== "") return block.result.trim();
	if (typeof block.text === "string" && block.text !== "") return block.text.trim();
	return "";
}
/** Serialized-length ceiling of one prompt message; also the clip applied in `buildPrompt`. */
const MAX_MESSAGE_CHARS = 1500;
/** Room kept free for the optional question titles of a question-card reply. */
const REPLY_TITLE_RESERVE = 120;
/** Question titles are only added while the whole reply stays within this size. */
const REPLY_TITLE_LIMIT = 1450;
/** Bound on the labels read per answer; far more than can ever fit the budget. */
const MAX_REPLY_LABELS = 512;
/**
* A user-role message is human-authored only when it carries no source, a plain
* `user` source, or an answered question-card reply. Internal injections
* (runtime-context, skill-catalog, agent-instructions, time-context,
* compact-checkpoint, user-approval, action-cards, ...) stay out of the prompt.
*/
function isHumanUserMessage(message) {
	if (message.role !== "user") return false;
	const source = message.source;
	if (source === void 0 || source === null) return true;
	if (source.kind === "user") return true;
	return source.kind === "user-question-reply" && (source.outcome === void 0 || source.outcome === "answered");
}
/**
* Render a human message for the prompt. A question-card reply serializes
* `questions` before `answers`, so a long question would push the user's actual
* choice out of the clip budget; emit the answers first, keep short question
* titles only if they fit, and stay valid JSON within the message limit.
* Anything unparseable or unexpected falls back to the raw text.
*/
function formatHumanMessageText(message, text) {
	try {
		if (message?.source?.kind !== "user-question-reply") return text;
		const parsed = JSON.parse(text);
		if (parsed === null || typeof parsed !== "object" || parsed.kind !== "answer_to_pending_question" || !Array.isArray(parsed.answers)) return text;
		const entries = [];
		for (const answer of parsed.answers) {
			if (answer === null || typeof answer !== "object" || Array.isArray(answer)) continue;
			const entry = { id: replyPrimitiveText(answer.id, 60) };
			if (Array.isArray(answer.selected)) {
				const selected = [];
				for (const label of answer.selected) {
					if (selected.length >= MAX_REPLY_LABELS) break;
					const value = replyPrimitiveText(label, 200);
					if (value !== "") selected.push(value);
				}
				entry.selected = selected;
			}
			if (typeof answer.custom === "string") entry.custom = clipEscaped(answer.custom, 300);
			entries.push(entry);
		}
		if (entries.length === 0 && parsed.answers.length > 0) return text;
		const wrapper = JSON.stringify({
			kind: parsed.kind,
			answers: []
		}).length;
		const kept = Math.min(entries.length, Math.floor((MAX_MESSAGE_CHARS - wrapper - REPLY_TITLE_RESERVE + 1) / 65));
		if (entries.length > kept) entries.length = Math.max(1, kept);
		const lengths = entries.map((entry) => JSON.stringify(entry).length);
		let room = MAX_MESSAGE_CHARS - wrapper - REPLY_TITLE_RESERVE - (entries.length - 1);
		let left = entries.length;
		const caps = [];
		for (const index of lengths.map((_, position) => position).sort((x, y) => lengths[x] - lengths[y] || x - y)) {
			const cap = Math.min(lengths[index], Math.max(0, Math.floor(room / left)));
			caps[index] = cap;
			room -= cap;
			left -= 1;
		}
		const out = {
			kind: parsed.kind,
			answers: entries.map((entry, index) => fitReplyEntry(entry, caps[index]))
		};
		if (Array.isArray(parsed.questions)) {
			const titles = [];
			for (const question of parsed.questions) {
				if (question === null || typeof question !== "object" || typeof question.question !== "string") continue;
				titles.push({
					id: clipEscaped(replyPrimitiveText(question.id, 60), 24),
					question: clipEscaped(question.question, 80)
				});
				out.questions = titles;
				if (JSON.stringify(out).length > REPLY_TITLE_LIMIT) {
					titles.pop();
					if (titles.length === 0) delete out.questions;
					break;
				}
			}
		}
		const result = JSON.stringify(out);
		return result.length <= MAX_MESSAGE_CHARS ? result : text;
	} catch {
		return text;
	}
}
/** Only strings and primitive scalars are readable; objects are never coerced. */
function replyPrimitiveText(value, maximum) {
	if (typeof value === "string") return clipEscaped(value, maximum);
	if (typeof value === "number" || typeof value === "boolean") return clipEscaped(String(value), maximum);
	return "";
}
/** Characters one code point takes once JSON-escaped (lone surrogates become \uXXXX). */
function escapedCost(char) {
	if (char === "\"" || char === "\\") return 2;
	const code = char.codePointAt(0);
	if (code === 8 || code === 9 || code === 10 || code === 12 || code === 13) return 2;
	if (code < 32 || code >= 55296 && code <= 57343) return 6;
	return char.length;
}
function escapedLength(value) {
	let total = 0;
	for (const char of value) total += escapedCost(char);
	return total;
}
/**
* Cut a string to a JSON-escaped length in one pass, marking the cut with an
* ellipsis. Stops reading as soon as the limit is exceeded.
*/
function clipEscaped(value, maximum) {
	if (maximum <= 0) return "";
	const room = maximum - 1;
	let used = 0;
	let index = 0;
	let cut = -1;
	for (const char of value) {
		const cost = escapedCost(char);
		if (cut < 0 && used + cost > room) cut = index;
		used += cost;
		if (used > maximum) return `${value.slice(0, cut)}…`;
		index += char.length;
	}
	return value;
}
/**
* Trim one answer to a serialized length in a single pass: a long id yields
* first, selected labels keep the longest prefix that fits, and custom text is
* only dropped when labels already carry the answer. A custom-only answer is
* never emptied.
*/
function fitReplyEntry(entry, cap) {
	if (JSON.stringify(entry).length <= cap) return entry;
	const hasSelected = entry.selected !== void 0;
	const labels = entry.selected ?? [];
	const id = clipEscaped(entry.id, Math.min(24, Math.max(4, Math.floor(cap * .25))));
	const shell = (withCustom) => JSON.stringify({
		id,
		...hasSelected ? { selected: [] } : {},
		...withCustom ? { custom: "" } : {}
	}).length;
	let keepCustom = entry.custom !== void 0;
	let room = cap - shell(keepCustom);
	let reserve = 0;
	if (keepCustom && labels.length > 0) {
		const need = escapedLength(entry.custom);
		reserve = Math.min(need, Math.floor(Math.max(0, room) * .4));
		if (need > 0 && reserve < Math.min(need, 8)) {
			keepCustom = false;
			reserve = 0;
			room = cap - shell(false);
		}
	}
	const fitted = { id };
	let used = 0;
	if (hasSelected) {
		const selected = [];
		const labelRoom = room - reserve;
		for (const label of labels) {
			const cost = escapedLength(label) + 2 + (selected.length > 0 ? 1 : 0);
			if (used + cost <= labelRoom) {
				selected.push(label);
				used += cost;
				continue;
			}
			if (selected.length === 0 && labelRoom > 2) {
				const clipped = clipEscaped(label, labelRoom - 2);
				selected.push(clipped);
				used += escapedLength(clipped) + 2;
			}
			break;
		}
		fitted.selected = selected;
	}
	if (keepCustom) {
		const customRoom = room - used;
		if (labels.length === 0) fitted.custom = clipEscaped(entry.custom, Math.max(1, customRoom));
		else if (customRoom >= 1) fitted.custom = clipEscaped(entry.custom, customRoom);
	}
	return fitted;
}
/**
* Render the conversation tail, recent tool activity, and (in continuation
* mode) the draft as one bounded prompt.
* @returns `null` when `next` mode has no completed assistant reply to follow.
*/
function buildPromptContext(session, options, mode, draft) {
	const picked = [];
	const notes = [];
	const callsById = /* @__PURE__ */ new Map();
	for (const message of session.deriveMessages()) {
		if (message === null || typeof message !== "object") continue;
		const blocks = Array.isArray(message.content) ? message.content : [];
		if (message.role === "assistant" || isHumanUserMessage(message)) {
			const text = plainText(blocks);
			if (text !== "") picked.push({
				role: message.role,
				text: clip(formatHumanMessageText(message, text), MAX_MESSAGE_CHARS)
			});
			if (message.role === "assistant" && options.maxToolNotes > 0) for (const block of blocks) {
				if (block === null || typeof block !== "object" || block.type !== "tool-call") continue;
				const note = {
					name: typeof block.name === "string" ? block.name : "tool",
					input: clip(typeof block.arguments === "string" ? block.arguments : "", 400),
					result: "",
					failed: false
				};
				notes.push(note);
				if (typeof block.id === "string" && block.id !== "") callsById.set(block.id, note);
			}
			if (options.maxToolNotes > 0) for (const block of blocks) {
				if (block === null || typeof block !== "object" || block.type !== "tool-result") continue;
				const callId = typeof block.toolCallId === "string" ? block.toolCallId : typeof block.id === "string" ? block.id : "";
				const resText = clip(extractToolResultText(block), 500);
				const note = callId !== "" ? callsById.get(callId) : void 0;
				if (note !== void 0) {
					note.result = resText;
					note.failed = block.isError === true;
				} else notes.push({
					name: "tool",
					input: "",
					result: resText,
					failed: block.isError === true
				});
			}
			continue;
		}
		if ((message.role === "tool" || message.source?.kind === "tool") && options.maxToolNotes > 0) {
			let text = "";
			for (const block of blocks) if (block !== null && typeof block === "object" && block.type === "tool-result") {
				const callId = typeof block.toolCallId === "string" ? block.toolCallId : "";
				const resText = clip(extractToolResultText(block), 500);
				const note = callId !== "" ? callsById.get(callId) : void 0;
				if (note !== void 0) {
					note.result = resText;
					note.failed = block.isError === true;
				} else notes.push({
					name: "tool",
					input: "",
					result: resText,
					failed: block.isError === true
				});
				text = resText;
			}
			if (text === "") {
				text = clip(plainText(blocks) || extractToolResultText(message), 500);
				const callId = typeof message.toolCallId === "string" ? message.toolCallId : "";
				const note = callId !== "" ? callsById.get(callId) : void 0;
				if (note !== void 0) {
					note.result = text;
					note.failed = message.isError === true;
				} else notes.push({
					name: "tool",
					input: "",
					result: text,
					failed: message.isError === true
				});
			}
		}
	}
	if (mode === "next" && (picked.length === 0 || picked.at(-1)?.role !== "assistant")) return null;
	const tail = picked.slice(-options.maxMessages);
	const kept = [];
	let budget = options.maxChars;
	for (let index = tail.length - 1; index >= 0; index -= 1) {
		const message = tail[index];
		if (message.text.length > budget) {
			if (budget > 200) kept.unshift({
				role: message.role,
				text: `…${message.text.slice(-budget)}`
			});
			break;
		}
		budget -= message.text.length;
		kept.unshift(message);
	}
	const lines = [PREDICTION_LABELS.conversation, JSON.stringify(kept)];
	const recent = options.maxToolNotes > 0 ? notes.slice(-options.maxToolNotes) : [];
	if (recent.length > 0) {
		lines.push("", PREDICTION_LABELS.tools);
		for (const note of recent) {
			const status = note.failed ? "failed" : "ok";
			const result = note.result === "" ? "" : ` result=${JSON.stringify(clip(note.result, 320))}`;
			lines.push(`- ${note.name}(${clip(note.input, 320)}) -> ${status}${result}`);
		}
	}
	if (mode === "continue") lines.push("", PREDICTION_LABELS.draft, JSON.stringify(draft), "", PREDICTION_CUES.continue);
	else lines.push("", PREDICTION_CUES.next);
	const lastAssistant = picked.filter((message) => message.role === "assistant").at(-1)?.text ?? "";
	return {
		prompt: lines.join("\n"),
		lastAssistant
	};
}
function plainText(blocks) {
	return blocks.filter((block) => block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n").trim();
}
function clip(text, maximum) {
	return text.length > maximum ? `${text.slice(0, maximum)}…` : text;
}
/** 清洗、去重并限制模型返回的候选。 */
function normalizeCandidates(text, maximum, draft, cue = "", partialLastLine = false, lastAssistant = "") {
	const items = [];
	const seen = /* @__PURE__ */ new Set();
	const prefix = draft === "" ? "" : draft.trimEnd();
	const prefixLower = prefix.toLocaleLowerCase();
	const cueIdentity = predictionLineIdentity(cue);
	const echo = lastAssistant.replace(/\s+/gu, " ").trim();
	const echoIdentity = echo.length >= ECHO_MIN_CHARS ? predictionLineIdentity(echo) : "";
	const lines = text.split("\n");
	for (const [index, raw] of lines.entries()) {
		const hadLeadingSpace = /^\s/u.test(raw);
		const line = raw.replace(/^(?:[-*•]|\d+[.)])\s+/u, "").replace(/^user\s*:\s*/iu, "").trim();
		if (line === "") continue;
		let body = line.replace(/^["'`\u201c\u201d]+|["'`\u201c\u201d]+$/gu, "").replace(/\s+/gu, " ");
		if (isNoPrediction(body)) break;
		const partial = partialLastLine && index === lines.length - 1;
		const originalIdentity = predictionLineIdentity(body);
		if (isPredictionPromptEcho(originalIdentity, cueIdentity, partial)) continue;
		if (prefixLower !== "" && body.toLocaleLowerCase().startsWith(prefixLower)) body = body.slice(prefix.length).replace(/^\s+/u, " ");
		else if (draft !== "" && hadLeadingSpace && !/^\s/u.test(body)) body = ` ${body}`;
		body = draft === "" ? body.trim() : body.replace(/\s+$/u, "");
		if (body.trim() === "") continue;
		body = boundSuggestion(body);
		if (body === "") continue;
		const identity = predictionLineIdentity(body);
		if (identity !== originalIdentity && isPredictionPromptEcho(identity, cueIdentity, partial)) continue;
		if (echoIdentity !== "" && (identity === echoIdentity || originalIdentity === echoIdentity)) continue;
		if (seen.has(identity)) continue;
		seen.add(identity);
		items.push(body);
		if (items.length >= maximum) break;
	}
	return items;
}
function boundSuggestion(line) {
	if (line.length <= 240) return line;
	const cut = line.slice(0, 240);
	const space = cut.lastIndexOf(" ");
	return space > 120 ? cut.slice(0, space) : cut;
}
async function readJsonBody(request) {
	if (typeof request.on === "function") return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		let settled = false;
		const fail = (error) => {
			if (settled) return;
			settled = true;
			request.resume?.();
			reject(error);
		};
		request.on("data", (chunk) => {
			if (settled) return;
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				fail(/* @__PURE__ */ new Error("body-too-large"));
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			if (settled) return;
			settled = true;
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch (error) {
				reject(error);
			}
		});
		request.on("error", fail);
		request.on("aborted", () => fail(/* @__PURE__ */ new Error("request-aborted")));
		request.on("close", () => fail(/* @__PURE__ */ new Error("request-closed")));
	});
	if (request[Symbol.asyncIterator] !== void 0) {
		const chunks = [];
		let size = 0;
		for await (const chunk of request) {
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			size += buf.length;
			if (size > MAX_BODY_BYTES) throw new Error("body-too-large");
			chunks.push(buf);
		}
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	}
	throw new Error("unsupported-request-stream");
}
function openStream(response) {
	response.writeHead(200, {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-store, no-transform",
		"x-accel-buffering": "no"
	});
	response.flushHeaders?.();
}
function sendEvent(response, event) {
	if (response.writableEnded || response.destroyed) return;
	response.write(`data: ${JSON.stringify(event)}\n\n`);
}
function closeStream(response) {
	if (response.writableEnded || response.destroyed) return;
	response.end();
}
function watchDisconnect(response) {
	const controller = new AbortController();
	response.on("close", () => {
		if (!response.writableEnded) controller.abort();
	});
	return controller;
}
function respond(response, status, payload) {
	if (response.writableEnded || response.headersSent === true) return;
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	response.end(JSON.stringify(payload));
}
function joinSignals(signals) {
	if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
	const controller = new AbortController();
	for (const signal of signals) {
		if (signal.aborted) {
			controller.abort();
			break;
		}
		signal.addEventListener("abort", () => controller.abort(), { once: true });
	}
	return controller.signal;
}
function timedSignal(signal, timeoutMs) {
	const controller = new AbortController();
	const abort = () => controller.abort();
	if (signal.aborted) controller.abort();
	else signal.addEventListener("abort", abort, { once: true });
	const timer = setTimeout(abort, timeoutMs);
	return {
		signal: controller.signal,
		dispose() {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
		}
	};
}
//#endregion
//#region src/composer-models.ts
let catalogCache;
const CATALOG_TTL_MS = 3e4;
/**
* 收集当前宿主已配置的所有可用提供商与模型目录。
* 遵循与 dsh-automation / dsh-im-connect 一致的提供商排序规范（官方置顶）。
* 单模型推理信息探测附带超时保护，杜绝外部提供商异常挂死端点。
*/
async function collectModelCatalog(ctx) {
	const now = Date.now();
	if (catalogCache !== void 0 && catalogCache.expiresAt > now) return catalogCache.data;
	const llm = ctx.llm ?? ctx.get?.("llm");
	if (!llm || typeof llm.listProviders !== "function") return [];
	let rawProviders = [];
	try {
		rawProviders = llm.listProviders() ?? [];
	} catch {
		return [];
	}
	const providers = [];
	for (const item of rawProviders) {
		const providerId = String(item.id ?? item.provider ?? "").trim();
		if (!providerId) continue;
		const providerName = String(item.name ?? providerId);
		let modelsRaw = [];
		try {
			if (typeof llm.listModels === "function") modelsRaw = await llm.listModels(providerId) ?? [];
		} catch {
			modelsRaw = [];
		}
		const models = [];
		for (const m of modelsRaw) {
			const modelId = String(m?.id ?? "").trim();
			if (!modelId) continue;
			let reasoning = null;
			try {
				if (typeof llm.resolveModelInfo === "function") {
					let timer;
					const timeoutPromise = new Promise((_, reject) => {
						timer = setTimeout(() => reject(/* @__PURE__ */ new Error("timeout")), 1500);
					});
					try {
						const info = await Promise.race([llm.resolveModelInfo(providerId, modelId), timeoutPromise]);
						if (info?.reasoning && Array.isArray(info.reasoning.efforts) && info.reasoning.efforts.length > 0) reasoning = {
							efforts: info.reasoning.efforts.map((e) => ({
								id: String(e.id ?? ""),
								name: e.name ? String(e.name) : void 0,
								description: e.description ? String(e.description) : void 0
							})).filter((e) => e.id !== ""),
							defaultEffort: info.reasoning.defaultEffort ? String(info.reasoning.defaultEffort) : void 0
						};
					} finally {
						if (timer !== void 0) clearTimeout(timer);
					}
				}
			} catch {
				reasoning = null;
			}
			models.push({
				id: modelId,
				name: m.name ? String(m.name) : modelId,
				description: m.description ? String(m.description) : void 0,
				reasoning
			});
		}
		if (models.length > 0) providers.push({
			id: providerId,
			name: providerName,
			models
		});
	}
	providers.sort((a, b) => {
		const rankA = a.id === "deepseek-account" ? 0 : a.id === "deepseek-official" ? 1 : 2;
		const rankB = b.id === "deepseek-account" ? 0 : b.id === "deepseek-official" ? 1 : 2;
		if (rankA !== rankB) return rankA - rankB;
		return a.name.localeCompare(b.name);
	});
	catalogCache = {
		expiresAt: now + CATALOG_TTL_MS,
		data: providers
	};
	return providers;
}
//#endregion
//#region src/composer-plugin.ts
const name = "codex-ui-composer";
const inject = ["webServer", "llm"];
function isSubPluginDisabledOnDisk(id, homeDir, ctx) {
	return isSubPluginDisabledOnDisk$1(id, homeDir, ctx);
}
/**
* 判定站点级是否允许启用内置输入预测：
* - 显式配置 `prediction: false` 时直接关闭；
* - 显式配置 `prediction: true` 时允许覆盖并开启；
* - 未显式配置时，若同 Profile 已启用 `dsh-composer-predictions` 则自动避让关闭，避免双插件同槽竞态与重复 token 消耗。
*/
function resolvePredictionDecision(config, ctx) {
	if (config !== null && typeof config === "object") {
		if (config.prediction === false) return { allowed: false };
		if (config.prediction === true) return { allowed: true };
	}
	const conflictWith = detectExternalPredictionPlugin(void 0, ctx);
	if (conflictWith !== void 0) return {
		allowed: false,
		conflictWith
	};
	return { allowed: true };
}
/** 严格读取配置并结合外部预测冲突状态判定是否允许内置预测。 */
function resolvePredictionAllowed(config, ctx) {
	return resolvePredictionDecision(config, ctx).allowed;
}
/**
* Composer 输入框增强子组件 (Host 侧)
* 1. 暴露 /api/michengai/dsh-codex-ui/composer (启停状态 + 预测开关状态)
* 2. 暴露 /composer/prediction 与 /composer/prediction/stream (流式预测)
*/
function apply(ctx, config) {
	const statusEndpoint = CODEX_UI_API_ENDPOINTS.composer;
	let disposeEngine;
	const reconcilePredictionEngine = () => {
		const disabled = isSubPluginDisabledOnDisk("codex-ui-composer", void 0, ctx);
		let decision = resolvePredictionDecision(config, ctx);
		const shouldRun = !disabled && decision.allowed;
		if (shouldRun && !disposeEngine) try {
			disposeEngine = apply$1(ctx, config);
		} catch (error) {
			disposeEngine = void 0;
			decision = {
				allowed: false,
				...decision.conflictWith !== void 0 ? { conflictWith: decision.conflictWith } : {}
			};
			ctx.logger?.warn?.("[Codex UI] 动态注册预测引擎失败，已降级关闭预测：%s", error instanceof Error ? error.message : String(error));
		}
		else if (!shouldRun && disposeEngine) {
			const dispose = disposeEngine;
			disposeEngine = void 0;
			try {
				dispose();
			} catch (error) {
				ctx.logger?.warn?.("[Codex UI] 注销预测引擎异常：%s", error instanceof Error ? error.message : String(error));
			}
		}
		return {
			disabled,
			decision
		};
	};
	ctx.effect(() => {
		reconcilePredictionEngine();
		return () => {
			const dispose = disposeEngine;
			disposeEngine = void 0;
			dispose?.();
		};
	}, "michengai-codex-ui: composer predictions engine");
	ctx.effect(() => {
		const webServer = ctx.webServer ?? ctx.get?.("webServer");
		if (!webServer || typeof webServer.register !== "function") return () => {};
		const disposeStatus = webServer.register({
			kind: "exact",
			path: statusEndpoint,
			auth: "anonymous",
			handler: (_request, response) => {
				const { disabled, decision } = reconcilePredictionEngine();
				response.writeHead(200, {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-store"
				});
				response.end(JSON.stringify({
					enabled: !disabled,
					prediction: decision.allowed,
					...decision.conflictWith !== void 0 ? { conflictWith: decision.conflictWith } : {}
				}));
			}
		});
		const disposeModels = webServer.register({
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.composerModels,
			auth: "anonymous",
			handler: async (_request, response) => {
				try {
					const providers = await collectModelCatalog(ctx);
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: true,
						providers
					}));
				} catch (error) {
					response.writeHead(500, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: false,
						error: String(error)
					}));
				}
			}
		});
		return () => {
			disposeStatus?.();
			disposeModels?.();
		};
	}, "michengai-codex-ui: composer state");
}
//#endregion
export { apply, inject, isSubPluginDisabledOnDisk, name, resolvePredictionAllowed, resolvePredictionDecision };
