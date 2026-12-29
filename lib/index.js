import z from "@deepseek-ai/schemastery";
import { z as z$1 } from "zod";
import { MAX_TIMER_DELAY_MS, deadline } from "@deepseek-ai/dsh-timeout";
import { BlockAssembler, ReasoningEffortId, createUserMessage } from "@deepseek-ai/dsh-llm";
import { deepFreeze } from "@deepseek-ai/dsh-util-values";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { deriveEventMessage } from "@deepseek-ai/dsh-session";
// src/sanitize.ts
/** Common credential shapes masked before the transcript reaches the model. */
const SECRET_PATTERNS = [
	{
		pattern: /\bAKIA[0-9A-Z]{16}\b/g,
		label: "<aws-access-key-id>"
	},
	{
		pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g,
		label: "<secret-token>"
	},
	{
		pattern: /\bgh[opsu]_[A-Za-z0-9]{36,}\b/g,
		label: "<github-token>"
	},
	{
		pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
		label: "<slack-token>"
	},
	{
		pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
		label: "<jwt>"
	},
	{
		pattern: /\brk_(live|test)_[A-Za-z0-9]{16,}\b/g,
		label: "<stripe-key>"
	}
];
/**
* Mask secret-shaped substrings so the auxiliary model never receives them.
* @param text - transcript text.
* @returns the same text with every matched secret replaced by a label.
*/
function redactSecrets(text) {
	let out = text;
	for (const { pattern, label } of SECRET_PATTERNS) {
		pattern.lastIndex = 0;
		out = out.replace(pattern, label);
	}
	return out;
}
/**
* ANSI/OSC/CSI/DCS escape sequences: CSI `ESC[ ...`, OSC `ESC] ... (BEL|ESC\)`,
* and the two-byte `ESC ( X` / `ESC # X` families.
*/
const ESCAPE_SEQUENCE = /\u001b(?:\[[0-9;:]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\)|[()][0-9A-Za-z]|#[0-9A-Za-z])/g;
/** C0 controls (except tab/newline/CR), C1 controls, bidi overrides, and the chip placeholder. */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFFFC]/g;
/** Fence delimiters the model may wrap the suggestion in. */
const FENCE_DELIMITER = /^(?:`{3,}|~{3,})[^\n]*\n?|\n?(?:`{3,}|~{3,})$/g;
/** One matched pair of surrounding quotes (optionally after a colon/label), stripped by replace. */
const QUOTED_OUTER = /^(?:.*?:\s*)?(["'“”‘’])([\s\S]*?)\1$/u;
/** Strip unpaired surrogate code units (an emoji's broken half cannot render). */
function stripLoneSurrogates(text) {
	let out = "";
	for (const char of text) {
		const code = char.charCodeAt(0);
		if (code >= 55296 && code <= 57343) continue;
		out += char;
	}
	return out;
}
/**
* Structurally clean one raw model output into composer-safe single-line
* text, without the length cap: control sequences, lone surrogates, fences,
* and surrounding quotes are stripped, and whitespace is collapsed.
* @param text - raw model output.
* @returns the cleaned single-line text.
*/
function cleanSuggestion(text) {
	let value = stripLoneSurrogates(text.replace(ESCAPE_SEQUENCE, "").replace(CONTROL_CHARS, ""));
	value = value.trim();
	value = value.replace(FENCE_DELIMITER, "").trim();
	value = value.replace(QUOTED_OUTER, "$2").trim();
	return value.replace(/\s+/g, " ").trim();
}
/**
* Sanitize one raw suggestion into composer-safe single-line text, truncating
* to the visible-character cap.
* @param text - raw model output.
* @param maxChars - hard visible-character cap (code points).
* @returns the sanitized text and whether it was truncated.
*/
function sanitizeSuggestion(text, maxChars) {
	const value = cleanSuggestion(text);
	const truncated = Array.from(value).length > maxChars;
	if (truncated) return {
		text: Array.from(value).slice(0, maxChars).join(""),
		truncated
	};
	return {
		text: value,
		truncated
	};
}
/**
* Report whether `text` contains a CJK ideograph. CJK text has no spaces, so
* word counts need this check; it also picks the suggestion language to match
* the conversation.
*
* Covers the unified ideographs (U+4E00–U+9FFF) plus extension A
* (U+3400–U+4DBF) and the CJK compatibility ideographs (U+F900–U+FAFF), so a
* name or word drawn only from the rarer blocks still counts as Chinese rather
* than being mistaken for a non-CJK message.
* @param text - inspected text.
* @returns true when any code point falls in a CJK ideograph range.
*/
function hasCJK(text) {
	for (const char of text) {
		const code = char.charCodeAt(0);
		if (code >= 19968 && code <= 40959 || code >= 13312 && code <= 19903 || code >= 63744 && code <= 64255) return true;
	}
	return false;
}
/** Meta-text the model might emit instead of a suggestion ("stay silent"). */
const SILENCE_META = /\bsilence\b|\bstay silent\b|\bno more\b/i;
/** Parenthesized or bracketed meta the model may wrap the whole reply in. */
const WRAPPED_META = /^\(.*\)$|^\[.*\]$/u;
/** Two ASCII sentences; CJK sentence punctuation is not space-separated. */
const MULTIPLE_SENTENCE = /[.!?]\s+[A-Z]/;
/** Markdown emphasis or a literal newline that survived sanitization. */
const FORMATTING = /[\n*]/;
const EVALUATIVE = new RegExp(`\\b(?:${[
	"thanks",
	"thank you",
	"looks good",
	"sounds good",
	"that works",
	"that worked",
	"that's all",
	"nice",
	"great",
	"perfect",
	"makes sense",
	"awesome",
	"excellent"
].join("|")})\\b|谢谢|感谢|不错|很好|很棒|太棒了|完美|没毛病`, "i");
const ASSISTANT_VOICE = new RegExp(`^(?:${[
	"let me",
	"i'll",
	"i've",
	"i'm",
	"i can",
	"i would",
	"i think",
	"i notice",
	"here's",
	"here is",
	"here are",
	"that's",
	"this is",
	"this will",
	"you can",
	"you should",
	"you could",
	"sure,",
	"of course",
	"certainly",
	"我来",
	"我帮你",
	"我建议",
	"我可以",
	"让我",
	"这可以",
	"这里可以"
].join("|")})`, "i");
/** Single-word suggestions only count as real next prompts when they are known user commands. */
const ALLOWED_SINGLE_WORDS = /* @__PURE__ */ new Set([
	"yes",
	"yeah",
	"yep",
	"yea",
	"yup",
	"sure",
	"ok",
	"okay",
	"push",
	"commit",
	"deploy",
	"stop",
	"continue",
	"check",
	"exit",
	"quit",
	"no",
	"继续",
	"好",
	"好的",
	"行",
	"可以",
	"提交",
	"推送",
	"停止",
	"退出",
	"完成",
	"检查",
	"部署",
	"测试",
	"运行"
]);
function isAllowedSingleWord(lower) {
	return ALLOWED_SINGLE_WORDS.has(lower) || lower.startsWith("/");
}
/**
* Reject raw model output that is not a usable next prompt: meta-text
* ("no suggestion", "stay silent"), evaluative filler, assistant-voice
* phrasing, multi-sentence or over-long output, or formatting. Returns true
* when the output should be treated as "no suggestion" instead of displayed.
* @param text - sanitized, single-line model output.
* @returns true when the suggestion should be dropped silently.
*/
function shouldFilterSuggestion(text) {
	const value = text.trim();
	if (value === "") return true;
	const lower = value.toLowerCase();
	const wordCount = value.split(/\s+/).filter(Boolean).length;
	if (lower === "done" || lower === "nothing found" || lower.startsWith("nothing to suggest") || lower.startsWith("no suggestion") || lower.startsWith("no follow-up") || SILENCE_META.test(lower)) return true;
	if (WRAPPED_META.test(value)) return true;
	if (lower.startsWith("api error:") || lower.startsWith("error:")) return true;
	if (hasCJK(value)) {
		if (Array.from(value).length < 2 && !isAllowedSingleWord(lower)) return true;
	} else {
		if (wordCount > 12) return true;
		if (wordCount < 2 && !isAllowedSingleWord(lower)) return true;
	}
	if (Buffer.byteLength(value, "utf8") >= 100) return true;
	if (MULTIPLE_SENTENCE.test(value)) return true;
	if (FORMATTING.test(value)) return true;
	if (EVALUATIVE.test(value)) return true;
	if (ASSISTANT_VOICE.test(value)) return true;
	return false;
}
// src/generate.ts
/** Capability-owned timeout reason code for auxiliary suggestion requests. */
const SUGGEST_PROMPT_TIMEOUT_CODE = "SUGGEST_PROMPT_TIMEOUT";
/**
* Suggestion generation is an opportunistic, must-be-fast-and-cheap auxiliary
* call: reasoning/thinking is disabled. `off` maps to `thinking: disabled` on
* the DeepSeek adapter and to `reasoning_effort: off` on OpenAI-compatible
* (pi-ai) routes, so the request never spends budget on a chain of thought.
*/
const SUGGEST_REASONING_EFFORT = ReasoningEffortId("off");
/**
* Informational purpose tag for auxiliary suggestion calls. The published
* `GenerateOptions['purpose']` union predates the suggest-prompt capability and
* no provider tailors transport for it yet, so the literal widens through
* `unknown` once; the runtime value stays `'suggest-prompt'` for providers that
* learn it later.
*/
const SUGGEST_PURPOSE = "suggest-prompt";
/**
* Output-budget multiplier for the one retry after a thinking model spends its
* whole budget on reasoning. `reasoningEffort: 'off'` only disables thinking on
* adapters that honor it (the pi-ai adapter omits the option instead), so the
* fallback must not depend on any provider-specific flag.
*/
const THINKING_RETRY_MAX_TOKENS_MULTIPLIER = 4;
/** Complete configuration key set for direct construction validation. */
const CONFIG_KEYS = /* @__PURE__ */ new Set([
	"maxInputBytes",
	"maxOutputTokens",
	"timeoutMs",
	"maxRecentTurns",
	"maxTranscriptChars",
	"maxSuggestionChars",
	"provider",
	"model",
	"acceptKey"
]);
/** Validate one positive integer limit. */
function assertPositiveInteger(name, value) {
	if (!Number.isInteger(value) || value <= 0) throw new Error(`suggest-prompt: ${name} must be a positive integer`);
}
/**
* Read one configuration field as plain data.
*
* `dsh >= 0.2.0` settings expose a `volatile()`-marked field as a live
* reference (`{ get(), set() }`) rather than the value itself, so the loader
* hands this plugin reference objects for exactly the fields the settings form
* may edit live. Everything downstream wants plain JSON, so unwrap here — at
* the one boundary where untrusted config enters — rather than at each read.
* A non-reference value passes through unchanged, which keeps the plugin usable
* with a plain config object (tests, direct composition).
* @param value - a config field, possibly a volatile reference.
* @returns the plain value.
*/
function readConfigField(value) {
	if (value !== null && typeof value === "object" && typeof value.get === "function") return value.get();
	return value;
}
/**
* Unwrap every volatile reference in a config object, dropping `undefined`
* fields so an absent optional stays absent rather than becoming an explicit
* undefined key.
* @param config - the raw plugin config.
* @returns a plain object of resolved values.
*/
function unwrapVolatileFields(config) {
	const out = {};
	for (const [key, raw] of Object.entries(config)) {
		const value = readConfigField(raw);
		if (value !== void 0) out[key] = value;
	}
	return out;
}
/**
* Validate and detach the required suggestion policy.
* @param config - untrusted plugin configuration.
* @returns immutable policy with optional route absence preserved.
*/
function resolveSuggestPromptConfig(config) {
	const candidate = config;
	if (candidate === null || typeof candidate !== "object") throw new Error("suggest-prompt: configuration is required");
	const value = unwrapVolatileFields(candidate);
	for (const key of Object.keys(value)) if (!CONFIG_KEYS.has(key)) throw new Error(`suggest-prompt: unknown config key "${key}"`);
	assertPositiveInteger("maxInputBytes", value.maxInputBytes);
	assertPositiveInteger("maxOutputTokens", value.maxOutputTokens);
	assertPositiveInteger("timeoutMs", value.timeoutMs);
	if (value.maxRecentTurns !== void 0) assertPositiveInteger("maxRecentTurns", value.maxRecentTurns);
	assertPositiveInteger("maxTranscriptChars", value.maxTranscriptChars);
	assertPositiveInteger("maxSuggestionChars", value.maxSuggestionChars);
	if (value.timeoutMs > MAX_TIMER_DELAY_MS) throw new Error(`suggest-prompt: timeoutMs must not exceed ${MAX_TIMER_DELAY_MS}`);
	if (value.provider !== void 0 && (typeof value.provider !== "string" || value.provider.length === 0)) throw new Error("suggest-prompt: provider override must be a non-empty string");
	if (value.model !== void 0 && (typeof value.model !== "string" || value.model.length === 0)) throw new Error("suggest-prompt: model override must be a non-empty string");
	if (value.acceptKey !== void 0 && (typeof value.acceptKey !== "string" || value.acceptKey.trim().length === 0)) throw new Error("suggest-prompt: acceptKey must be a non-empty shortcut string");
	return deepFreeze(Object.assign({}, value));
}
/**
* Stable instruction for the suggestion extraction call. The model is bound to
* predicting the user's next prompt in the user's own voice, forbidden from
* generating content or meta-text; `language` constrains the reply language to
* match the conversation.
* @param maxSuggestionChars - visible-character cap baked into the instruction.
* @param language - reply language ("简体中文" for CJK conversations, else "English").
*/
function systemPrompt(maxSuggestionChars, language) {
	if (language === "简体中文") return `你是一个提示词建议生成器。你唯一的任务是在编程助手对话中预测用户接下来会输入的提示词——绝不生成内容。

你的工作：
1. 阅读用户最近一条消息和助手的最终回答。
2. 预测用户接下来会自然输入什么——而不是助手应该做什么。

关键约束：
- 你不是代码生成器、写作者或任务执行器。
- 你必须只输出建议文本，且只有一行。
- 绝不要生成、实现、编写或产出任何内容。
- 绝不要提供解释、推理或额外文字。
- 绝不要使用引号、标签、Markdown、XML 或任何格式。
- 尽量具体——点名文件、函数或操作。
- 即使上下文或回答里包含英文代码、日志、文件名，也只输出简体中文。
- 如果下一步不明显，什么都不要回复。

检验标准：用户会不会想“我正打算输入这个”？

示例：
用户说“修好这个 bug 并跑测试”，bug 已修复 -> “跑一下测试”
代码写完后 -> “试试看”
助手给出选项 -> 选择用户会选的那一个
助手询问是否继续 -> “好”或“继续”
任务完成，明显的下一步 -> “提交这个”或“推送”
遇到错误或误解 -> 不回复

绝不要建议：
- 评价性反馈（“看起来不错”“谢谢”）
- 问句（“那……怎么样？”）
- 助手口吻（“让我……”“我会……”“这是……”）
- 用户没有要求的新想法
- 多句话

只回复建议本身，3-12 个词，不要引号或解释。如果下一步不明显，什么都不回复。

语言：简体中文\n最多 ${maxSuggestionChars} 个可见字符。`;
	return `You are a prompt suggestion generator. Your ONLY purpose is to predict the user's next prompt in a coding-assistant chat — never to generate content.

Your job:
1. Read the user's most recent message and the assistant's final answer.
2. Predict what the USER would naturally type next — not what the assistant should do.

CRITICAL CONSTRAINTS:
- You are NOT a code generator, writer, or task executor.
- You MUST respond with ONLY the suggestion text, on a single line.
- NEVER generate, implement, code, or produce any content.
- NEVER provide explanations, reasoning, or extra text.
- NEVER use quotes, labels, Markdown, XML, or formatting.
- Be specific when you can — name files, functions, or actions.
- If the next step is not obvious, reply with nothing at all.

THE TEST: would the user think "I was just about to type that"?

EXAMPLES:
User asked "fix the bug and run tests", bug is fixed -> "run the tests"
After code written -> "try it out"
Assistant offers options -> pick the one the user would choose
Assistant asks to continue -> "yes" or "go ahead"
Task complete, obvious follow-up -> "commit this" or "push it"
After an error or misunderstanding -> reply with nothing

NEVER SUGGEST:
- Evaluative feedback ("looks good", "thanks")
- Questions ("what about...?")
- Assistant-voice phrasing ("Let me...", "I'll...", "Here's...")
- New ideas the user did not ask about
- Multiple sentences

Reply with ONLY the suggestion, 3-12 words, no quotes or explanation. If the next step is not obvious, reply with nothing.\n\nLanguage: ${language}\nAt most ${maxSuggestionChars} visible characters.`;
}
/**
* Pick the reply language for the suggestion. The newest user message decides
* when it carries CJK text; when it does not (a short English command like
* "ok" or "run it", a pasted log, a path), the recent history breaks the tie so
* one non-CJK message does not flip an otherwise all-Chinese conversation to
* English. Two or more CJK user messages among the last four keep Chinese.
* @param pairs - the window passed to the model (newest last).
* @param history - older retained user/assistant pairs, oldest first, used only
*   to judge the conversation language when the window is all non-CJK.
* @returns "简体中文" for a Chinese conversation, otherwise "English".
*/
function suggestionLanguage(pairs, history = []) {
	const users = [...history, ...pairs].filter((pair) => pair.role === "user");
	if (users.length === 0) return "English";
	const latest = users[users.length - 1];
	if (latest !== void 0 && hasCJK(latest.text)) return "简体中文";
	return users.slice(-4).filter((user) => hasCJK(user.text)).length >= 2 ? "简体中文" : "English";
}
/** Frame the kept pairs as labelled blocks so the model reads them as context. */
function frameTranscript(pairs) {
	const blocks = [];
	for (const pair of pairs) blocks.push(pair.role === "user" ? `[User Message]\n${pair.text}` : `[Assistant Response]\n${pair.text}`);
	return blocks.join("\n\n");
}
/** Keep the newest pairs while the budget lasts; always keep the newest one. */
function keepTail(pairs, budget) {
	let remaining = budget;
	let kept = 0;
	for (const pair of [...pairs].reverse()) {
		const cost = pair.role.length + pair.text.length + 2;
		if (cost > remaining && kept > 0) break;
		kept += 1;
		remaining -= cost;
	}
	return Math.max(1, kept);
}
/**
* Build the model-visible transcript from the retained fold state: user and
* assistant pairs of the last `maxRecentTurns` completed turns (default 1 —
* only the last completed turn's user input and assistant final answer),
* tail-trimmed to `maxTranscriptChars`.
*
* The state arrives pre-redacted and pre-filtered from
* `applyTranscriptProjection`; this function only bounds the window and the
* character budget. Reading fold state — rather than scanning session history
* — is what keeps the plugin clear of the deprecated synchronous history
* readers.
* @param state - the retained `suggestPromptTranscript` fold state.
* @param maxRecentTurns - completed-turn tail to include (1 keeps only the last turn).
* @param maxTranscriptChars - character budget for the kept tail.
* @returns the bounded transcript, or `undefined` when the window holds no text.
*/
function buildTranscript(state, maxRecentTurns, maxTranscriptChars) {
	const lastTurn = state.lastCompletedTurn;
	if (lastTurn === 0) return void 0;
	const cutoffTurn = Math.max(1, lastTurn - Math.max(1, maxRecentTurns) + 1);
	const inWindow = state.entries.filter((entry) => entry.turn >= cutoffTurn);
	if (inWindow.length === 0) return void 0;
	const pairs = inWindow.map((entry) => ({
		role: entry.role,
		text: entry.text
	}));
	const sourceMessageSeqs = inWindow.map((entry) => entry.seq);
	const keptCount = keepTail(pairs, Math.max(1, maxTranscriptChars));
	const kept = pairs.slice(pairs.length - keptCount);
	const keptSeqs = sourceMessageSeqs.slice(sourceMessageSeqs.length - keptCount);
	return {
		pairs: kept,
		sourceMessageSeqs: keptSeqs,
		baseSeq: keptSeqs[keptSeqs.length - 1] ?? 0
	};
}
/**
* Resolve the effective route: an explicit override wins for a member, and a
* missing member falls back to the session's latest logged request route.
* An override whose provider has no registered adapter is stale (a harness
* upgrade can retire a provider name while the settings card keeps it), so the
* whole override is dropped in favour of the session route.
* @param ctx - context exposing the LLM adapter registry.
* @param session - session whose logged request header supplies the fallback.
* @param config - validated suggestion policy.
* @returns the complete route, or throws when neither a configured pair nor a
* logged session route supplies every member.
*/
function routeOf(ctx, session, config) {
	const registered = new Set(ctx.llm.listProviders().map((info) => info.id));
	const staleProvider = config.provider !== void 0 && !registered.has(config.provider);
	const route = session.requestHeader()?.config;
	const provider = staleProvider ? route?.provider : config.provider ?? route?.provider;
	const model = staleProvider ? route?.model : config.model ?? route?.model;
	if (provider !== void 0 && model !== void 0 && provider.length > 0 && model.length > 0) return {
		provider,
		model
	};
	throw new Error("suggest-prompt: no complete route is available; configure provider and model, or run a turn that logs a session route");
}
/** Translate terminal finish reasons into an auxiliary-call failure. */
function finishError(finish) {
	switch (finish.kind) {
		case "stop": return;
		case "error":
		case "aborted": {
			const error = new Error(finish.failure.message);
			error.code = finish.failure.code;
			return error;
		}
		case "max-tokens": return /* @__PURE__ */ new Error("suggest-prompt: suggestion output reached maxOutputTokens");
		case "tool-calls": return /* @__PURE__ */ new Error("suggest-prompt: suggestion model unexpectedly requested a tool");
		/* v8 ignore next 2 -- FinishReason is a closed five-member union; this default cannot be reached */
		default: return /* @__PURE__ */ new Error(`suggest-prompt: unsupported finish reason "${String(finish.kind)}"`);
	}
}
/**
* Whether a reply spent its output budget on reasoning and emitted no text.
*
* A genuine "stay silent" reply is a `stop` with an empty text block and no
* reasoning; that stays a silent no-suggestion. Terminal errors and tool calls
* are never masks for this miss — they remain failures.
* @param result - one drained auxiliary call.
* @returns true when a larger output budget is worth one retry.
*/
function isThinkingOnlyMiss(result) {
	if (result.finish.kind !== "stop" && result.finish.kind !== "max-tokens") return false;
	if (result.blocks.some((block) => block.type === "text" && block.text.trim().length > 0)) return false;
	return result.blocks.some((block) => block.type === "reasoning") || result.finish.kind === "max-tokens";
}
/**
* Generate one suggestion for a completed turn through the shared auxiliary
* LLM call.
* @param ctx - context exposing the registered LLM service.
* @param config - validated suggestion policy.
* @param session - owning session log.
* @param turn - completed turn whose completion this suggestion answers.
* @param signal - cancellation forwarded to the auxiliary call.
* @returns the generated suggestion payload, or `undefined` when the model
* produced no usable suggestion (an empty or semantically rejectable reply —
* the system prompt tells it to reply with nothing when the next step is not
* obvious). Genuine failures throw. Persisting the result is the caller's job.
*/
async function generateSuggestion(ctx, config, session, turn, transcriptState, signal) {
	signal.throwIfAborted();
	const transcript = buildTranscript(transcriptState, config.maxRecentTurns ?? 1, config.maxTranscriptChars);
	if (transcript === void 0) throw new Error("suggest-prompt: session has no model-visible transcript to suggest from");
	const route = routeOf(ctx, session, config);
	const language = suggestionLanguage(transcript.pairs, transcriptState.entries.map((entry) => ({
		role: entry.role,
		text: entry.text
	})));
	const system = systemPrompt(config.maxSuggestionChars, language);
	const framed = frameTranscript(transcript.pairs);
	const inputBytes = Buffer.byteLength(framed, "utf8");
	if (inputBytes > config.maxInputBytes) throw new Error(`suggest-prompt: input is ${inputBytes} bytes, exceeding maxInputBytes ${config.maxInputBytes}`);
	const messages = [createUserMessage({
		content: [{
			type: "text",
			text: framed
		}],
		source: {
			kind: "suggest-prompt",
			plugin: "dsh-suggest-prompt",
			form: "transcript"
		}
	})];
	using callDeadline = deadline(signal, config.timeoutMs, SUGGEST_PROMPT_TIMEOUT_CODE);
	const requestOptions = (reasoningOff, maxTokens) => deepFreeze({
		provider: route.provider,
		model: route.model,
		messages,
		system,
		maxTokens,
		sessionId: session.id,
		purpose: SUGGEST_PURPOSE,
		...reasoningOff ? { reasoningEffort: SUGGEST_REASONING_EFFORT } : {},
		signal: callDeadline.signal
	});
	callDeadline.signal.throwIfAborted();
	const drain = async (options) => {
		const assembler = new BlockAssembler();
		for await (const chunk of ctx.llm.stream(options)) {
			callDeadline.signal.throwIfAborted();
			assembler.push(chunk);
		}
		callDeadline.signal.throwIfAborted();
		const result = {
			blocks: assembler.blocks(),
			finish: assembler.finish
		};
		const terminalError = finishError(result.finish);
		if (terminalError !== void 0 && !isThinkingOnlyMiss(result)) throw terminalError;
		return result;
	};
	let reasoningOff = true;
	let result;
	try {
		result = await drain(requestOptions(true, config.maxOutputTokens));
	} catch (error) {
		if (error?.code !== "UNSUPPORTED_REASONING_EFFORT") throw error;
		reasoningOff = false;
		result = await drain(requestOptions(false, config.maxOutputTokens));
	}
	if (isThinkingOnlyMiss(result)) {
		ctx.logger.warn("suggest-prompt: suggestion model returned reasoning-only output; retrying with a larger output budget");
		result = await drain(requestOptions(reasoningOff, config.maxOutputTokens * THINKING_RETRY_MAX_TOKENS_MULTIPLIER));
		if (isThinkingOnlyMiss(result)) throw new Error("suggest-prompt: suggestion model returned reasoning-only output even with a larger output budget");
	}
	const blocks = result.blocks;
	if (blocks.some((block) => block.type === "tool-call")) throw new Error("suggest-prompt: suggestion output must contain text only");
	const cleaned = cleanSuggestion(blocks.filter((block) => block.type === "text").map((block) => block.text).join(" "));
	if (cleaned.length === 0 || shouldFilterSuggestion(cleaned)) return;
	const { text: suggestion, truncated } = sanitizeSuggestion(cleaned, config.maxSuggestionChars);
	return {
		version: 1,
		turn,
		baseSeq: transcript.baseSeq,
		text: suggestion,
		truncated,
		route,
		acceptKey: config.acceptKey ?? "Tab"
	};
}
// src/records.ts
/**
* The durable suggestion store: how a suggestion is persisted and reloaded
* without ever touching the session log.
*
* Issue #4 history (why this is NOT a session event): the pre-1.2 build wrote
* `suggest-prompt/request` and `suggest-prompt/suggested` through
* `Session.append`. Those types are outside the harness's closed
* `KNOWN_SESSION_EVENT_TYPES`, and `0.2.0-rc.2` offers no way to mark an
* appended event `ignorable`, so `validateStoredEvents` refused the whole log
* on the next cold read — every session that completed one suggestion became
* unloadable. The 1.2.0 answer was an `appendPluginRecord` record, which
* rc.2 does not have either; gating generation on that API's presence left
* the feature permanently disabled on the shipped desktop app (a regression).
*
* This module takes the third path, and the one the plugin's own scope always
* implied: a suggestion is plugin-owned derived state, so it belongs in the
* plugin's own storage — not in the agent's conversation log at all. The
* `domain` form of `ctx.storage` is mounted by `@deepseek-ai/dsh-base`, which
* every profile composes, so this channel exists on rc.2 and on any future
* harness, and it needs no harness change and no app repackaging. With zero
* session-log writes, issue #4 cannot recur by construction.
*
* Records live one per session under the `suggest_prompt` domain
* (`<dshHome>/storages/suggest_prompt/sessions/`), so a write rewrites one
* session's document. The record is disposable derived data: an unreadable
* record is backed up and skipped rather than failing the boot.
* @module @studyzy/dsh-suggest-prompt/records
*/
/** The stored-record name; also the domain's identity on the medium. */
const SUGGEST_DOMAIN_NAME = "suggest_prompt";
/** Validates one stored suggestion record at the durable boundary. */
const storedSuggestionSchema = z$1.object({
	version: z$1.literal(1),
	turn: z$1.number().int().positive(),
	baseSeq: z$1.number().int().nonnegative(),
	text: z$1.string().min(1),
	truncated: z$1.boolean(),
	acceptKey: z$1.string().min(1),
	route: z$1.object({
		provider: z$1.string().min(1),
		model: z$1.string().min(1)
	}).optional()
});
/**
* The suggestion domain: one `sessions` table keyed by session id, each record
* the complete latest suggestion (whole-value discipline — the record is
* replaced, never patched). `per-record` layout keeps a write to one session's
* document rather than the whole unit.
*
* `invalidRecords: 'backup-and-skip'`: a record that fails the schema is
* disposable derived data, so it must never cost the boot — the domain layer
* moves the document aside and serves the session with no stored suggestion.
*/
const suggestPromptDomainSpec = defineDomain({
	name: SUGGEST_DOMAIN_NAME,
	version: 1,
	layout: "per-record",
	invalidRecords: "backup-and-skip",
	tables: { sessions: domainTable(storedSuggestionSchema) }
});
/**
* The suggestion payload as persisted: the projection value plus the record
* version. Deliberately not the projection type itself — a stored record is
* owner-validated data whose schema is a durable contract.
* @param suggestion - the generated suggestion.
* @returns the record to store.
*/
function toStoredRecord(suggestion) {
	return {
		version: 1,
		turn: suggestion.turn,
		baseSeq: suggestion.baseSeq,
		text: suggestion.text,
		truncated: suggestion.truncated,
		acceptKey: suggestion.acceptKey,
		...suggestion.route !== void 0 ? { route: suggestion.route } : {}
	};
}
/**
* Project one stored record onto the wire value the client reads.
* @param record - a validated stored record.
* @returns the suggestion payload, or `undefined` when the record is unusable.
*/
function toSuggestion(record) {
	const parsed = storedSuggestionSchema.safeParse(record);
	if (!parsed.success) return void 0;
	const stored = parsed.data;
	return {
		turn: stored.turn,
		baseSeq: stored.baseSeq,
		text: stored.text,
		truncated: stored.truncated,
		acceptKey: stored.acceptKey,
		...stored.route !== void 0 ? { route: stored.route } : {}
	};
}
/**
* Read one session's stored suggestion.
*
* A record read back is validated before it is trusted: the harness leaves
* record data to its owner, so an earlier build — or a hand edit — may have
* written a shape this build does not accept.
* @param domain - the opened suggestion domain.
* @param sessionId - the session whose record is read.
* @returns the stored suggestion, or `undefined` when none is usable.
*/
function readSuggestion(domain, sessionId) {
	return toSuggestion(domain.table("sessions").get(sessionId));
}
/**
* Persist one suggestion for a session, replacing any previous record.
*
* Awaited by the caller so a generation is durable before its in-flight slot
* clears; a failed write surfaces as the generation's failure rather than
* leaving the composer showing state the medium never accepted.
* @param domain - the opened suggestion domain.
* @param sessionId - the session whose suggestion is stored.
* @param suggestion - the generated suggestion.
*/
async function writeSuggestion(domain, sessionId, suggestion) {
	await domain.table("sessions").put(sessionId, toStoredRecord(suggestion));
}
/**
* Drop one session's stored suggestion.
* @param domain - the opened suggestion domain.
* @param sessionId - the session whose record is removed.
* @returns whether a record was present.
*/
async function clearSuggestion(domain, sessionId) {
	return await domain.table("sessions").delete(sessionId);
}
/** The empty fold: no completed turn, no retained pair, no prior suggestion. */
const EMPTY_TRANSCRIPT_STATE = Object.freeze({
	lastCompletedTurn: 0,
	turnStarts: [],
	entries: [],
	lastSuggestedTurn: -1
});
/** Render a message's text blocks; non-text blocks contribute nothing. */
function renderMessageText(message) {
	let out = "";
	for (const block of message.content) if (block.type === "text") out += block.text;
	return out;
}
/**
* The retained entry for one user/assistant message event, or `undefined` when
* the event carries nothing the suggestion prompt may see.
*
* Harness-injected context is excluded here for the same reason it was
* excluded from the old log scan: the workspace instructions, the runtime
* snapshot and the skill catalog are written as `user/message` events, can be
* very large, and are not the user's own words. Only `source.kind === 'user'`
* counts as genuine typed input.
* @param event - a committed `user/message` or `assistant/message` event.
* @param turn - turn the event belongs to.
* @returns the retained entry, or `undefined` when the event contributes no text.
*/
function retainedEntry(event, turn) {
	const message = deriveEventMessage(event);
	if (message === null) return void 0;
	const text = renderMessageText(message).trim();
	if (text.length === 0) return void 0;
	if (message.role === "user" && message.source.kind !== "user") return void 0;
	return {
		seq: event.seq,
		role: message.role === "user" ? "user" : "assistant",
		text: redactSecrets(text),
		turn
	};
}
/** Drop turn-start rows older than the retained window. */
function trimTurnStarts(turnStarts) {
	const cutoff = turnStarts.length - 5;
	return cutoff > 0 ? turnStarts.slice(cutoff) : turnStarts;
}
/**
* Pure transition for the `suggestPromptTranscript` unit: fold one committed
* event into the retained transcript state. Returns the same reference for
* every event the unit does not retain, which is what keeps the projection
* drive's `Object.is` gate cheap.
* @param state - the fold covering all prior events.
* @param event - the next committed session event.
* @returns the next state (same reference when the event is not retained).
*/
function applyTranscriptProjection(state, event) {
	switch (event.type) {
		case "turn/start": return {
			...state,
			turnStarts: trimTurnStarts([...state.turnStarts, {
				turn: event.data.turn,
				seq: event.seq
			}])
		};
		case "turn/end": {
			const completed = {
				...state,
				lastCompletedTurn: event.data.turn
			};
			const cutoffTurn = Math.max(1, event.data.turn - 4 + 1);
			const kept = state.entries.filter((entry) => entry.turn >= cutoffTurn);
			return kept.length === state.entries.length ? completed : {
				...completed,
				entries: kept
			};
		}
		case "user/message":
		case "assistant/message": {
			const entry = retainedEntry(event, state.lastCompletedTurn + 1);
			if (entry === void 0) return state;
			return {
				...state,
				entries: [...state.entries, entry]
			};
		}
		default: return state;
	}
}
// src/rpc-contract.ts
/**
* The RPC contract shared by this plugin's two halves.
*
* Deliberately free of host-only and browser-only imports: the host half
* registers the route and the browser half calls it, and the client bundle may
* only `require` the shell-seeded platform modules — so this module must stay
* plain constants and types that both programs can include.
* @module @studyzy/dsh-suggest-prompt/rpc-contract
*/
/**
* Exact browser-facing path this plugin owns, dispatched by Connection's
* shared `/api` gateway.
*
* It must sit under `/api` (`assertFetchRoute` rejects anything else), and it
* is registered with `ctx.connection.fetch.register(...)` rather than
* `ctx.connection.rpc.handle(...)`.
*
* That choice is not stylistic. `rpc.handle` registers an HTTP route through
* `owner.webServer.register(...)`, where `owner` is the **connection service's
* own fiber** — and that fiber injects `['credentials']` (package) plus
* `[webRuntime]` (its profile row), never `webServer`. The read therefore
* throws `cannot get property "webServer" without inject` inside `rpc.handle`
* no matter what this plugin declares, and the plugin body is rolled back with
* the session listener in it. `registerFetchRoute` only writes to the
* connection's own `fetchRoutes` map, so it carries no such dependency — and
* it is the surface the harness's own `dsh-client-file-upload` uses.
*/
const SUGGEST_ROUTE_PATH = "/api/suggest-prompt";
/** Explicit, bounded generation for an existing idle session. */
const SUGGEST_GENERATE_ROUTE_PATH = "/api/suggest-prompt/generate";
/**
* HTTP method the suggestion route answers. The browser half calls this with a
* plain `fetch` through the ordinary `/api` gateway, so the route declares
* exactly the one method it serves.
*/
const SUGGEST_ROUTE_METHOD = "POST";
// src/index.ts
/** Persisted-state schema of the host-only `suggestPromptTranscript` fold. */
const transcriptStateSchema = z$1.object({
	lastCompletedTurn: z$1.number().int().nonnegative(),
	turnStarts: z$1.array(z$1.object({
		turn: z$1.number().int().positive(),
		seq: z$1.number().int().nonnegative()
	})),
	entries: z$1.array(z$1.object({
		seq: z$1.number().int().nonnegative(),
		role: z$1.union([z$1.literal("user"), z$1.literal("assistant")]),
		text: z$1.string(),
		turn: z$1.number().int().positive()
	})),
	lastSuggestedTurn: z$1.number().int().min(-1)
});
/**
* Exported loader schema. Cast to the runtime shape: `volatile()` only affects
* how the settings form projects the field, not the value the plugin receives.
*/
const Config = z.object({
	maxInputBytes: z.number().step(1).min(1).required(),
	maxOutputTokens: z.number().step(1).min(1).required(),
	timeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).required(),
	maxRecentTurns: z.number().step(1).min(1).default(1),
	maxTranscriptChars: z.number().step(1).min(1).required(),
	maxSuggestionChars: z.number().step(1).min(1).required(),
	provider: z.string().volatile(),
	model: z.string().volatile(),
	acceptKey: z.string().default("Tab").volatile()
});
/** Cordis plugin identity. */
const name = "suggest-prompt";
/**
* Services required before this plugin activates. `storageDomain` is the
* durable suggestion store (`@deepseek-ai/dsh-base` mounts it, so it is present
* in every profile); `connection` carries the shared `/api` gateway this
* plugin's browser route hangs off.
*
* `webServer` is deliberately NOT here. The plugin never touches it: it
* registers through `connection.fetch.register`, which writes only to the
* connection service's own route table. The sibling surface `rpc.handle` does
* read `owner.webServer`, but on the *connection* fiber — which injects neither
* `webServer` nor anything that provides it — so that call throws there
* regardless of this plugin's own list. See `SUGGEST_ROUTE_PATH`.
*/
const inject = [
	"llm",
	"sessions",
	"storageDomain",
	"connection"
];
/**
* Settings namespace of the suggestion route. `dsh >= 0.2.0` keys a plugin's
* settings page by its profile entry id and derives the form from the plugin's
* own `Config` schema, so this value names that entry/page rather than a
* separately registered namespace. It is what the WebUI settings card binds to
* and what `configEditor` writes through.
*/
const SUGGEST_PROMPT_NS = "suggest-prompt";
/**
* Narrow an untrusted RPC payload to the session id the caller asked about.
* @param payload - decoded request payload.
* @returns the session id, or `undefined` when the payload is malformed.
*/
function sessionIdOf(payload) {
	if (typeof payload !== "object" || payload === null) return void 0;
	const candidate = payload.sessionId;
	return typeof candidate === "string" && candidate.length > 0 ? candidate : void 0;
}
/**
* Mount the plugin: open the suggestion store, expose the browser read
* endpoint, and generate one suggestion per completed turn.
* @param ctx - context exposing LLM, session, storage, and connection services.
* @param config - required bounded-generation policy.
*/
function apply(ctx, config) {
	ctx.inject(["sessionProjections"], (projectionCtx) => {
		applyWithProjections(projectionCtx, config);
	});
}
/**
* Body of the plugin once the projection registry is present.
*
* The domain open is asynchronous, so the body is async and every reader awaits
* the same open promise: the browser endpoint answers `null` until the store is
* ready rather than failing, and generation waits for it before its first
* write.
* @param ctx - context exposing the LLM, session, projection, storage, and connection services.
* @param config - required bounded-generation policy.
*/
async function applyWithProjections(ctx, config) {
	const states = /* @__PURE__ */ new WeakMap();
	const tracked = /* @__PURE__ */ new Set();
	let disposed = false;
	const stateOf = (session) => {
		let state = states.get(session);
		if (state === void 0) {
			state = {
				lastSuggestedTurn: -1,
				pending: void 0
			};
			states.set(session, state);
			tracked.add(state);
		}
		return state;
	};
	let domainPromise;
	const domain = () => {
		domainPromise ??= ctx.storageDomain.open(suggestPromptDomainSpec).catch((error) => {
			if (error?.code !== "already-open") throw error;
			const existing = ctx.storageDomain.get(SUGGEST_DOMAIN_NAME);
			if (existing === void 0) throw error;
			return existing;
		});
		return domainPromise;
	};
	ctx.effect(() => async () => {
		const opened = domainPromise;
		domainPromise = void 0;
		if (opened === void 0) return;
		const handle = await opened.catch(() => void 0);
		if (handle !== void 0) await handle.close();
	}, "suggest-prompt: close the suggestion domain");
	const mutate = (state, action) => {
		const next = (state.mutation ?? Promise.resolve()).then(action, action);
		state.mutation = next.catch(() => {});
		return next;
	};
	const lifecycleProjection = await ctx.sessionProjections.register({
		key: "suggestPromptLifecycle",
		stateSchema: z$1.object({
			running: z$1.boolean(),
			turn: z$1.number().int().nonnegative(),
			completed: z$1.boolean()
		}),
		init: () => ({
			running: false,
			turn: 0,
			completed: false
		}),
		apply: (state, event) => event.type === "turn/start" ? {
			running: true,
			turn: event.data.turn,
			completed: false
		} : event.type === "turn/end" ? {
			running: false,
			turn: event.data.turn,
			completed: event.data.reason.kind === "completed"
		} : state,
		stateVersion: 1
	});
	const transcriptProjection = await ctx.sessionProjections.register({
		key: "suggestPromptTranscript",
		stateSchema: transcriptStateSchema,
		init: () => EMPTY_TRANSCRIPT_STATE,
		apply: applyTranscriptProjection,
		stateVersion: 1
	});
	/** The retained transcript fold for one session. */
	const transcriptStateOf = (session) => transcriptProjection.stateOf(session);
	/**
	* Answer one browser read. Every failure mode resolves to `null` rather than
	* throwing: the caller is the composer, which renders "no suggestion" for an
	* absent value and nothing at all for an error.
	* @param request - the buffered POST the browser sent.
	* @returns the stored suggestion, or `null` when there is none to show.
	*/
	const readForBrowserRequest = async (request) => {
		let body;
		try {
			body = await request.json();
		} catch {
			return null;
		}
		const sessionId = sessionIdOf(body);
		if (sessionId === void 0) return null;
		const opened = await domain();
		const session = ctx.sessions.get(sessionId);
		if (session === void 0) return null;
		const lifecycle = lifecycleProjection.stateOf(session);
		if (lifecycle.running || !lifecycle.completed) return null;
		const stored = readSuggestion(opened, sessionId);
		return stored?.turn === lifecycle.turn ? stored : null;
	};
	const handleTurnEnd = (session, turn) => {
		const state = stateOf(session);
		if (disposed) return;
		if (state.pending?.turn === turn) return;
		const pending = state.pending;
		if (pending !== void 0) pending.controller.abort();
		const controller = new AbortController();
		state.pending = {
			turn,
			controller
		};
		const resolved = resolveSuggestPromptConfig(config);
		/**
		* Retire the previous turn's suggestion before generating this one.
		*
		* Without this the browser serves the *superseded* suggestion for the whole
		* duration of the new generation: the composer stops hiding ghost text the
		* moment the turn ends, the poll then reads a store that still holds the
		* older turn's text, and only the write at the end of this function
		* displaces it. The user sees the old prompt flash and then swap — the
		* stale window is exactly the model's latency, which is why it reads as
		* "about a second".
		*
		* Clearing is a microtask that races generation but NOT the poll: the read
		* path stays a single awaited step of the same async chain that does the
		* work, so a poll landing in between answers `null` ("no suggestion yet")
		* rather than a retracted one. A cleared store is also honest about what
		* the host knows at that instant — this turn has no suggestion yet.
		*
		* A failed clear is not fatal: it costs the stale flash, not correctness,
		* and the write below still lands. It is reported once so a persistently
		* unwritable store is not silent.
		* @returns nothing; the clear is awaited by the caller's chain.
		*/
		const retirePrevious = async () => {
			if (state.lastSuggestedTurn < 0) return;
			try {
				const opened = await domain();
				if (state.pending?.controller !== controller) return;
				await mutate(state, async () => {
					if (state.pending?.controller === controller) await clearSuggestion(opened, session.id);
				});
			} catch (error) {
				if (state.pending?.controller !== controller) return;
				const message = error instanceof Error ? error.message : String(error);
				ctx.logger.warn(`suggest-prompt: could not retire the previous suggestion: ${message}`);
			}
		};
		/**
		* Whether this turn already has a durable suggestion.
		*
		* The cursor is seeded from the store, not from the log: a session reopened
		* from history must not regenerate a turn it already answered. The read is
		* awaited (not fired alongside generation) because the decision it informs
		* is whether to call the model at all — racing it would let every reload
		* issue one redundant request before the seed landed.
		* @returns true when the stored record already answers this turn.
		*/
		const alreadySuggested = async () => {
			if (state.lastSuggestedTurn >= turn) return true;
			const stored = readSuggestion(await domain(), session.id);
			if (stored === void 0) return false;
			state.lastSuggestedTurn = Math.max(state.lastSuggestedTurn, stored.turn);
			return state.lastSuggestedTurn >= turn;
		};
		/**
		* Persist one generated suggestion, or advance the cursor for a silent
		* no-suggestion.
		*
		* Separate from the settling callback so a WRITE failure reaches the same
		* reporting path as a generation failure: an `async` fulfillment handler's
		* rejection is NOT delivered to the sibling rejection handler, so inlining
		* this would let a failed write escape as an unhandled rejection.
		*
		* A superseding turn that started while the store was opening drops the
		* write — persisting then would resurrect a suggestion the user already
		* moved past.
		* @param suggested - the generated suggestion, or `undefined` when the
		*   model produced nothing usable.
		*/
		const persist = async (suggested) => {
			if (suggested === void 0) {
				if (state.pending?.controller !== controller) return;
				state.pending = void 0;
				state.lastSuggestedTurn = turn;
				return;
			}
			const opened = await domain();
			if (state.pending?.controller !== controller) return;
			await mutate(state, async () => {
				if (state.pending?.controller !== controller) return;
				await writeSuggestion(opened, session.id, suggested);
				if (state.pending?.controller !== controller) await clearSuggestion(opened, session.id);
			});
			if (state.pending?.controller !== controller) return;
			state.pending = void 0;
			state.lastSuggestedTurn = turn;
		};
		/**
		* Report one failed generation or write.
		* @param error - the rejection reason.
		*/
		const reportFailure = (error) => {
			if (state.pending?.controller === controller) state.pending = void 0;
			if (controller.signal.aborted) return;
			/* v8 ignore next 2 -- non-Error rejections are wrapped by the LLM layer */
			const message = error instanceof Error ? error.message : String(error);
			ctx.logger.warn(`suggest-prompt: suggestion generation failed: ${message}`);
		};
		Promise.resolve().then(async () => {
			if (await alreadySuggested()) return;
			if (state.pending?.controller !== controller) return;
			await retirePrevious();
			if (state.pending?.controller !== controller) return;
			return await generateSuggestion(ctx, resolved, session, turn, transcriptStateOf(session), controller.signal);
		}).then((suggested) => persist(suggested), (error) => {
			reportFailure(error);
		}).catch((error) => {
			reportFailure(error);
		});
	};
	ctx.on("session/event", (session, event) => {
		if (event.type === "turn/start") {
			const state = states.get(session);
			state?.pending?.controller.abort();
			if (state !== void 0) state.pending = void 0;
		}
		if (event.type === "turn/end" && event.data.reason.kind === "completed") handleTurnEnd(session, event.data.turn);
	});
	ctx.effect(() => () => {
		disposed = true;
		for (const state of tracked) {
			state.pending?.controller.abort();
			state.pending = void 0;
		}
	});
	ctx.effect(() => ctx.connection.fetch.register({
		path: SUGGEST_ROUTE_PATH,
		methods: [SUGGEST_ROUTE_METHOD],
		requestBody: "buffered",
		fetch: async (request) => {
			const suggestion = await readForBrowserRequest(request);
			return Response.json({ suggestion });
		}
	}), "suggest-prompt: browser suggestion route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: SUGGEST_GENERATE_ROUTE_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: async (request) => {
			const reply = (status, code = 200, suggestion = null) => Response.json({
				suggestion,
				status
			}, { status: code });
			let body;
			try {
				body = await request.json();
			} catch {
				return reply("error", 400);
			}
			const id = sessionIdOf(body);
			if (id === void 0 || id.trim() !== id || id.length > 512 || /[\u0000-\u001f]/u.test(id)) return reply("error", 400);
			const session = ctx.sessions.get(id);
			if (session === void 0) return reply("error", 404);
			const state = stateOf(session);
			const lifecycle = lifecycleProjection.stateOf(session);
			if (disposed || state.pending !== void 0 || lifecycle.running) return reply("busy", 409);
			const transcript = transcriptStateOf(session);
			const turn = transcript.lastCompletedTurn;
			if (!lifecycle.completed || lifecycle.turn !== turn || turn < 1 || !transcript.entries.some((entry) => entry.turn === turn && entry.text.trim().length > 0)) return reply("no-context");
			const controller = new AbortController();
			state.pending = {
				turn,
				controller
			};
			const ownsFlight = () => !disposed && !controller.signal.aborted && state.pending?.controller === controller;
			try {
				const resolved = resolveSuggestPromptConfig(config);
				const opened = await domain();
				if (!ownsFlight()) return reply("busy", 409);
				if (state.lastSuggestedTurn < turn) {
					await mutate(state, async () => {
						if (state.pending?.controller === controller) await clearSuggestion(opened, session.id);
					});
					if (!ownsFlight()) return reply("busy", 409);
				}
				const result = await generateSuggestion(ctx, resolved, session, turn, transcript, controller.signal);
				if (!ownsFlight()) return reply("busy", 409);
				if (result === void 0) {
					state.lastSuggestedTurn = Math.max(state.lastSuggestedTurn, turn);
					return reply("empty");
				}
				await mutate(state, async () => {
					if (!ownsFlight()) return;
					await writeSuggestion(opened, session.id, result);
					if (!ownsFlight()) await clearSuggestion(opened, session.id);
				});
				if (!ownsFlight()) return reply("busy", 409);
				state.lastSuggestedTurn = Math.max(state.lastSuggestedTurn, turn);
				return reply("generated", 200, readSuggestion(opened, session.id) ?? null);
			} catch {
				return ownsFlight() ? reply("error", 502) : reply("busy", 409);
			} finally {
				if (state.pending?.controller === controller) state.pending = void 0;
			}
		}
	}), "suggest-prompt: manual generation route");
}
export { Config, SUGGEST_GENERATE_ROUTE_PATH, SUGGEST_PROMPT_NS, SUGGEST_ROUTE_METHOD, SUGGEST_ROUTE_PATH, apply, inject, name };

//# sourceMappingURL=index.js.map