# Re:Anchor 定制内核

Windows x64、macOS Apple Silicon 和 Intel Mac 共用一套脚本。只需克隆包含本目录的 Re:Anchor 分支。Git 保存 [版本锁](kernel.json)、[Electron 补丁](electron-45.7.0.patch)、`page_access_rules.cc/.h`、[编译参数](args.gn)、脚本和测试。完整上游源码、目标文件和本机可执行文件留在机器上。

## 新机器首次构建

准备 Git、Node.js 22.18+（含 npm）和对应平台的开发工具。使用本机架构的 Node.js，在可打开图形窗口的本地登录会话中执行。预留数百 GB 的 SSD 空间和数小时的首次编译时间。需要能访问 GitHub、Chromium GoogleSource、Google 存储、CIPD 和 npm。

| 机器 | 系统准备 | 默认缓存目录 |
| --- | --- | --- |
| Windows x64 | Visual Studio 2026 的 C++ x64 工具及 ATL/MFC、Windows SDK 10.0.28000.0、Debugging Tools for Windows | `C:\data\ra-kernel` |
| Apple Silicon | 完整 Xcode、Python 3.9+、arm64 终端和 Node.js。部分 x64 工具可能要求 Rosetta 2 | `~/.cache/re-anchor/arm64` |
| Intel Mac | 完整 Xcode、Python 3.9+、x64 Node.js | `~/.cache/re-anchor/x64` |

Mac 首次打开 Xcode 完成组件安装和许可确认。在 Xcode 设置中选择对应的 Command Line Tools，需 macOS SDK 15 或更新版本。参考 Electron 的 [macOS](https://www.electronjs.org/docs/latest/development/build-instructions-macos)、[Windows](https://www.electronjs.org/docs/latest/development/build-instructions-windows) 和 [GN](https://www.electronjs.org/docs/latest/development/build-instructions-gn) 构建文档，以锁定版本的要求为准。

在仓库根目录运行一条命令即可。可先用 `npm run kernel:doctor` 单独检查工具链。

```sh
npm run kernel:build
```

1. 下载指定提交的 depot_tools、Electron 45.7.0 和 Chromium 156.0.8078.129。gclient 根据上游 DEPS 获取编译工具和第三方依赖，运行 Electron 自带的补丁钩子。
2. 核对提交、Chromium 基线和版本，使用 `git apply --check` 检查补丁，已应用则跳过。把仓库中的 C++ 规则文件同步到 Electron 工作树。请在 Re:Anchor 仓库修改这两个文件，缓存中的副本会被替换。
3. 按本机 CPU 生成 GN 参数，使用 Ninja 编译 `electron:electron_dist_zip`。输出在缓存的 `build/src/out/ReAnchor/dist.zip`。使用 Electron testing 配置，关闭调试符号、远程执行和 ThinLTO。Windows 与 Mac 需要分别编译。
4. 使用项目的 pnpm 和锁文件安装工作区依赖、构建应用，把产物解压到仓库的 `.local/kernel/<版本>-<平台>-<架构>-<ID>/`。macOS 用 ditto 保留 Electron.app 的符号链接与权限。
5. 用候选内核运行 `check:kernel` 和 `smoke`，检查实际 Electron、Chromium 版本和架构，通过后才替换 `.local/kernel/active.txt`。失败会保留上一次的激活记录。这里安装的是本机开发运行时，不包含应用签名、公证或生成 DMG。

完全退出并重新打开客户端后生效。运行整个项目仍需按[根目录说明](../README.md)准备 pnpm、Java、Maven、uv 和数据库等开发环境，日常使用 `npm run dev`。已有开发会话不会自动切换内核。运行时优先级为 `ELECTRON_OVERRIDE_DIST_PATH`、激活记录、普通 Electron。若激活记录与当前版本或机器不匹配，会提示重新安装。

## 分步执行与恢复

| 命令 | 功能 |
| --- | --- |
| `npm run kernel:sync` | 下载或复用通过检查的源码缓存 |
| `npm run kernel:restore` | 完成同步并应用项目补丁，便于检查源码 |
| `npm run kernel:compile` | 在已同步的源码上还原修改并编译，不切换运行时 |
| `npm run kernel:install` | 使用该缓存中的 dist.zip 安装、验收并切换，不执行 C++ 编译 |
| `npm run kernel:test` | 运行脚本测试，无需下载内核。Mac 上额外验证真实应用包解压行为 |

网络失败会有限次重试。再次运行 `npm run kernel:build` 会复用已经完成的同步和编译。中断残留 `.re-anchor-building` 时，先确认文件记录的进程和子任务都已退出，再移走这个锁文件。源版本冲突、手工修改过上游补丁或缓存损坏时，选择新的空目录重建。升级时需一起更新版本锁、桌面端 Electron 依赖及补丁。

可用 `RA_KERNEL_ROOT` 指定独立、短、无空格的外部缓存目录，各阶段使用同一目录。内存不足时调小 `RA_KERNEL_JOBS`（1 到 64）。PowerShell 旧入口 `.\re-anchor-kernel\build.ps1 -Stage All -Jobs 8` 仍可用。

```powershell
$env:RA_KERNEL_ROOT = 'D:\ra-kernel'
$env:RA_KERNEL_JOBS = '8'
npm run kernel:build
```

```sh
RA_KERNEL_ROOT="$HOME/ra-kernel" RA_KERNEL_JOBS=8 npm run kernel:build
```

## 规则与生效范围

常用入口位于「浏览与采集」右侧的「屏蔽整页」。选择仅当前网址或同一路径，预览后确认。整页采集调用 `POST /captures`，通过 `blockPage: true` 区分元素采集，不提交元素或快照。新策略与规则会在同一事务中保存并启用，已有策略保留原启停状态。

在「访问策略」里创建网址规则并勾选「屏蔽整页」。例如 `^https://shop[.]example/admin(?:[/?#]|$)` 会屏蔽指定站点的管理区，保留其他路径。按 Chromium 规范化后的完整 URL 部分匹配，默认区分大小写。请使用兼容 RE2、Java 和网页编辑器的正则，避免前后查找、反向引用。服务端使用 RE2/J 预检，桌面内核使用 Chromium 自带的 RE2。

- Flyway V9 为 `url_rule` 增加 `block_page`。API 字段 `blockPage` 默认为 `false`，PATCH 未传则保留。整页规则无需元素目标，切换模式会保留原有目标。整页模式不允许附加采集目标。
- 每个业务标签页在本地扩展握手后、首次外部导航前获得当前环境中已启用的整页规则。工作台和扩展中继不安装这些规则。工作台内保存、启停和删除会刷新该窗口的所有业务标签页，其他客户端的修改需在本端重新同步。
- `ElectronNavigationThrottle` 在 Chromium 浏览器进程中检查主框架 HTTP(S) 请求及重定向，命中即返回 `CANCEL_AND_IGNORE`，随后主进程加载本地 `stop.html`。页面参数只包含随机票据和固定原因标记。地址栏保留原地址，刷新按 GET 重试，不重放 POST。
- 已打开的页面和同文档导航（含 Hash、pushState）会在规则更新或地址变更后使用当前运行时的匹配器复核。响应到达时也会复核，已发出的请求无法撤回。同文档变更可能已执行网页脚本。本功能不屏蔽 iframe、子资源、后台请求或其他应用的流量。

## 普通 Electron 兼容层

每个业务标签创建时由 [page-interceptor.ts](../re-anchor-desktop/src/browser/page-interceptor.ts) 检查两项 C++ 接口。两项都存在时直接使用原生实现，不加载兼容模块。仅在接口不齐全时加载 [electron-page-interceptor.ts](../re-anchor-desktop/src/browser/electron-page-interceptor.ts)，用 RE2JS 编译规则，按顺序返回首条命中。两条路径共用 [PageAccess](../re-anchor-desktop/src/browser/page-access.ts) 的受限页、策略提示及历史记录逻辑。

兼容层对每个业务 Session 注册一组 `onBeforeRequest` 和 `onHeadersReceived` 监听器，按 WebContents ID 分发 HTTP(S) 主文档请求。最后一个业务标签关闭后解除监听。Electron 的同类监听器会互相覆盖，后续增加网络功能时需复用这组分发逻辑。无法关联到业务标签的请求不会被这组监听器取消，因此不能保证和 Chromium 导航拦截完全等效。

两种模式在整页规则加载失败或工作区策略同步失败时都会暂停该环境的网页访问。原生接口返回失败不会触发降级。已激活的可执行文件被移走后，`npm run dev` 会准备普通 Electron。显式指定的 `ELECTRON_OVERRIDE_DIST_PATH` 无效或激活记录不匹配时仍报错。切换运行时需要完全退出客户端再启动。

## 验收

- `pnpm check:server` 用临时 MySQL 检查迁移、保存和更新、规则校验与采集限制。
- `pnpm check:pages` 在当前运行时执行同一组导航用例。在已装定制内核的机器上，可临时将 `ELECTRON_OVERRIDE_DIST_PATH` 指向普通 Electron 的 `re-anchor-desktop/node_modules/electron/dist` 绝对路径来单测兼容层。
- `pnpm check:kernel` 缺少 C++ 接口直接失败。使用本地 HTTP 服务器记录实际请求，检查直接访问、302 跳转、链接、POST、同文档变更、历史、标签隔离、子框架、请求进行中启用策略及停用恢复。
- `pnpm check:pages-ui` 在临时 MySQL 和测试站点中操作采集面板，检查预览取消、点选后屏蔽整页、策略启停、刷新和草稿保留。运行前须准备 Java 服务包、Python 环境和工作区构建产物。
- `pnpm check:package` 在已打包的客户端验证实际策略操作、匹配页、允许页及再次拦截。设置 `RA_REQUIRE_KERNEL=1` 时还要求原生接口存在。
- 可独立运行 C++ 匹配器测试。将 RE2 的 `972a15cedd008d846f1a39b2e88ce48d7f166cbd` 和 Abseil 的 `20250814.1` 源码分别放到 `DEPS_DIR` 下的 `re2` 和 `abseil-cpp` 目录，在 VS 开发者终端执行以下命令。

```powershell
cmake -S re-anchor-kernel -B C:/data/ra-kernel/unit -G Ninja -DDEPS_DIR=C:/data/ra-kernel -DCMAKE_BUILD_TYPE=Release
cmake --build C:/data/ra-kernel/unit
ctest --test-dir C:/data/ra-kernel/unit --output-on-failure
```
