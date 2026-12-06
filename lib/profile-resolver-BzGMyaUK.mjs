import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
//#region src/business-api.ts
const CODEX_UI_API_BASE = "/api/michengai/dsh-codex-ui";
/** 请求重启时携带一次性令牌的请求头（客户端与 Host 共用）。 */
const CODEX_UI_RESTART_HEADER = "x-dcu-restart-key";
const CODEX_UI_API_ENDPOINTS = Object.freeze({
	dependencies: `${CODEX_UI_API_BASE}/dependencies`,
	settingsSkin: `${CODEX_UI_API_BASE}/settings-skin`,
	composer: `${CODEX_UI_API_BASE}/composer`,
	composerModels: `${CODEX_UI_API_BASE}/composer/models`,
	composerPrediction: `${CODEX_UI_API_BASE}/composer/prediction`,
	composerPredictionStream: `${CODEX_UI_API_BASE}/composer/prediction/stream`,
	sidebar: `${CODEX_UI_API_BASE}/sidebar`,
	sections: `${CODEX_UI_API_BASE}/sections`,
	theme: `${CODEX_UI_API_BASE}/theme`,
	desktopMenu: `${CODEX_UI_API_BASE}/desktop-menu`
});
//#endregion
//#region src/profile-resolver.ts
/**
* 健壮解析当前 DSH 实例的 Profile 信息：
* 优先级：
* 1. Cordis 服务 profileContext（官方运行时注入，最权威）
* 2. 环境变量 DSH_PROFILE_DIR
* 3. 命令行参数 --profile <name>
* 4. 环境变量 DSH_PROFILE
* 5. 兜底默认值 'web'
*/
function resolveCurrentProfile(ctx, customHomeDir) {
	const homeDir = customHomeDir ?? process.env.DSH_HOME ?? join(homedir(), ".dsh");
	let profileName;
	let profileDir;
	try {
		const launched = ctx?.get?.("profileContext");
		if (typeof launched?.name === "string" && launched.name.trim()) profileName = launched.name.trim();
		if (typeof launched?.dir === "string" && isAbsolute(launched.dir)) profileDir = resolve(launched.dir);
	} catch {}
	if (!profileDir && process.env.DSH_PROFILE_DIR) try {
		profileDir = resolve(process.env.DSH_PROFILE_DIR);
		if (!profileName) profileName = basename(profileDir);
	} catch {}
	if (!profileName && typeof process !== "undefined" && Array.isArray(process.argv)) {
		const argv = process.argv;
		for (let i = 0; i < argv.length; i++) {
			const arg = argv[i];
			if (arg === "--profile" && argv[i + 1]) {
				profileName = argv[i + 1].trim();
				break;
			}
			if (typeof arg === "string" && arg.startsWith("--profile=")) {
				profileName = arg.slice(10).trim();
				break;
			}
		}
	}
	if (!profileName && process.env.DSH_PROFILE) profileName = process.env.DSH_PROFILE.trim();
	if (!profileName) profileName = "web";
	if (!profileDir) profileDir = join(homeDir, "profiles", profileName);
	return {
		profileName,
		profileDir,
		homeDir
	};
}
const EXTERNAL_PREDICTION_PLUGIN = "dsh-composer-predictions";
/**
* 检测当前 Profile 是否同时安装并启用了外部输入预测插件 `dsh-composer-predictions`。
* 只有该包存在于当前 Profile 清单（bundles 或 dependencies）且未被 `cordis.patch.yml` 停用时才返回包名。
*/
function detectExternalPredictionPlugin(homeDir, ctx) {
	try {
		const { profileDir } = resolveCurrentProfile(ctx, homeDir);
		const manifestPath = join(profileDir, "package.json");
		if (!existsSync(manifestPath)) return void 0;
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		const bundles = manifest.dsh?.profile?.bundles;
		let declared = false;
		if (Array.isArray(bundles)) declared = bundles.includes(EXTERNAL_PREDICTION_PLUGIN);
		else if (manifest.dependencies !== null && typeof manifest.dependencies === "object") declared = Object.hasOwn(manifest.dependencies, EXTERNAL_PREDICTION_PLUGIN);
		if (!declared) return void 0;
		if (isSubPluginDisabledOnDisk("composer-predictions", homeDir, ctx)) return void 0;
		return EXTERNAL_PREDICTION_PLUGIN;
	} catch {
		return;
	}
}
function readDisabledFlagFromPatchFile(patchPath, id) {
	if (!existsSync(patchPath)) return void 0;
	const itemBlocks = readFileSync(patchPath, "utf8").split(/(?:\r?\n)(?=-\s+|\s+-\s+(?:id|disabled|name|config):)/);
	const idRegex = new RegExp(`(?:^|\\s)id:\\s*['"]?${id}['"]?(?:\\s|$)`, "m");
	for (let i = itemBlocks.length - 1; i >= 0; i--) {
		const block = itemBlocks[i];
		if (!idRegex.test(block)) continue;
		if (/(?:^|\s)disabled:\s*true(?:\s|$)/m.test(block)) return true;
		if (/(?:^|\s)disabled:\s*false(?:\s|$)/m.test(block)) return false;
	}
}
function collectPatchPaths(homeDir, profileDir, ctx) {
	let launched;
	try {
		launched = ctx?.get?.("profileContext");
	} catch {
		launched = void 0;
	}
	const paths = [];
	const profilePatchPath = typeof launched?.patchPath === "string" && launched.patchPath.trim() ? resolve(launched.patchPath.trim()) : join(profileDir, "cordis.patch.yml");
	paths.push(profilePatchPath);
	const explicitOrRuntimeHome = typeof homeDir === "string" && homeDir.trim() ? resolve(homeDir.trim()) : typeof launched?.home === "string" && isAbsolute(launched.home) ? resolve(launched.home) : !launched ? resolveCurrentProfile(void 0).homeDir : void 0;
	if (explicitOrRuntimeHome) paths.push(join(explicitOrRuntimeHome, "cordis.patch.yml"));
	if (Array.isArray(launched?.overlayPaths)) {
		for (const entry of launched.overlayPaths) if (typeof entry === "string" && entry.trim()) paths.push(resolve(entry.trim()));
	}
	return Array.from(new Set(paths));
}
/**
* 严格基于当前 Profile（及其所属 home 级与 CLI `--patch` 叠加层）检查 cordis.patch.yml 中是否显式配置了 disabled: true。
* 杜绝跨 Profile 串读（绝不扫描非当前 Profile 的目录）。
*/
function isSubPluginDisabledOnDisk(id, homeDir, ctx) {
	try {
		const { profileDir } = resolveCurrentProfile(ctx, homeDir);
		const patchPaths = collectPatchPaths(homeDir, profileDir, ctx);
		let disabled = false;
		for (const patchPath of patchPaths) {
			const flag = readDisabledFlagFromPatchFile(patchPath, id);
			if (flag !== void 0) disabled = flag;
		}
		return disabled;
	} catch {}
	return false;
}
//#endregion
export { CODEX_UI_RESTART_HEADER as a, CODEX_UI_API_ENDPOINTS as i, isSubPluginDisabledOnDisk as n, resolveCurrentProfile as r, detectExternalPredictionPlugin as t };
