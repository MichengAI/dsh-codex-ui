import { i as CODEX_UI_API_ENDPOINTS, n as isSubPluginDisabledOnDisk, r as resolveCurrentProfile } from "./profile-resolver-BzGMyaUK.mjs";
import { n as hostServices, t as captureScopedConnection } from "./host-services-k-J3TuxA.mjs";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
//#region src/npm-downloads.ts
/** 关于页使用的 npm 累计下载量；历史不完整时返回 undefined，不把局部统计当总量。 */
const cache = /* @__PURE__ */ new Map();
const pending = /* @__PURE__ */ new Map();
const QUERY_LIMIT = 4;
let activeQueries = 0;
const queryWaiters = [];
function acquireQuery() {
	if (activeQueries < QUERY_LIMIT) {
		activeQueries += 1;
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		queryWaiters.push(resolve);
	});
}
function releaseQuery() {
	const next = queryWaiters.shift();
	if (next !== void 0) next();
	else activeQueries -= 1;
}
function npmTotalDownloads(packageName) {
	const hit = cache.get(packageName);
	if (hit !== void 0 && hit.expires > Date.now()) return Promise.resolve(hit.value);
	const active = pending.get(packageName);
	if (active !== void 0) return active;
	const request = (async () => {
		await acquireQuery();
		try {
			return await query(packageName);
		} finally {
			releaseQuery();
		}
	})().then((value) => {
		cache.set(packageName, {
			value,
			expires: Date.now() + (value === void 0 ? 3e5 : 216e5)
		});
		return value;
	}).finally(() => {
		pending.delete(packageName);
	});
	pending.set(packageName, request);
	return request;
}
async function query(packageName) {
	try {
		const encoded = encodeURIComponent(packageName);
		const metadata = await fetch(`https://registry.npmjs.org/${encoded}`, { signal: AbortSignal.timeout(5e3) });
		if (!metadata.ok) return void 0;
		const created = (await metadata.json())?.time?.created;
		if (typeof created !== "string") return void 0;
		const createdAt = Date.parse(created);
		if (!Number.isFinite(createdAt) || createdAt < Date.parse("2015-01-10T00:00:00Z") || createdAt > Date.now()) return void 0;
		const day = 864e5;
		const start = Math.floor(createdAt / day) * day;
		const end = Math.floor(Date.now() / day) * day - day;
		if (start > end) return 0;
		const ranges = [];
		for (let from = start; from <= end; from += 365 * day) ranges.push({
			start: new Date(from).toISOString().slice(0, 10),
			end: new Date(Math.min(from + 364 * day, end)).toISOString().slice(0, 10)
		});
		const values = await Promise.all(ranges.map(async (range) => {
			const response = await fetch(`https://api.npmjs.org/downloads/point/${range.start}:${range.end}/${encoded}`, { signal: AbortSignal.timeout(5e3) });
			if (!response.ok) return void 0;
			const data = await response.json();
			if (data === null || typeof data !== "object") return void 0;
			const { package: name, downloads, start, end } = data;
			return name === packageName && start === range.start && end === range.end && typeof downloads === "number" && Number.isSafeInteger(downloads) && downloads >= 0 ? downloads : void 0;
		}));
		if (values.some((value) => value === void 0)) return void 0;
		const total = values.reduce((sum, value) => sum + value, 0);
		return Number.isSafeInteger(total) ? total : void 0;
	} catch {
		return;
	}
}
const SUITE_MEMBER_PACKAGES = [
	"@michengai/dsh-archive-manager",
	"@michengai/dsh-codex-ui",
	"@michengai/dsh-skills-manager",
	"@michengai/dsh-agency-agents",
	"@michengai/dsh-im-connect",
	"@michengai/dsh-automation"
];
const MANAGED_DEPENDENCIES = [
	{
		id: "ui",
		packageName: "@michengai/dsh-codex-ui"
	},
	{
		id: "experts",
		packageName: "@michengai/dsh-agency-agents"
	},
	{
		id: "skills",
		packageName: "@michengai/dsh-skills-manager"
	},
	{
		id: "archive",
		packageName: "@michengai/dsh-archive-manager"
	},
	{
		id: "im",
		packageName: "@michengai/dsh-im-connect"
	},
	{
		id: "schedule",
		packageName: "@michengai/dsh-automation"
	},
	{
		id: "btw",
		packageName: "@michengai/dsh-btw"
	},
	{
		id: "simplify",
		packageName: "@michengai/dsh-simplify"
	},
	{
		id: "pua",
		packageName: "@michengai/dsh-pua"
	},
	{
		id: "review",
		packageName: "@michengai/dsh-code-review"
	},
	{
		id: "pet",
		packageName: "@michengai/dsh-codex-pet"
	},
	{
		id: "market",
		packageName: "dshmarket"
	}
];
function managedDependency(id) {
	return MANAGED_DEPENDENCIES.find((dependency) => dependency.id === id);
}
//#endregion
//#region src/dependency-manager.ts
function optionalService(ctx, name) {
	if (ctx === void 0) return void 0;
	return typeof ctx.get === "function" ? ctx.get(name) : ctx[name];
}
function validProfileName(value) {
	return typeof value === "string" && value !== "" && value !== "." && value !== ".." && value !== "node_modules" && !value.includes("/") && !value.includes("\\") && !/[\0-\x1f\x7f]/.test(value);
}
function profileNameFromArgv(argv) {
	for (let index = 2; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--profile") return argv[index + 1];
		if (argument?.startsWith("--profile=")) return argument.slice(10);
	}
	return argv[2] === "web" ? "web" : void 0;
}
function detectHostRuntimeRoot(env) {
	if (typeof env.DSH_RUNTIME_DIR === "string" && isAbsolute(env.DSH_RUNTIME_DIR)) return resolve(env.DSH_RUNTIME_DIR);
}
/**
* 运行时解析：优先通过宿主官方 profileContext 服务提取当前 Profile，
* 不再自建 CLI 探测与包管理 spawn。
*/
function resolveDependencyRuntime(ctx, options = {}) {
	const env = options.env ?? process.env;
	const argv = options.argv ?? process.argv;
	const home = options.homeDir ?? homedir();
	const profileContext = optionalService(ctx, "profileContext");
	const pluginManager = optionalService(ctx, "pluginManager");
	if (profileContext !== void 0) {
		if (typeof profileContext.dir !== "string" || !isAbsolute(profileContext.dir)) throw new Error("DSH 当前 Profile 路径无效，请重启 DSH 后重试。");
		const profileDir = resolve(profileContext.dir);
		const profileName = validProfileName(profileContext.name) ? profileContext.name : validProfileName(basename(profileDir)) ? basename(profileDir) : "web";
		const detectedRoot = detectHostRuntimeRoot(env);
		return {
			environmentKind: profileName === "desktop" ? "desktop" : "cli",
			profileName,
			profileDir,
			runtimeRoots: detectedRoot !== void 0 ? [detectedRoot] : [],
			...pluginManager === void 0 ? {} : { pluginManager }
		};
	}
	const profiles = optionalService(ctx, "desktopProfiles");
	if (profiles !== void 0) {
		const current = profiles.current;
		if (!validProfileName(current?.name) || typeof current.dir !== "string" || !isAbsolute(current.dir)) throw new Error("DSH Desktop 当前 Profile 信息无效，请重启 Desktop 后重试。");
		const profileDir = resolve(current.dir);
		const detectedRoot = detectHostRuntimeRoot(env);
		const runtimeRoots = detectedRoot !== void 0 ? [detectedRoot] : [];
		return {
			environmentKind: "desktop",
			profileName: current.name,
			profileDir,
			runtimeRoots,
			...pluginManager === void 0 ? {} : { pluginManager }
		};
	}
	const profileDir = resolve(env.DSH_PROFILE_DIR ?? resolve(home, ".dsh", "profiles", "web"));
	const selected = profileNameFromArgv(argv);
	const profileName = validProfileName(selected) ? selected : validProfileName(basename(profileDir)) ? basename(profileDir) : "web";
	const detectedRoot = detectHostRuntimeRoot(env);
	return {
		environmentKind: "cli",
		profileName,
		profileDir,
		runtimeRoots: detectedRoot !== void 0 ? [detectedRoot] : [],
		...pluginManager === void 0 ? {} : { pluginManager }
	};
}
function profileDirectory(runtime) {
	return runtime.profileDir;
}
/** 卸载后残留的 node_modules 在 bundles 清除后不得继续标为已安装。 */
function isManagedPackageInstalled(input) {
	return input.declared && input.installedVersion !== void 0;
}
/** 旧 Suite 对其六个成员拥有声明权；迁移成直接依赖前也应显示真实安装版本。 */
function isManagedPackageDeclared(packageName, declared) {
	return declared.includes(packageName) || declared.includes("@michengai/dsh-codex-suite") && SUITE_MEMBER_PACKAGES.includes(packageName);
}
/** 更新旧 Suite 中任一成员时，必须一次提升全部成员，避免移除 Suite 后只剩一个插件。 */
function directPackagesForInstall(requested, declared) {
	const migrateSuite = declared.includes("@michengai/dsh-codex-suite") && requested.some((packageName) => SUITE_MEMBER_PACKAGES.includes(packageName));
	return [...new Set(migrateSuite ? [...SUITE_MEMBER_PACKAGES, ...requested] : requested)];
}
function parseSemver(version) {
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim());
	if (!match) return void 0;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ?? ""
	};
}
function comparePrerelease(a, b) {
	if (a === "" && b === "") return 0;
	if (a === "") return 1;
	if (b === "") return -1;
	const partsA = a.split(".");
	const partsB = b.split(".");
	const len = Math.max(partsA.length, partsB.length);
	for (let i = 0; i < len; i += 1) {
		const itemA = partsA[i];
		const itemB = partsB[i];
		if (itemA === void 0) return -1;
		if (itemB === void 0) return 1;
		const isNumA = /^\d+$/.test(itemA);
		const isNumB = /^\d+$/.test(itemB);
		if (isNumA && isNumB) {
			const numA = Number(itemA);
			const numB = Number(itemB);
			if (numA !== numB) return numA > numB ? 1 : -1;
			continue;
		}
		if (isNumA && !isNumB) return -1;
		if (!isNumA && isNumB) return 1;
		if (itemA !== itemB) return itemA > itemB ? 1 : -1;
	}
	return 0;
}
function newerVersion(installed, latest) {
	const parsedInstalled = parseSemver(installed);
	const parsedLatest = parseSemver(latest);
	if (!parsedInstalled || !parsedLatest) return false;
	if (parsedLatest.major !== parsedInstalled.major) return parsedLatest.major > parsedInstalled.major;
	if (parsedLatest.minor !== parsedInstalled.minor) return parsedLatest.minor > parsedInstalled.minor;
	if (parsedLatest.patch !== parsedInstalled.patch) return parsedLatest.patch > parsedInstalled.patch;
	return comparePrerelease(parsedLatest.prerelease, parsedInstalled.prerelease) > 0;
}
async function npmLatestVersion(packageName) {
	const url = `https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`;
	try {
		const response = await fetch(url, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(5e3)
		});
		if (!response.ok) return void 0;
		const data = await response.json();
		return typeof data.version === "string" && data.version !== "" ? data.version : void 0;
	} catch {
		return;
	}
}
async function profileBundleNames(runtime) {
	const directory = profileDirectory(runtime);
	const manifestPath = join(directory, "package.json");
	if (!existsSync(manifestPath)) return [];
	try {
		const bundles = JSON.parse(await readFile(manifestPath, "utf8")).dsh?.profile?.bundles;
		return Array.isArray(bundles) && bundles.every((b) => typeof b === "string") ? bundles : [];
	} catch {
		return [];
	}
}
async function declaredPluginNames(runtime) {
	const bundles = await profileBundleNames(runtime);
	const directory = profileDirectory(runtime);
	const manifestPath = join(directory, "package.json");
	if (!existsSync(manifestPath)) return bundles;
	try {
		const deps = JSON.parse(await readFile(manifestPath, "utf8")).dependencies;
		const names = deps !== null && typeof deps === "object" ? Object.keys(deps) : [];
		return [.../* @__PURE__ */ new Set([...bundles, ...names])];
	} catch {
		return bundles;
	}
}
async function installedPackageVersion(packageName, runtime) {
	const directory = profileDirectory(runtime);
	const candidate = join(directory, "node_modules", ...packageName.split("/"), "package.json");
	if (existsSync(candidate)) try {
		const manifest = JSON.parse(await readFile(candidate, "utf8"));
		if (typeof manifest.version === "string" && manifest.version !== "") return manifest.version;
	} catch {}
}
async function dependencyStatuses(runtime = resolveDependencyRuntime()) {
	const bundles = await profileBundleNames(runtime);
	return Promise.all(MANAGED_DEPENDENCIES.map(async (item) => {
		const [installedVersion, latestVersion, totalDownloads] = await Promise.all([
			installedPackageVersion(item.packageName, runtime),
			npmLatestVersion(item.packageName),
			npmTotalDownloads(item.packageName)
		]);
		const installed = isManagedPackageInstalled({
			installedVersion,
			declared: isManagedPackageDeclared(item.packageName, bundles)
		});
		const updateAvailable = installed && installedVersion !== void 0 && latestVersion !== void 0 ? newerVersion(installedVersion, latestVersion) : false;
		return {
			id: item.id,
			packageName: item.packageName,
			installed,
			version: installed ? installedVersion : void 0,
			latestVersion,
			totalDownloads,
			updateAvailable
		};
	}));
}
const progressState = {
	active: false,
	target: "",
	startedAt: 0,
	seconds: 0,
	lastLine: "",
	phase: null,
	done: 0,
	total: null,
	percent: null,
	currentPackage: null
};
function beginInstallProgress(target) {
	progressState.active = true;
	progressState.target = target;
	progressState.startedAt = Date.now();
	progressState.seconds = 0;
	progressState.lastLine = "";
	progressState.phase = "resolving";
	progressState.done = 0;
	progressState.total = null;
	progressState.percent = null;
	progressState.currentPackage = null;
}
function endInstallProgress() {
	progressState.active = false;
}
function installProgressSnapshot() {
	return {
		active: progressState.active,
		target: progressState.target,
		seconds: progressState.active && progressState.startedAt > 0 ? Math.max(0, Math.round((Date.now() - progressState.startedAt) / 1e3)) : 0,
		lastLine: progressState.lastLine,
		phase: progressState.phase,
		done: progressState.done,
		total: progressState.total,
		percent: progressState.percent,
		currentPackage: progressState.currentPackage
	};
}
/** 接收宿主官方 plugin-manager/install-state 广播事件，对齐官方安装进度阶段。 */
function noteHostInstallState(event) {
	if (event === null || typeof event !== "object") return;
	const data = event;
	if (typeof data.phase === "string") {
		if (data.phase === "resolving" || data.phase === "downloading" || data.phase === "linking" || data.phase === "building") progressState.phase = data.phase;
	}
}
function noteInstallOutput(chunk) {
	if (chunk === "") return;
	const trimmed = chunk.trim();
	if (trimmed !== "") progressState.lastLine = trimmed.slice(0, 200);
}
let installing = false;
async function installDependency(id, runtime = resolveDependencyRuntime()) {
	if (installing) throw new Error("已有依赖安装正在进行，请等待完成后再试。");
	installing = true;
	try {
		return await installDependenciesLocked([id], runtime);
	} finally {
		installing = false;
	}
}
/** 顶部批量操作同时安装缺失插件并更新落后版本。 */
function updatableDependencyIds(statuses) {
	return statuses.filter((status) => !status.installed || status.updateAvailable).map((status) => status.id);
}
async function updateAllDependencies(runtime = resolveDependencyRuntime()) {
	if (installing) throw new Error("已有依赖安装正在进行，请等待完成后再试。");
	installing = true;
	try {
		const current = await dependencyStatuses(runtime);
		const ids = updatableDependencyIds(current);
		if (ids.length === 0) return {
			dependencies: current,
			application: "applied",
			updatedCount: 0,
			results: []
		};
		return await installDependenciesLocked(ids, runtime);
	} finally {
		installing = false;
	}
}
async function installDependenciesLocked(ids, runtime) {
	if (typeof runtime.pluginManager?.installBundle !== "function") throw new Error("DSH 宿主插件管理服务尚未就绪，请重启 DSH 后重试。");
	const dependencies = [...new Set(ids)].map((id) => {
		const dependency = managedDependency(id);
		if (dependency === void 0) throw new Error("不支持安装该依赖。");
		return dependency;
	});
	const declared = await declaredPluginNames(runtime);
	if (declared.includes("@michengai/dsh-codex-suite") && dependencies.some((dependency) => SUITE_MEMBER_PACKAGES.includes(dependency.packageName))) throw new Error("旧套件成员暂不支持自动迁移，请通过宿主插件管理器处理。");
	const requestedTargets = await Promise.all(dependencies.map(async (dependency) => {
		const latestVersion = await npmLatestVersion(dependency.packageName);
		if (latestVersion === void 0) throw new Error("无法获取 npm 最新版本，请检查网络或 npm registry 后重试。");
		return {
			packageName: dependency.packageName,
			version: latestVersion
		};
	}));
	const requestedVersions = new Map(requestedTargets.map((target) => [target.packageName, target.version]));
	const targetPackages = directPackagesForInstall(requestedTargets.map((target) => target.packageName), declared);
	const targets = await Promise.all(targetPackages.map(async (packageName) => {
		const requestedVersion = requestedVersions.get(packageName);
		if (requestedVersion !== void 0) return {
			packageName,
			version: requestedVersion
		};
		const version = await installedPackageVersion(packageName, runtime) ?? await npmLatestVersion(packageName);
		if (version === void 0) throw new Error("无法读取成员版本，请检查 npm 安装后重试。");
		return {
			packageName,
			version
		};
	}));
	beginInstallProgress(targets.map((target) => `${target.packageName}@${target.version}`).join(", "));
	const results = [];
	try {
		for (const target of targets) {
			noteInstallOutput(`dsh: delegating ${target.packageName}@${target.version} to host pluginManager`);
			let raw;
			let restore;
			try {
				if (await installedPackageVersion(target.packageName, runtime) !== void 0 && declared.includes(target.packageName) && typeof runtime.pluginManager.updateBundle === "function") {
					const update = await runtime.pluginManager.updateBundle(target.packageName, target.version);
					raw = update !== null && typeof update === "object" ? update.result : void 0;
					restore = update !== null && typeof update === "object" ? update.restore : void 0;
				} else raw = await runtime.pluginManager.installBundle(`${target.packageName}@${target.version}`);
			} catch (caught) {
				results.push({
					packageName: target.packageName,
					application: "failed",
					changed: null,
					error: { message: caught instanceof Error ? caught.message : String(caught) }
				});
				break;
			}
			const change = raw !== null && typeof raw === "object" ? raw : void 0;
			const valid = change && typeof change.changed === "boolean" && [
				"applied",
				"restart-required",
				"overridden",
				"failed",
				"cancelled"
			].includes(String(change.application));
			const application = valid ? change.application : "failed";
			const restored = restore !== null && typeof restore === "object" ? restore : void 0;
			const validRestore = restored && typeof restored.changed === "boolean" && [
				"applied",
				"restart-required",
				"overridden",
				"failed",
				"cancelled"
			].includes(String(restored.application));
			let errorInfo;
			if (change !== void 0) {
				const errObj = change.error && typeof change.error === "object" ? change.error : void 0;
				const pkgResult = change.packageResult && typeof change.packageResult === "object" ? change.packageResult : void 0;
				const code = typeof errObj?.code === "string" ? errObj.code : typeof change.code === "string" ? change.code : void 0;
				const diagnostic = typeof errObj?.diagnostic === "string" ? errObj.diagnostic : typeof change.diagnostic === "string" ? change.diagnostic : void 0;
				const message = typeof errObj?.message === "string" ? errObj.message : typeof change.error === "string" ? change.error : void 0;
				const kind = typeof pkgResult?.kind === "string" ? pkgResult.kind : void 0;
				if (code !== void 0 || diagnostic !== void 0 || message !== void 0 || kind !== void 0) errorInfo = {
					...code !== void 0 ? { code } : {},
					...diagnostic !== void 0 ? { diagnostic } : {},
					...message !== void 0 ? { message } : {},
					...kind !== void 0 ? { kind } : {}
				};
			}
			results.push({
				packageName: target.packageName,
				application,
				changed: valid ? change.changed : null,
				...validRestore ? { restore: {
					application: restored.application,
					changed: restored.changed
				} } : {},
				...application === "restart-required" && typeof change?.restartReason === "string" && [
					"no-hmr",
					"package-moved",
					"host-module",
					"unmanaged-plugin",
					"module-comparison"
				].includes(change.restartReason) ? { restartReason: change.restartReason } : {},
				...errorInfo !== void 0 ? { error: errorInfo } : {}
			});
			if (application === "failed" || application === "cancelled") break;
		}
		const application = results.find((r) => r.application === "failed" || r.application === "cancelled")?.application ?? (results.some((r) => r.application === "overridden") ? "overridden" : results.some((r) => r.application === "restart-required") ? "restart-required" : "applied");
		return {
			dependencies: await dependencyStatuses(runtime),
			application,
			updatedCount: results.filter((r) => r.changed && r.application !== "failed" && r.application !== "cancelled").length,
			results
		};
	} finally {
		endInstallProgress();
	}
}
//#endregion
//#region src/independent-chats/shared.mjs
/** Shared by the owner-only Host route and the Codex UI settings card. */
const ENDPOINT = "/api/michengai/dsh-codex-ui/independent-chats";
const bad = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/iu;
const uuid = (s) => typeof s === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s);
var UserError = class extends Error {};
function validLeaf(name) {
	return typeof name === "string" && name.length > 0 && name.trim() === name && name !== "." && name !== ".." && !name.endsWith(".") && !bad.test(name) && !reserved.test(name) && !name.includes("�");
}
function validateSettings(input) {
	if (!input || typeof input.parentDir !== "string" || !input.parentDir.trim() || /[\x00-\x1f]/.test(input.parentDir) || input.parentDir.length > 2048) throw new UserError("请填写父文件夹的完整路径。");
	if (typeof input.dateFolders !== "boolean" || typeof input.precreate !== "boolean" || !Array.isArray(input.children) || input.children.length > 24) throw new UserError("目录设置格式不正确，最多可设置 24 个子目录。");
	const names = /* @__PURE__ */ new Set();
	const children = input.children.map((value) => {
		const name = typeof value === "string" ? value.normalize("NFC").trim() : "";
		if (!validLeaf(name) || name.length > 64 || name.startsWith("..")) throw new UserError("每个子目录须使用单个有效文件夹名，最多 64 个字符，不能包含路径。");
		const key = name.toUpperCase();
		if (names.has(key)) throw new UserError("子目录名称不能重复。");
		names.add(key);
		return name;
	});
	if (input.precreate && !children.length) throw new UserError("请填写至少一个子目录，或关闭预建子目录。");
	return {
		parentDir: input.parentDir.trim(),
		dateFolders: input.dateFolders,
		precreate: input.precreate,
		children
	};
}
function dateName(now) {
	return [
		now.getFullYear(),
		String(now.getMonth() + 1).padStart(2, "0"),
		String(now.getDate()).padStart(2, "0")
	].join("-");
}
function sameDir(a, b) {
	if (!a || !b) return false;
	const tidy = (v) => /^[a-z]:[\\/]|^\\\\/i.test(v) ? v.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() : v.replace(/\/+$/, "");
	return tidy(a) === tidy(b);
}
//#endregion
//#region src/independent-chats/host.mjs
const RESPONSE_HEADERS = { "cache-control": "no-store" };
const PREFIX = "session-dcu-";
async function readJson(path, fallback) {
	let raw;
	try {
		raw = await readFile(path, "utf8");
	} catch (e) {
		if (e.code === "ENOENT") return fallback;
		throw e;
	}
	try {
		return JSON.parse(raw);
	} catch {
		throw new UserError("独立会话数据无法读取，已保留原文件。请检查 " + basename(path));
	}
}
async function writeJson(path, value) {
	await mkdir(dirname(path), {
		recursive: true,
		mode: 448
	});
	const tmp = path + "." + randomUUID() + ".tmp";
	await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", {
		flag: "wx",
		mode: 384,
		flush: true
	});
	try {
		await rename(tmp, path);
	} catch (err) {
		await unlink(tmp).catch(() => {});
		throw err;
	}
}
function checkedSettings(input) {
	const value = validateSettings(input);
	const path = value.parentDir;
	if (!isAbsolute(path) || process.platform === "win32" && (!/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(path) || /^\\\\[?.]\\/.test(path) || /[<>"|?*]|:(?!$)/.test(path.slice(2)) || path.slice(2).includes(":"))) throw new UserError("父文件夹必须是完整的绝对路径。");
	return {
		...value,
		parentDir: resolve(path)
	};
}
async function initialSettings(profileDir, home = homedir()) {
	const defaults = {
		parentDir: join(home, "Documents", "deepseek-harness", "Chats"),
		dateFolders: true,
		precreate: true,
		children: ["work", "outputs"]
	};
	try {
		const item = (await readFile(join(profileDir, "cordis.patch.yml"), "utf8")).split(/(?=^-\s+)/m).find((s) => /^-\s+id:\s*['"]?chatfolders-chat['"]?\s*$/m.test(s));
		if (!item) return defaults;
		const raw = item.match(/^\s*parentDir:\s*([^\r\n]+)$/m)?.[1].trim();
		const parentDir = raw?.startsWith("\"") ? JSON.parse(raw) : raw?.replace(/^'(.*)'$/, "$1");
		const date = item.match(/^\s*dateFolders:\s*(true|false)\s*$/m)?.[1];
		return checkedSettings({
			...defaults,
			parentDir: parentDir || defaults.parentDir,
			dateFolders: date !== "false"
		});
	} catch {
		return defaults;
	}
}
async function localDirectory(path) {
	const info = await lstat(path);
	if (!info.isDirectory() || info.isSymbolicLink() || !sameDir(path, await realpath(path))) throw new UserError("目录发生变化或指向其他位置，已停止创建。请检查目标文件夹。");
}
function below(root, name) {
	const dest = join(root, name);
	if (relative(root, dest) !== name || name.includes(sep) || dirname(dest) !== root) throw new UserError("文件夹名称无效。");
	return dest;
}
async function ensureFolder(path) {
	try {
		await mkdir(path, { mode: 448 });
	} catch (e) {
		if (e.code !== "EEXIST") throw e;
	}
	await localDirectory(path);
}
async function futurePath(path) {
	const parts = [];
	for (let cursor = path;; cursor = dirname(cursor)) try {
		const info = await lstat(cursor);
		if (!info.isDirectory() && !info.isSymbolicLink()) throw new UserError("路径已被文件占用。");
		const resolved = await realpath(cursor);
		await localDirectory(resolved);
		return join(resolved, ...parts);
	} catch (error) {
		if (error.code !== "ENOENT" || dirname(cursor) === cursor) throw error;
		parts.unshift(basename(cursor));
	}
}
async function absent(path) {
	try {
		await lstat(path);
		return false;
	} catch (error) {
		if (error.code === "ENOENT") return true;
		throw error;
	}
}
async function plan(layout, at) {
	const parent = await futurePath(layout.parentDir);
	const day = layout.dateFolders ? dateName(at) : null;
	const base = day ? below(parent, day) : parent;
	if (!sameDir(await futurePath(base), base)) throw new UserError("日期目录指向了其他位置。");
	return {
		parent,
		day,
		children: layout.precreate ? layout.children : []
	};
}
async function createBlank(ctx, record) {
	const helper = ctx.sessionController.agents;
	const { agentPreset, setup } = await helper.composeAgent(void 0);
	const { agent } = await ctx.agents.create({
		sessionId: record.sessionId,
		agentOptions: helper.agentOptions(),
		meta: {
			cwd: record.cwd,
			...agentPreset === void 0 ? {} : { agentPreset }
		},
		setup
	});
	if (agent.id !== record.sessionId || !sameDir(agent.session.header.cwd, record.cwd)) throw new UserError("DSH 未能绑定独立会话。");
}
function validateReservation(row) {
	const { parent, day, name, cwd, sessionId, children } = row;
	if (!sessionId.startsWith(PREFIX) || !uuid(sessionId.slice(12)) || name !== "chat-" + sessionId.slice(12, 24).replace("-", "") || !(day === null || /^\d{4}-\d{2}-\d{2}$/.test(day))) throw new UserError("独立会话目录记录无效。");
	const root = checkedSettings({
		parentDir: parent,
		dateFolders: !!day,
		precreate: false,
		children
	}).parentDir;
	const base = day ? below(root, day) : root;
	if (!sameDir(cwd, below(base, name))) throw new UserError("会话目录记录不一致。");
	return base;
}
const publicRow = ({ sessionId, cwd, name, fallback, createdAt, submitted, deferred }) => ({
	sessionId,
	cwd,
	name,
	fallback,
	createdAt,
	...submitted === true ? { submitted: true } : {},
	...deferred === true ? { deferred: true } : {}
});
const ensureIndex = (value) => {
	if (!Array.isArray(value) || value.some((r) => !r || !uuid(r.requestId) || typeof r.sessionId !== "string" || !r.sessionId || typeof r.cwd !== "string" || !isAbsolute(r.cwd) || !Array.isArray(r.children) || typeof r.ready !== "boolean")) throw new UserError("会话索引格式错误。为保留原文件，已停止写入。");
	return value;
};
function makeService({ ctx, profileDir, now = () => /* @__PURE__ */ new Date(), home }) {
	const data = join(profileDir, "plugin-data", "michengai.dsh-codex-ui", "independent-chats");
	const configPath = join(data, "settings.json");
	const indexPath = join(data, "sessions.json");
	const lifetime = new AbortController();
	const prepared = /* @__PURE__ */ new Set();
	const reading = new AsyncLocalStorage();
	const awaiting = /* @__PURE__ */ new Set();
	const confirmed = /* @__PURE__ */ new Set();
	let tail = Promise.resolve();
	const serial = (job) => {
		const done = tail.then(job);
		tail = done.catch(() => {});
		return done;
	};
	const settings = async () => checkedSettings(await readJson(configPath, null) ?? await initialSettings(profileDir, home));
	const records = async () => ensureIndex(await readJson(indexPath, []));
	function markSubmitted(sessionId) {
		if (!awaiting.delete(sessionId)) return;
		confirmed.add(sessionId);
		serial(async () => {
			const all = await records();
			const row = all.find((r) => r.ready && r.sessionId === sessionId);
			if (row && !row.submitted) {
				row.submitted = true;
				await writeJson(indexPath, all);
			}
		}).catch(() => ctx.logger?.warn?.("independent chats: failed to persist first message confirmation"));
	}
	async function reconcile(row) {
		if (row.submitted || confirmed.has(row.sessionId)) return {
			...publicRow(row),
			submitted: true
		};
		if (awaiting.has(row.sessionId) || !ctx.sessionQuery?.readSession) return publicRow(row);
		awaiting.add(row.sessionId);
		try {
			const snapshot = await ctx.sessionQuery.readSession(row.sessionId);
			if (sameDir(snapshot.session.cwd, row.cwd) && snapshot.events.some((e) => e.type === "user/message" && e.data?.source?.kind === "user")) markSubmitted(row.sessionId);
		} catch {}
		return confirmed.has(row.sessionId) ? {
			...publicRow(row),
			submitted: true
		} : publicRow(row);
	}
	const state = async () => {
		const [config, rows] = await Promise.all([settings(), records()]);
		const sessions = [];
		for (const row of rows) if (row.ready) sessions.push(await reconcile(row));
		return {
			config,
			sessions
		};
	};
	async function save(config) {
		const normalized = checkedSettings(config);
		const existing = await stat(normalized.parentDir).catch((err) => {
			if (err.code !== "ENOENT") throw err;
		});
		if (existing && !existing.isDirectory()) throw new UserError("父路径已被文件占用，请选择一个文件夹。");
		await writeJson(configPath, normalized);
		return normalized;
	}
	async function draft({ requestId }, signal) {
		if (!uuid(requestId)) throw new UserError("无效的会话请求。");
		return serial(async () => {
			signal.throwIfAborted();
			const all = await records();
			const known = all.find((r) => r.requestId === requestId);
			if (known?.ready) return publicRow(known);
			const at = now(), layout = await plan(await settings(), at);
			for (const row of all.toReversed()) {
				if (!row.deferred || row.submitted || row.allocated || confirmed.has(row.sessionId) || row.day !== layout.day || !sameDir(row.parent, layout.parent) || JSON.stringify(row.children) !== JSON.stringify(layout.children)) continue;
				validateReservation(row);
				const snapshot = await ctx.sessionQuery.readSession(row.sessionId).catch(() => null);
				if (!snapshot || !sameDir(snapshot.session.cwd, row.cwd) || snapshot.events.some((e) => e.type === "turn/start" || e.type === "user/message")) continue;
				if (ctx.workspaceRegistry?.archivedSessionIds?.includes(row.sessionId) || ctx.workspaceRegistry?.list?.().some((w) => w.sessionIds.includes(row.sessionId)) || !await absent(row.cwd)) continue;
				if (!row.ready) {
					row.ready = true;
					await writeJson(indexPath, all);
				}
				awaiting.add(row.sessionId);
				return publicRow(row);
			}
			const id = randomUUID();
			const name = "chat-" + id.slice(0, 12).replace("-", "");
			const cwd = below(layout.day ? below(layout.parent, layout.day) : layout.parent, name);
			const row = {
				...layout,
				requestId,
				sessionId: PREFIX + id,
				cwd,
				name,
				ready: false,
				deferred: true,
				createdAt: at.toISOString()
			};
			signal.throwIfAborted();
			all.push(row);
			await writeJson(indexPath, all);
			await createBlank(ctx, row);
			row.ready = true;
			awaiting.add(row.sessionId);
			await writeJson(indexPath, all);
			return publicRow(row);
		});
	}
	async function prepare(sessionId) {
		if (!sessionId.startsWith(PREFIX) || prepared.has(sessionId)) return;
		return serial(async () => {
			if (prepared.has(sessionId)) return;
			const all = await records();
			const row = all.find((r) => r.sessionId === sessionId && r.ready);
			if (!row) throw new UserError("未找到对应的独立会话记录。");
			if (row.deferred) {
				const base = validateReservation(row);
				if (!sameDir(ctx.agents.get(sessionId)?.session.header.cwd ?? (await ctx.sessionQuery.readSession(sessionId)).session.cwd, row.cwd) || !sameDir(await futurePath(base), base)) throw new UserError("工作目录已改变，已停止发送。");
				await mkdir(row.parent, {
					recursive: true,
					mode: 448
				});
				await localDirectory(row.parent);
				if (row.day) await ensureFolder(base);
				if (!row.allocated) {
					try {
						await mkdir(row.cwd, { mode: 448 });
					} catch (err) {
						if (err.code === "EEXIST") throw new UserError("目录已被占用，已停止发送。请新建会话。");
						throw err;
					}
					row.allocated = true;
					await writeJson(indexPath, all);
				}
				await localDirectory(row.cwd);
				for (const child of row.children) await ensureFolder(below(row.cwd, child));
				await localDirectory(row.cwd);
				row.deferred = false;
				awaiting.add(sessionId);
				await writeJson(indexPath, all);
			}
			prepared.add(sessionId);
		});
	}
	async function discover(request, next) {
		const { agent, path, signal } = request;
		if (path !== null || !agent.id.startsWith(PREFIX) || prepared.has(agent.id)) return next();
		if (reading.getStore() !== agent.id) return next();
		try {
			return await next();
		} catch (error) {
			signal.throwIfAborted();
			if (error.code !== "WORKING_DIRECTORY_UNAVAILABLE") throw error;
			const row = (await records()).find((r) => r.sessionId === agent.id && r.ready && r.deferred && !r.allocated);
			if (!row || !sameDir(row.cwd, agent.session.header.cwd) || !await absent(row.cwd)) throw error;
			validateReservation(row);
			return row.cwd;
		}
	}
	function scopeDiscovery(target, kind) {
		const native = target.list;
		if (typeof native !== "function") return () => {};
		function skills(request, signal) {
			if (!request.sessionId.startsWith(PREFIX) || prepared.has(request.sessionId)) return native.apply(this, arguments);
			return reading.run(request.sessionId, () => native.call(this, request, signal));
		}
		function files(agent, query, signal) {
			if (!agent.id.startsWith(PREFIX) || prepared.has(agent.id)) return native.apply(this, arguments);
			return reading.run(agent.id, () => native.call(this, agent, query, signal));
		}
		return wrapMethod(target, "list", kind === "skills" ? skills : files);
	}
	const json = (body, status = 200) => Response.json(body, {
		status,
		headers: RESPONSE_HEADERS
	});
	return {
		route: {
			path: ENDPOINT,
			methods: ["GET", "POST"],
			requestBody: "buffered",
			async fetch(req) {
				try {
					lifetime.signal.throwIfAborted();
					if (req.method === "GET") return json(await state());
					if (req.method !== "POST") return json({ error: "操作不支持。" }, 405);
					if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return json({ error: "请使用 JSON。" }, 415);
					const raw = await req.text();
					if (Buffer.byteLength(raw) > 16384) return json({ error: "请求过长。" }, 413);
					let payload;
					try {
						payload = JSON.parse(raw);
					} catch {
						throw new UserError("无效的 JSON。");
					}
					if (payload?.op === "save") return json({ config: await serial(() => save(payload.config)) });
					if (payload?.op === "draft") return json({ row: await draft(payload, AbortSignal.any([req.signal, lifetime.signal])) });
					throw new UserError("未知操作。");
				} catch (e) {
					if (e instanceof UserError) return json({ error: e.message }, 400);
					const message = {
						EACCES: "没有写入权限，请检查父文件夹。",
						EPERM: "没有写入权限，请检查父文件夹。",
						ENOSPC: "磁盘空间不足。",
						ENAMETOOLONG: "路径过长，请缩短父目录或子目录名称。",
						ENOENT: "指定目录不存在或已被移动。",
						ENOTDIR: "指定的路径不是文件夹。"
					}[e.code];
					ctx.logger?.warn?.("independent chat operation failed: %s", e.code ?? e.name);
					return json({ error: message || "独立会话服务暂时不可用，请检查目录设置后重试。" }, 503);
				}
			}
		},
		state,
		markSubmitted,
		prepare,
		discover,
		scopeDiscovery,
		async dispose() {
			lifetime.abort();
			await tail;
		}
	};
}
function beforePrompt(commands, prepare) {
	const native = commands.prompt;
	if (typeof native !== "function") throw new Error("DSH prompt service is unavailable");
	function prompt(request, ...args) {
		if (!request.sessionId?.startsWith(PREFIX) || !request.content?.length) return native.apply(this, arguments);
		return prepare(request.sessionId).then(() => native.call(this, request, ...args));
	}
	return wrapMethod(commands, "prompt", prompt);
}
function wrapMethod(target, key, method) {
	const descriptor = Object.getOwnPropertyDescriptor(target, key);
	target[key] = method;
	return () => {
		if (target[key] !== method) return;
		if (descriptor) Object.defineProperty(target, key, descriptor);
		else delete target[key];
	};
}
function installChats(ctx, profileDir) {
	if (typeof ctx.inject !== "function") return;
	ctx.inject([
		"connection",
		"sessionController",
		"agents",
		"workspaceRegistry",
		"sessionQuery"
	], (scope) => {
		const { agents, commands } = scope.sessionController;
		if (!scope.connection.fetch?.register || !commands?.prompt || !agents?.composeAgent || !agents?.agentOptions) return;
		const service = makeService({
			ctx: scope,
			profileDir
		});
		scope.effect(() => beforePrompt(scope.sessionController.commands, service.prepare), "independent chats: first prompt");
		scope.inject(["sessionSkillCatalog"], (s) => {
			s.effect(() => service.scopeDiscovery(s.sessionSkillCatalog, "skills"), "independent chats: skill listing");
		});
		scope.inject(["fileReferences"], (s) => {
			s.effect(() => service.scopeDiscovery(s.fileReferences, "files"), "independent chats: file listing");
		});
		scope.on("working-directory/access", service.discover);
		scope.on("session/event", (session, event) => {
			if (event.type === "user/message" && event.data?.source?.kind === "user") service.markSubmitted(session.id);
		});
		scope.effect(() => () => service.dispose(), "independent chats: pending requests");
		scope.effect(() => scope.connection.fetch.register(service.route), "independent chats: authenticated route");
	});
}
//#endregion
//#region src/sections-store.ts
/**
* 工作区分区的宿主侧存储。
*
* 对齐 Codex 的分层：分区结构与成员归属属于**用户数据**，由宿主落盘
* （Codex 是 `~/.codex/state_5.sqlite` 里的 `thread_sections` + `threads.thread_section_id`），
* 浏览器只负责折叠、展开这类视图偏好。
*
* 这里把文档写到当前 DSH profile 的 `plugin-data/<app>/` 下：换浏览器、清缓存都不会丢，
* 也不会和宿主自己的配置混在一起。写入走「临时文件 + rename」，避免进程中断留下半截 JSON。
*/
/** 单个分区文档的体积上限：这是结构数据，超过就说明客户端出了问题。 */
const SECTIONS_STORE_MAX_BYTES = 65536;
/** 单个分区内成员上限。 */
const SECTIONS_STORE_MAX_MEMBERS = 2e3;
/** 非法文档：调用方据此回 400，且绝不覆盖已存在的合法文件。 */
var SectionsDocumentError = class extends Error {};
/**
* 解析分区文档的落盘路径。
*
* @param ctx - 宿主 Context，可从中读到当前 profile。
* @returns 绝对路径：`<profileDir>/plugin-data/michengai.dsh-codex-ui/workspace-sections.json`。
*/
function resolveSectionsStorePath(ctx) {
	const { profileDir, homeDir } = resolveCurrentProfile(ctx);
	return join(profileDir !== "" ? profileDir : homeDir, "plugin-data", "michengai.dsh-codex-ui", "workspace-sections.json");
}
/** 校验并规范化分区文档；不合法时抛 {@link SectionsDocumentError}。 */
function validateSectionsDocument(value) {
	if (typeof value !== "object" || value === null) throw new SectionsDocumentError("分区数据必须是对象。");
	const raw = value;
	if (!Array.isArray(raw.sections)) throw new SectionsDocumentError("分区数据缺少 sections 数组。");
	if (raw.sections.length > 100) throw new SectionsDocumentError(`分区数量超过上限 100。`);
	const seenSections = /* @__PURE__ */ new Set();
	const seenWorkspaces = /* @__PURE__ */ new Set();
	const sections = raw.sections.map((item, index) => {
		if (typeof item !== "object" || item === null) throw new SectionsDocumentError(`第 ${index + 1} 个分区不是对象。`);
		const section = item;
		if (typeof section.id !== "string" || section.id.trim() === "" || section.id.length > 64) throw new SectionsDocumentError(`第 ${index + 1} 个分区的 id 不合法。`);
		if (seenSections.has(section.id)) throw new SectionsDocumentError(`分区 id 重复：${section.id}。`);
		seenSections.add(section.id);
		const name = typeof section.name === "string" ? section.name.trim() : "";
		if (name === "" || name.length > 64) throw new SectionsDocumentError(`分区「${section.id}」的名称不合法。`);
		if (!Array.isArray(section.ids)) throw new SectionsDocumentError(`分区「${section.id}」缺少 ids 数组。`);
		if (section.ids.length > 2e3) throw new SectionsDocumentError(`分区「${section.id}」成员数量超过上限 ${SECTIONS_STORE_MAX_MEMBERS}。`);
		const ids = section.ids.map((member) => {
			if (typeof member !== "string" || member === "" || member.length > 128) throw new SectionsDocumentError(`分区「${section.id}」存在不合法的成员 id。`);
			if (seenWorkspaces.has(member)) throw new SectionsDocumentError(`同一个工作区出现在多个分区：${member}。`);
			seenWorkspaces.add(member);
			return member;
		});
		return {
			id: section.id,
			name,
			ids
		};
	});
	return {
		version: typeof raw.version === "number" && Number.isFinite(raw.version) ? Math.trunc(raw.version) : 1,
		sections
	};
}
/**
* 读取分区文档。
*
* @param ctx - 宿主 Context。
* @returns 文档；文件不存在或内容损坏时返回 `undefined`（损坏内容不会被删除，便于排查）。
*/
function readSectionsDocument(ctx) {
	const path = resolveSectionsStorePath(ctx);
	if (!existsSync(path)) return void 0;
	try {
		const text = readFileSync(path, "utf8");
		if (text.length > 65536) return void 0;
		return validateSectionsDocument(JSON.parse(text));
	} catch {
		return;
	}
}
/**
* 原子写入分区文档。
*
* @param ctx - 宿主 Context。
* @param document - 已校验的文档。
*/
function writeSectionsDocument(ctx, document) {
	const path = resolveSectionsStorePath(ctx);
	const payload = JSON.stringify(validateSectionsDocument(document), null, 2);
	if (Buffer.byteLength(payload, "utf8") > 65536) throw new SectionsDocumentError("分区数据过大。");
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.tmp`;
	try {
		writeFileSync(temporary, payload, "utf8");
		renameSync(temporary, path);
	} catch (error) {
		try {
			if (existsSync(temporary)) unlinkSync(temporary);
		} catch {}
		throw error;
	}
}
//#endregion
//#region src/index.ts
const dependenciesEndpoint = CODEX_UI_API_ENDPOINTS.dependencies;
/**
* composer 子插件被停用时，由主插件补一个只读状态兜底端点。
*
* 客户端以「探活 → 启停输入框增强」驱动 UI：子插件在 cordis.patch.yml 里被停用后，
* 它自己注册的 `/composer` 端点随之消失，探活只能拿到 404，DevTools 里就会持续报错。
* 这里在磁盘配置确认停用时接管同一路径，返回 `enabled: false`，客户端据此立即收敛。
* 子插件启用时不注册，避免与 composer 子插件的同名路由冲突（同一时刻只应有一个注册者）。
*
* @returns 路由注销函数；未注册时返回 undefined。
*/
function registerComposerStatusFallback(ctx) {
	if (!isSubPluginDisabledOnDisk("codex-ui-composer", void 0, ctx)) return void 0;
	return hostServices(ctx).webServer.register({
		kind: "exact",
		path: CODEX_UI_API_ENDPOINTS.composer,
		auth: "anonymous",
		handler: async (request, response) => {
			if (request.method && request.method !== "GET") {
				response.writeHead(405, {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-store"
				});
				response.end(JSON.stringify({ error: "Method Not Allowed" }));
				return;
			}
			response.writeHead(200, {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store"
			});
			response.end(JSON.stringify({
				enabled: false,
				prediction: false
			}));
		}
	});
}
function headerValue(headers, name) {
	const value = headers[name];
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value[0];
}
/** 把安装错误收成可给浏览器看的文案：我们自己的中文说明保留，带本地路径的底层错误脱敏。 */
function publicDependencyError(error) {
	const message = error instanceof Error ? error.message : "依赖管理暂不可用。";
	if (/[A-Za-z]:[\\/]|\/(?:home|root|Users|var|tmp)\//.test(message)) return "依赖管理暂不可用，请查看服务端日志。";
	return message;
}
var RequestBodyTooLargeError = class extends Error {};
/** 有界读取 Node HTTP body；偏好接口只接受很小的 JSON。 */
async function readRequestBody(request, maxBytes = 32768) {
	const declared = Number(headerValue(request.headers ?? {}, "content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) throw new RequestBodyTooLargeError("请求体过大。");
	if (request[Symbol.asyncIterator] === void 0) return "";
	const chunks = [];
	let length = 0;
	for await (const chunk of request) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		length += buffer.length;
		if (length > maxBytes) throw new RequestBodyTooLargeError("请求体过大。");
		chunks.push(buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}
/**
* 解析可用于校验业务请求的连接服务。
*
* @internal 仅供用例直接验收宿主契约，不属于本包的公开 API。
*/
function resolveConnectionService(ctx, injectedConn) {
	if (injectedConn && (typeof injectedConn.admit === "function" || typeof injectedConn.requestRejection === "function")) return injectedConn;
	const connection = ctx.get?.("connection");
	if (connection && (typeof connection.admit === "function" || typeof connection.requestRejection === "function")) return connection;
}
/**
* 所有业务 REST 依赖 connection >=0.1.2-rc.1 的 Host/Origin/Fetch Metadata 与登录检查。
* 必须在读取请求体及执行副作用前调用；不得将 undefined 以外的拒绝结果当作放行。
* 发布包信任边界由 tests/business-rest-auth.assert.ts 的真实宿主契约用例验证。
*
* @internal 仅供用例直接验收宿主契约，不属于本包的公开 API。
*/
function authenticateBusinessRequest(ctx, request, response, errorBody = (_status, message) => ({ error: message }), peer, localConnection) {
	if (peer) return true;
	const reject = (status, message) => {
		response.writeHead(status, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store"
		});
		response.end(JSON.stringify(errorBody(status, message)));
		return false;
	};
	try {
		const connection = resolveConnectionService(ctx, localConnection);
		if (!connection || typeof connection.requestRejection !== "function" && typeof connection.admit !== "function") {
			ctx.logger.warn("Codex UI 业务 REST 认证不可用：缺少 connection 认证接口。");
			return reject(503, "宿主认证服务暂不可用。");
		}
		let rejection;
		if (typeof connection.admit === "function") {
			const admission = connection.admit(request);
			if (admission && typeof admission === "object") {
				if ("rejection" in admission && admission.rejection !== void 0) rejection = admission.rejection;
				else if (!("peer" in admission) || !admission.peer) rejection = 403;
			} else rejection = 503;
		} else if (typeof connection.requestRejection === "function") rejection = connection.requestRejection(request);
		if (rejection !== void 0) return reject(rejection, rejection === 401 ? "请先登录 DSH。" : rejection === 503 ? "宿主认证服务暂不可用。" : "已拒绝不可信或跨站请求。");
		return true;
	} catch (error) {
		const reason = error instanceof Error ? `${error.name}: ${error.message}` : typeof error;
		ctx.logger.warn("Codex UI 业务 REST 认证调用失败：%s", reason);
		return reject(503, "宿主认证服务暂不可用。");
	}
}
const inject = [
	"webServer",
	"profileContext",
	"pluginManager"
];
/** 提供不泄露地址、命令和凭证的连接器目录。 */
function apply(ctx) {
	installChats(ctx, resolveCurrentProfile(ctx).profileDir);
	const scopedConnection = captureScopedConnection(ctx);
	const host = hostServices(ctx);
	ctx.effect(() => {
		if (typeof ctx.on !== "function") return () => {};
		return ctx.on("plugin-manager/install-state", (event) => {
			noteHostInstallState(event);
		});
	}, "codex-ui: host plugin-manager install state");
	ctx.effect(() => {
		const disposeFallback = registerComposerStatusFallback(ctx);
		return () => {
			disposeFallback?.();
		};
	}, "michengai-codex-ui: composer status fallback");
	ctx.effect(() => {
		const disposeDependencies = host.webServer.register({
			kind: "exact",
			path: dependenciesEndpoint,
			auth: "anonymous",
			handler: async (request, response, peer) => {
				if (!authenticateBusinessRequest(ctx, request, response, void 0, peer, scopedConnection())) return;
				const url = new URL(request.url ?? "/", "http://localhost");
				try {
					if (request.method === "GET") {
						if (url.searchParams.get("action") === "progress") {
							response.writeHead(200, {
								"content-type": "application/json; charset=utf-8",
								"cache-control": "no-store"
							});
							response.end(JSON.stringify({ progress: installProgressSnapshot() }));
							return;
						}
						const dependencies = await dependencyStatuses(resolveDependencyRuntime(ctx));
						response.writeHead(200, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({ dependencies }));
						return;
					}
					if (request.method === "POST") {
						const runtime = resolveDependencyRuntime(ctx);
						const result = url.searchParams.get("action") === "update-all" ? await updateAllDependencies(runtime) : await installDependency(url.searchParams.get("dependency"), runtime);
						const failed = result.application === "failed" || result.application === "cancelled";
						let failureMessage;
						if (failed) {
							if (result.application === "cancelled") failureMessage = "依赖安装已取消。";
							else {
								const failedItem = result.results.find((item) => item.application === "failed" || item.application === "cancelled");
								const errKind = failedItem?.error?.kind;
								const errCode = failedItem?.error?.code;
								const errMsg = failedItem?.error?.message ?? failedItem?.error?.diagnostic;
								if (errKind === "timeout" || errCode === "timeout" || /timeout|timed out/i.test(errMsg ?? "")) failureMessage = "插件安装超时，请检查网络后重试。";
								else if (errKind === "build-blocked" || errCode === "build-blocked" || /build-blocked|构建脚本/i.test(errMsg ?? "")) failureMessage = "插件依赖的 pnpm 构建脚本策略尚未确认，请更新 Profile 配置后重试。";
								else failureMessage = "从 npm 安装或更新依赖失败。请检查网络或 npm registry 后重试。";
							}
						}
						const sanitizedResults = result.results.map((item) => ({
							...item,
							...item.error !== void 0 ? { error: {
								...item.error,
								...item.error.message !== void 0 ? { message: publicDependencyError(new Error(item.error.message)) } : {},
								...item.error.diagnostic !== void 0 ? { diagnostic: publicDependencyError(new Error(item.error.diagnostic)) } : {}
							} } : {}
						}));
						response.writeHead(failed ? 503 : 200, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							...result,
							results: sanitizedResults,
							restartRequired: result.results.some((item) => item.application === "restart-required" || item.restore?.application === "restart-required"),
							autoReload: false,
							...failed && failureMessage !== void 0 ? { error: publicDependencyError(new Error(failureMessage)) } : {}
						}));
						return;
					}
					response.writeHead(405);
					response.end();
				} catch (error) {
					ctx.logger.warn("dependencies endpoint failed: %s", error);
					response.writeHead(503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({ error: publicDependencyError(error) }));
				}
			}
		});
		/**
		* 工作区分区：结构与归属由宿主落盘（当前 profile 的 plugin-data 下），浏览器只留折叠这类视图偏好。
		* 对齐 Codex：`thread_sections` + `threads.thread_section_id` 在宿主，折叠状态在客户端。
		*/
		const disposeSections = host.webServer.register({
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.sections,
			auth: "anonymous",
			handler: async (request, response, peer) => {
				if (!authenticateBusinessRequest(ctx, request, response, void 0, peer, scopedConnection())) return;
				const json = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				try {
					if (request.method === "GET") {
						json(200, readSectionsDocument(ctx) ?? {
							version: 1,
							sections: []
						});
						return;
					}
					if (request.method !== "POST" && request.method !== "PUT") {
						response.writeHead(405);
						response.end();
						return;
					}
					const body = await readRequestBody(request, SECTIONS_STORE_MAX_BYTES);
					if (body.trim() === "") {
						json(400, { error: "缺少分区数据。" });
						return;
					}
					let parsed;
					try {
						parsed = JSON.parse(body);
					} catch {
						json(400, { error: "分区数据不是合法 JSON。" });
						return;
					}
					const document = validateSectionsDocument(parsed);
					writeSectionsDocument(ctx, document);
					json(200, {
						ok: true,
						sections: document.sections.length
					});
				} catch (error) {
					if (error instanceof SectionsDocumentError) {
						json(400, { error: error.message });
						return;
					}
					if (error instanceof RequestBodyTooLargeError) {
						json(413, { error: "分区数据过大。" });
						return;
					}
					ctx.logger.warn("sections endpoint failed: %s", error);
					json(503, { error: "分区存储暂不可用。" });
				}
			}
		});
		return () => {
			disposeDependencies();
			disposeSections?.();
		};
	}, "michengai-codex-ui: catalogs");
}
//#endregion
export { RequestBodyTooLargeError, apply, authenticateBusinessRequest, inject, publicDependencyError, readRequestBody, registerComposerStatusFallback, resolveConnectionService };
