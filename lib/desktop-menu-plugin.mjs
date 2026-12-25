import { i as CODEX_UI_API_ENDPOINTS, n as isSubPluginDisabledOnDisk$1 } from "./profile-resolver-BzGMyaUK.mjs";
import { n as captureScopedConnection, t as authenticateBusinessRequest } from "./host-services-B6nfaB2F.mjs";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
//#region src/restart.ts
/**
* 桌面应用重启：平台识别、重启计划与脱离进程的助手生成。
*
* 为什么需要这一层：DSH 桌面端的 Host 只是 Electron 主进程的子进程，
* 插件拿不到 `app.relaunch()`，也没有 IPC 能让主进程重启。所以「重启应用」
* 只能从外部完成：先让应用**正常退出**，再由一个脱离进程的助手把它拉起来。
*
* 这里刻意不做强杀：Windows 发 WM_CLOSE、macOS 走 AppleScript quit、Linux 发 SIGTERM，
* 应用没退（多半是用户在官方退出确认框里点了取消）就当作本次重启作废，
* 绝不补刀——补刀会让新旧两个实例抢同一个端口。
*
* 参考社区成熟实现（dsh-refresh-restart / dsh-restart-now）的做法，但代码为自研。
*/
/** macOS 上 DeepSeek Harness 桌面版的 bundle id。 */
const MAC_BUNDLE_ID = "com.deepseek.dsh";
/** 取路径最后一段（同时兼容 Windows 反斜杠）。 */
function baseName(value) {
	const parts = String(value).split(/[\\/]/);
	return parts[parts.length - 1] ?? "";
}
/**
* 判断当前进程是不是「桌面应用本体」，并给出重启需要的路径。
*
* - macOS：从 `process.execPath` 里找 `.app/Contents/MacOS/`。
* - Windows：可执行文件是 `.exe` 且不是 `node.exe` / `electron.exe`。
* - Linux：优先用 AppImage 自带的 `APPIMAGE`；否则 execPath 不是 node/electron 就当桌面程序。
* - 纯 `dsh web`（execPath 是 node）一律不可重启，`canRestart=false`。
*/
function detectApp(input = {}) {
	const platform = typeof input.platform === "string" ? input.platform : process.platform;
	const execPath = typeof input.execPath === "string" ? input.execPath : process.execPath;
	const env = input.env ?? process.env;
	if (platform === "darwin") {
		const index = execPath.indexOf(".app/Contents/MacOS/");
		const appPath = index === -1 ? "" : execPath.slice(0, index + 4);
		return {
			platform,
			kind: appPath === "" ? "node" : "mac",
			appPath,
			execPath,
			imageName: baseName(execPath),
			canRestart: appPath !== ""
		};
	}
	if (platform === "win32") {
		const name = baseName(execPath);
		const lower = name.toLowerCase();
		const isApp = lower.endsWith(".exe") && lower !== "node.exe" && lower !== "electron.exe";
		return {
			platform,
			kind: isApp ? "win" : "node",
			appPath: isApp ? execPath : "",
			execPath,
			imageName: name,
			canRestart: isApp
		};
	}
	const appImage = typeof env.APPIMAGE === "string" ? env.APPIMAGE.trim() : "";
	const resolved = appImage !== "" ? appImage : execPath;
	const lower = baseName(resolved).toLowerCase();
	const runtime = lower === "" || lower === "node" || lower === "node.exe" || lower === "electron" || lower === "electron.exe";
	return {
		platform,
		kind: runtime ? "node" : "linux",
		appPath: runtime ? "" : resolved,
		execPath: resolved,
		imageName: baseName(resolved),
		canRestart: !runtime
	};
}
/** 默认给用户的等待上限：超过就算了，不补刀。 */
const DEFAULT_QUIT_TIMEOUT_MS = 2e4;
const DEFAULT_OPEN_DELAY_MS = 800;
/** 把平台差异拍成一份纯数据计划。 */
function buildPlan(app, options) {
	return {
		platform: app.platform,
		kind: app.kind,
		appPath: app.appPath,
		imageName: app.imageName,
		appId: MAC_BUNDLE_ID,
		match: app.kind === "mac" ? `${app.appPath}/Contents/` : app.execPath,
		logPath: options.logPath,
		statePath: options.statePath ?? "",
		mainPid: options.mainPid ?? 0,
		hostPid: options.hostPid ?? 0,
		bootId: options.bootId ?? "",
		quitTimeoutMs: options.quitTimeoutMs ?? DEFAULT_QUIT_TIMEOUT_MS,
		openDelayMs: options.openDelayMs ?? DEFAULT_OPEN_DELAY_MS
	};
}
/**
* 生成助手脚本（CommonJS，交给 Electron 自带的 Node 执行）。
*
* 为什么不写成 bat / ps1：三个平台用同一套逻辑最省事，而 `process.execPath` +
* `ELECTRON_RUN_AS_NODE=1` 可以借用应用自带的 Node，用户机器上不需要另装 Node。
*/
function helperSource(plan) {
	return `'use strict'
// DeepSeek Harness 重启助手（由 codex-ui 生成，放在临时目录，可随时删除）
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const plan = ${JSON.stringify(plan, null, 2)}
const SELF = process.pid

function stamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}

// 注意：mode: 0o600 仅对 POSIX 新建文件生效（且受 umask 影响）；Windows 依赖每用户 %TEMP% 目录隔离。
function log(message) {
  try { fs.appendFileSync(plan.logPath, '[' + stamp() + '] codex-ui restart: ' + message + '\\n', { encoding: 'utf8', mode: 0o600 }) } catch {}
}

function writeState(phase, detail) {
  if (!plan.statePath) return
  try {
    fs.writeFileSync(plan.statePath, JSON.stringify({
      phase: phase, detail: detail || '', at: Date.now(), helper: SELF,
      platform: plan.platform, bootId: plan.bootId
    }), { encoding: 'utf8', mode: 0o600 })
  } catch (error) {
    log('写状态失败: ' + (error && error.message ? error.message : String(error)))
  }
}

// 重开时必须摘掉「把 Electron 当 Node 用」的开关，否则新实例只有进程没有窗口。
const childEnv = (function () {
  const env = {}
  for (const key of Object.keys(process.env)) {
    if (key.indexOf('ELECTRON_') === 0) continue
    if (key === 'NODE_OPTIONS' || key === 'NODE_PATH') continue
    env[key] = process.env[key]
  }
  return env
})()

function run(command, args) {
  try {
    return spawnSync(command, args, { encoding: 'utf8', timeout: 20000, windowsHide: true, env: childEnv })
  } catch (error) {
    log('spawn 失败 ' + command + ': ' + (error && error.message ? error.message : String(error)))
    return { status: -1, stdout: '', stderr: '' }
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** 还活着的应用进程（永远排除助手自己）。 */
function appPids() {
  const pids = []
  if (plan.platform === 'win32') {
    const result = run('tasklist', ['/FI', 'IMAGENAME eq ' + plan.imageName, '/NH', '/FO', 'CSV'])
    const text = String(result.stdout || '').trim()
    if (text === '' || /^INFO:/i.test(text)) return pids
    for (const line of text.split(/\\r?\\n/)) {
      const match = line.match(/^"([^"]+)","(\\d+)"/)
      if (match) pids.push(Number(match[2]))
    }
  } else {
    const result = run('ps', ['-Ao', 'pid=,command='])
    const needle = plan.match || plan.appPath
    for (const line of String(result.stdout || '').split('\\n')) {
      const match = line.match(/^\\s*(\\d+)\\s+(.*)$/)
      if (!match) continue
      if (needle !== '' && match[2].indexOf(needle) === -1) continue
      pids.push(Number(match[1]))
    }
  }
  return pids.filter(function (pid) { return pid !== SELF })
}

function waitUntil(predicate, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (predicate()) return true
    sleep(250)
  }
  return predicate()
}

/** Windows 的 tasklist 看不到命令行参数，只能退回「进程在就算起来了」。 */
function windowSeen(ms) {
  if (plan.platform === 'win32') return true
  return waitUntil(function () {
    const result = run('ps', ['-Ao', 'pid=,command='])
    const needle = plan.match || plan.appPath
    return String(result.stdout || '').split('\\n').some(function (line) {
      return line.indexOf('--type=renderer') !== -1 && (needle === '' || line.indexOf(needle) !== -1)
    })
  }, ms)
}

/**
 * 让应用退出。
 *
 * Windows 只能结束 Electron 主进程：安装版宿主的 window.on('close') 是无条件
 * preventDefault + hideMainWindow（收进托盘），所以 WM_CLOSE / CloseMainWindow 永远不会
 * 让应用退出。结束主进程后，主进程退出，我们先给予 Host 3 秒等待其自行落盘与退出，
 * 若超时仍未退出则按 PID 执行兜底清理。
 * 刻意不带 /T：带 /T 会把刚起的助手自己一起杀掉。
 */
function requestQuit() {
  if (plan.kind === 'win') {
    if (!plan.mainPid) {
      log('缺少主进程 PID，放弃重启')
      return false
    }
    const result = run('taskkill', ['/PID', String(plan.mainPid), '/F'])
    log('taskkill main pid=' + plan.mainPid + ' status=' + result.status)
    return true
  }
  if (plan.kind === 'mac') {
    const result = run('osascript', ['-e', 'tell application id "' + plan.appId + '" to quit'])
    log('osascript quit status=' + result.status)
    return result.status === 0
  }
  let sent = 0
  for (const pid of appPids()) {
    try { process.kill(pid, 'SIGTERM'); sent += 1 } catch {}
  }
  log('SIGTERM 发送给 ' + sent + ' 个进程')
  return sent > 0
}

function launch() {
  try {
    if (plan.kind === 'mac') {
      const first = run('open', ['-a', plan.appPath])
      if (first.status !== 0) {
        log('open -a 失败: ' + (first.stderr || first.status))
        const second = run('open', ['-b', plan.appId])
        if (second.status !== 0) return false
      }
      return waitUntil(function () { return appPids().some(alive) }, 20000) && windowSeen(20000)
    }
    const child = spawn(plan.appPath, [], {
      detached: true,
      stdio: 'ignore',
      cwd: plan.appPath.replace(/[\\\\/][^\\\\/]+$/, '') || undefined,
      env: childEnv,
      windowsHide: false,
    })
    child.once('error', function () {})
    child.unref()
    return waitUntil(function () { return appPids().some(alive) }, 20000)
  } catch (error) {
    log('重新打开失败: ' + (error && error.message ? error.message : String(error)))
    return false
  }
}

function main() {
  log('helper start pid=' + SELF + ' kind=' + plan.kind + ' platform=' + plan.platform)
  writeState('starting', '')
  sleep(1000)

  writeState('quitting', '')
  requestQuit()

  // Windows 上判断「应用已退出」以 Electron 主进程为准：它才是窗口与托盘的所有者。
  const targetGone = function () {
    return plan.platform !== 'win32' ? appPids().filter(alive).length === 0 : !alive(plan.mainPid)
  }
  if (!waitUntil(targetGone, plan.quitTimeoutMs)) {
    // 主进程没死：不补刀，否则可能留下两个实例抢同一个端口。
    log('主进程仍在运行，本次重启作废，不动进程')
    writeState('cancelled', '应用没有退出')
    return
  }
  log('主进程已退出')

  // 主进程一死，Host 会失去父子 IPC 通道。先给予 3 秒让 Host 自行正常清理并落盘退出；
  // 若超时仍未退出（依然占着单实例锁和端口），再按 PID 发起兜底清理。
  if (plan.platform === 'win32' && plan.hostPid && alive(plan.hostPid)) {
    var hostGone = waitUntil(function () { return !alive(plan.hostPid) }, 3000)
    if (!hostGone && alive(plan.hostPid)) {
      run('taskkill', ['/PID', String(plan.hostPid), '/F'])
      log('Host 超时未退，执行兜底清理 pid=' + plan.hostPid)
      waitUntil(function () { return !alive(plan.hostPid) }, 3000)
    } else {
      log('Host 已自行正常退出 pid=' + plan.hostPid)
    }
  }
  // 等旧实例的渲染进程等散场，再拉新的。
  waitUntil(function () { return appPids().filter(alive).length === 0 }, 5000)

  sleep(Math.max(0, plan.openDelayMs))
  if (launch()) {
    writeState('relaunched', '')
    log('应用已重新打开')
  } else {
    writeState('launch-failed', '')
    log('重开失败：请手动打开 DeepSeek Harness')
  }
}

try { main() } catch (error) {
  log('helper 异常: ' + (error && error.stack ? error.stack : String(error)))
} finally {
  try { fs.unlinkSync(process.argv[1]) } catch {}
  try { fs.rmdirSync(path.dirname(process.argv[1])) } catch {}
}
`;
}
/**
* 创建仅当前用户可访问的私有临时目录。
* POSIX 上强制执行 chmod(0o700)；Windows 上 chmodSync 不剥离继承的 NTFS ACL，
* 隔离依赖每用户 %TEMP% 目录，不额外调用外部 icacls 命令。
*/
function createPrivateTempDir(prefix) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	if (process.platform !== "win32") chmodSync(dir, 448);
	return dir;
}
/**
* 把助手脚本写进独立私有临时目录并交给 Electron 的 Node 跑起来（脱离本进程）。
* cwd 必须指向 tmpdir() 而非 helperDir：Windows 上进程持有自身工作目录句柄，
* 若设在 helperDir 内，助手退出时 finally 的 rmdirSync 会因 EBUSY 必败并残留空目录。
*/
function spawnHelper(plan, spawnImpl = spawn, onError) {
	let helperDir = "";
	try {
		helperDir = createPrivateTempDir("dcu-restart-");
		const scriptPath = join(helperDir, "helper.cjs");
		writeFileSync(scriptPath, helperSource(plan), {
			encoding: "utf8",
			flag: "wx",
			mode: 384
		});
		const child = spawnImpl(process.execPath, [scriptPath], {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
			env: {
				...process.env,
				ELECTRON_RUN_AS_NODE: "1"
			},
			cwd: tmpdir()
		});
		child.once("error", (error) => {
			try {
				rmSync(helperDir, {
					recursive: true,
					force: true
				});
			} catch {}
			try {
				onError?.(error instanceof Error ? error : new Error(String(error)));
			} catch {}
		});
		child.unref();
		return {
			ok: true,
			scriptPath
		};
	} catch (error) {
		if (helperDir !== "") try {
			rmSync(helperDir, {
				recursive: true,
				force: true
			});
		} catch {}
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error)
		};
	}
}
/** 默认日志与状态文件位置：每次调用创建独立私有目录，避免共享临时目录路径可预测。 */
function defaultPaths() {
	const base = createPrivateTempDir("dsh-codex-ui-restart-");
	return {
		logPath: join(base, "restart.log"),
		statePath: join(base, "state.json")
	};
}
//#endregion
//#region src/desktop-menu-route.ts
/**
* 桌面端窗口菜单的 Host 路由。
*
* 三条通道，同一个端点：
*   GET  ?action=status   → 状态文档（含一次性重启令牌与当前重启阶段）
*   POST ?action=restart  → 请求重启（必须带 status 文档里的令牌）
*   GET  （无 action）     → 兼容旧调用方，仅返回 { enabled }
*
* 安全：
*   1. 只接受环回调用（Host 头必须是本机）；
*   2. ?action=status 与 ?action=restart 必须通过宿主认证（默认 fail-closed 返回 503）；
*   3. ?action=restart 必须带 status 文档里的一次性令牌，成功排程后立即轮换失效。
*/
function headerValue(headers, key) {
	const value = headers[key];
	if (typeof value === "string") return value;
	if (Array.isArray(value) && typeof value[0] === "string") return value[0];
}
/** `Host` 头是否严格指向本机裸 authority（拒绝 userinfo、路径、非法端口等畸形值）。 */
function hostIsLoopback(host) {
	if (typeof host !== "string" || host === "") return false;
	const value = host.trim().toLowerCase();
	if (value === "" || /[\s@/?#\\]/.test(value)) return false;
	let parsed;
	try {
		parsed = new URL(`http://${value}`);
	} catch {
		return false;
	}
	if (parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") return false;
	const hostname = parsed.hostname;
	if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "[::1]") return false;
	const afterHost = value.startsWith("[") ? value.slice(value.indexOf("]") + 1) : value.slice(hostname.length);
	if (afterHost !== "") {
		const portMatch = /^:(\d+)$/.exec(afterHost);
		if (portMatch === null) return false;
		const port = Number(portMatch[1]);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
	}
	return true;
}
/** 常数时间比较两个令牌。 */
function tokenMatches(expected, provided) {
	if (typeof provided !== "string" || provided === "") return false;
	const a = Buffer.from(expected);
	const b = Buffer.from(provided);
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}
function sendJson(response, status, payload, headOnly = false) {
	const body = JSON.stringify(payload);
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": String(Buffer.byteLength(body)),
		"cache-control": "no-store"
	});
	response.end(headOnly ? void 0 : body);
}
/**
* 创建路由处理器。
* @param deps - 子插件状态、平台信息与可注入的副作用。
*/
function createDesktopMenuHandler(deps) {
	let token = deps.token ?? randomBytes(16).toString("hex");
	const now = deps.now ?? Date.now;
	/** 本次 Host 启动的标识：只认自己这一轮写出的状态，丢掉上次运行留下的结果。 */
	const bootId = randomBytes(8).toString("hex");
	let paths = deps.paths;
	const spawnPlan = deps.spawn ?? ((plan, onError) => spawnHelper(plan, void 0, onError));
	/** 已排程的重启时间戳；null 表示空闲（避免 0 哨兵在测试时钟为 0 时失效）。 */
	let scheduledAt = null;
	const scheduleTimeoutMs = 12e4;
	const ensurePathDirs = (targetPaths) => {
		try {
			mkdirSync(dirname(targetPaths.statePath), {
				recursive: true,
				mode: 448
			});
			mkdirSync(dirname(targetPaths.logPath), {
				recursive: true,
				mode: 448
			});
		} catch {}
	};
	if (paths !== void 0) ensurePathDirs(paths);
	const getOrCreatePaths = () => {
		if (paths === void 0) paths = defaultPaths();
		ensurePathDirs(paths);
		return paths;
	};
	const target = () => detectApp({
		platform: deps.platform,
		execPath: deps.execPath,
		env: deps.env
	});
	const readState = () => {
		if (paths === void 0) return {};
		try {
			const state = JSON.parse(readFileSync(paths.statePath, "utf8"));
			if (state.bootId !== bootId) return {};
			return state;
		} catch {
			return {};
		}
	};
	const statusView = () => {
		const app = target();
		const state = readState();
		return {
			enabled: !deps.isDisabled(),
			canRestart: app.canRestart,
			reason: app.canRestart ? void 0 : unsupportedReason(app.platform, app.kind),
			platform: app.platform,
			kind: app.kind,
			token,
			phase: state.phase,
			detail: state.detail
		};
	};
	const authorize = (request, response, peer) => {
		if (typeof deps.authenticate !== "function") {
			sendJson(response, 503, {
				ok: false,
				error: "auth-unavailable"
			});
			return false;
		}
		return deps.authenticate(request, response, peer);
	};
	return async (request, response, peer) => {
		const rawUrl = typeof request.url === "string" ? request.url : "/";
		let url;
		try {
			url = new URL(rawUrl, "http://dsh.internal");
		} catch {
			sendJson(response, 400, {
				ok: false,
				error: "bad-url"
			});
			return;
		}
		if (!hostIsLoopback(headerValue(request.headers, "host"))) {
			sendJson(response, 403, {
				ok: false,
				error: "forbidden"
			});
			return;
		}
		if (url.pathname !== CODEX_UI_API_ENDPOINTS.desktopMenu) {
			sendJson(response, 404, {
				ok: false,
				error: "not-found"
			});
			return;
		}
		const action = url.searchParams.get("action");
		if (action === null) {
			if (request.method !== "GET" && request.method !== "HEAD") {
				sendJson(response, 405, {
					ok: false,
					error: "method"
				});
				return;
			}
			sendJson(response, 200, { enabled: !deps.isDisabled() }, request.method === "HEAD");
			return;
		}
		if (action === "status") {
			if (request.method !== "GET" && request.method !== "HEAD") {
				sendJson(response, 405, {
					ok: false,
					error: "method"
				});
				return;
			}
			if (!authorize(request, response, peer)) return;
			sendJson(response, 200, statusView(), request.method === "HEAD");
			return;
		}
		if (action === "restart") {
			if (request.method !== "POST") {
				sendJson(response, 405, {
					ok: false,
					error: "method"
				});
				return;
			}
			if (!authorize(request, response, peer)) return;
			if (!tokenMatches(token, headerValue(request.headers, "x-dcu-restart-key"))) {
				sendJson(response, 403, {
					ok: false,
					error: "bad-token"
				});
				return;
			}
			const app = target();
			if (!app.canRestart) {
				sendJson(response, 409, {
					ok: false,
					error: "unsupported",
					reason: unsupportedReason(app.platform, app.kind)
				});
				return;
			}
			const currentTime = now();
			if (scheduledAt !== null && currentTime - scheduledAt < scheduleTimeoutMs) {
				sendJson(response, 409, {
					ok: false,
					error: "busy"
				});
				return;
			}
			const attemptAt = currentTime;
			scheduledAt = attemptAt;
			const activePaths = getOrCreatePaths();
			const outcome = spawnPlan(buildPlan(app, {
				...activePaths,
				mainPid: deps.mainPid ?? process.ppid,
				hostPid: deps.hostPid ?? process.pid,
				bootId
			}), (error) => {
				if (scheduledAt === attemptAt) scheduledAt = null;
				deps.onError?.(error);
			});
			if (!outcome.ok) {
				scheduledAt = null;
				deps.onError?.(new Error(outcome.error ?? "spawn-failed"));
				sendJson(response, 500, {
					ok: false,
					error: "spawn-failed"
				});
				return;
			}
			token = randomBytes(16).toString("hex");
			sendJson(response, 200, {
				ok: true,
				phase: "starting"
			});
			return;
		}
		sendJson(response, 404, {
			ok: false,
			error: "not-found"
		});
	};
}
/** @returns 不能重启时的原因代码；能重启时为 undefined。 */
function unsupportedReason(platform, kind) {
	if (kind !== "node") return void 0;
	if (platform === "win32" || platform === "darwin" || platform === "linux") return "missing-app";
	return "desktop-only";
}
//#endregion
//#region src/desktop-menu-plugin.ts
const name = "codex-ui-desktop-menu";
const inject = ["webServer"];
/** 子组件自身在 profile 配置里的 id。 */
const SUB_PLUGIN_ID = "codex-ui-desktop-menu";
/**
* 检查 profile 的 cordis.patch.yml 中是否显式配置了 disabled: true。
*/
function isSubPluginDisabledOnDisk(id, homeDir, ctx) {
	return isSubPluginDisabledOnDisk$1(id, homeDir, ctx);
}
/**
* 桌面端标题栏窗口菜单子组件 (Host 侧)
*
* 通过 webServer 暴露 /api/michengai/dsh-codex-ui/desktop-menu：
* - 无 action：返回子插件启用状态（客户端据此决定是否注入菜单）
* - ?action=status：宿主认证后返回重启能力探测、一次性令牌与当前重启阶段（不返回 appPath）
* - ?action=restart：宿主认证并校验一次性令牌后排程重启，成功后立即轮换令牌
*
* 路由声明为 anonymous 以对齐其他业务 REST，实际鉴权统一委托给 authenticateBusinessRequest。
* 停用此子组件或端点返回 disabled 时，客户端不注入任何菜单。
*/
function apply(ctx) {
	const endpoint = CODEX_UI_API_ENDPOINTS.desktopMenu;
	const scopedConnection = captureScopedConnection(ctx);
	const handler = createDesktopMenuHandler({
		isDisabled: () => isSubPluginDisabledOnDisk(SUB_PLUGIN_ID, void 0, ctx),
		authenticate: (request, response, peer) => authenticateBusinessRequest(ctx, request, response, void 0, peer, scopedConnection()),
		onError: (error) => {
			ctx.logger?.warn?.("Codex UI 桌面重启失败：%s", error.message);
		}
	});
	ctx.effect(() => {
		const webServer = ctx.get("webServer");
		if (!webServer || typeof webServer.register !== "function") return () => {};
		const dispose = webServer.register({
			kind: "prefix",
			path: endpoint,
			auth: "anonymous",
			handler
		});
		return () => {
			dispose?.();
		};
	}, "michengai-codex-ui: desktop menu state");
}
//#endregion
export { apply, inject, isSubPluginDisabledOnDisk, name };
