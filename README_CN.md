<div align="center">
  <h1>WasItMe</h1>
  <p><b>测试失败了，是我改坏的，还是之前就有问题？</b></p>
  <p><a href="https://xia0ne.github.io/WasItMe/?lang=zh">官网</a> · <a href="https://xia0ne.github.io/WasItMe/?lang=zh#demo">交互演示</a> · <a href="README.md">English</a> · <a href="CHANGELOG.md">v1.13.0</a></p>
  <a href="https://www.npmjs.com/package/wasitme"><img src="https://img.shields.io/npm/v/wasitme?style=flat-square&amp;logo=npm&amp;logoColor=white&amp;color=CB3837" alt="WasItMe on npm" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22.12%2B-387A4F?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12+" /></a>
  <a href="#快速开始"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-326E99?style=flat-square" alt="macOS and Linux" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/runtime_deps-0-12524E?style=flat-square" alt="Zero runtime dependencies" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-12524E?style=flat-square" alt="MIT 许可证" /></a>
</div>

**WasItMe** 是一款命令行工具，帮你判断哪些测试失败与这次改动有关。它先重跑 **Vitest**、**Jest** 或 **Playwright Test** 中失败的测试文件，再在临时目录中检出 Git 基线，对照仍然失败的用例。

[快速开始](#快速开始) · [检查项目](#检查自己的项目) · [怎么看结果](#怎么看结果) · [功能指南](#功能)

## 快速开始

在 macOS 或 Linux 上准备好 **Node.js 22.12+** 和 **Git**，就能在任意目录体验购物车示例。演示用 Node 自带的测试框架运行真实断言，结束后自动清理临时仓库。

```bash
npx wasitme demo
```

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/hero.svg" />
    <img src="docs/hero.gif" width="1000" alt="WasItMe 将四个失败用例与 HEAD 对照，只有购物车总价在本地连续失败两次、在 HEAD 上通过。" />
  </picture>
</p>

**四个用例都失败了，先看 `cart total`。** 单价 3 元，买 4 件应付 12 元。新代码把单价和数量相加，算出了 7 元。同一个测试在 `HEAD` 上通过了。

<details>
<summary><strong>更多演示 · 交互查看、二分定位和验证修复</strong></summary>

```bash
npx wasitme demo -i            # 输入 1 查看重试记录，按 q 退出
npx wasitme demo --bisect      # 找到改错公式的那次提交
npx wasitme demo --verify-fix  # 用同一条回归测试对照修复前后的代码
```

</details>

### 检查自己的项目

进入已安装测试依赖的可信 Git 项目，先用 `doctor` 检查环境，再按排查目标选择基线。

```bash
npx wasitme doctor --base HEAD
npx wasitme --base HEAD        # 检查尚未提交的改动
npx wasitme                    # 默认从分支分叉点对照到当前工作区
```

用 `npx wasitme help` 查看全部命令，用 `npx wasitme help demo` 查看演示选项。

<details>
<summary><strong>全局安装、固定项目版本或离线安装</strong></summary>

### 安装方式

全局安装后可以直接运行下文中的 `wasitme` 命令，也可以给每条命令加上 `npx` 前缀。要在项目中固定版本，运行 `npm install -D --save-exact wasitme@1.13.0`。

```bash
npm install -g wasitme
wasitme --version
```

离线安装时，在安装包目录运行 `npm install -g --offline ./wasitme-1.13.0.tgz`。安装包包含中文 README、Schema、Action、Skill 和演示图片。项目内安装后可在 `node_modules/wasitme/` 下查看。

</details>

## 怎么看结果

| 终端提示 | JSON 判定值 | 购物车示例里的证据 |
| --- | --- | --- |
| **Branch only** · 仅当前分支失败 | `branch-only` | `cart total` 在本地连续失败两次，在基线上通过。先检查计价公式。 |
| **Also on base** · 基线也失败 | `also-on-base` | `legacy tax rule` 在两个版本上报了相同的错。 |
| **Passed on retry** · 重试通过 | `retry-passed` | `cold cache` 首次运行写入缓存，第二次运行就通过了。 |
| **Inconclusive** · 无法判断 | `unknown` | 基线上缺少 `new discount` 这条新增的折扣测试。 |

<details>
<summary><strong>理解判定依据、选择基线和重跑用例</strong></summary>

试试 `npx wasitme demo --apply-tests-to-base`。WasItMe 会把当前测试文件复制到临时基线目录。折扣断言在两个版本上都失败了，判定也就变成了 **Also on base**。[查看最初的四种判定](docs/demo.svg)

演示得到预期结果时，命令返回 `0`。JSON 报告用 `runner: "demo"` 标识内置演示，`exitCode` 保留示例项目按策略计算的退出码。默认示例中，基线缺少折扣测试，因此报告里的值是 `2`。

<strong>怎样定位失败行并重跑用例</strong>

WasItMe 优先显示用例定义行。如果堆栈指向同文件中的另一行，报告也会标出失败行。缺少定义位置时，会采用同文件里的堆栈位置。在自己的项目里，把 `Rerun` 后面的命令复制到原工作目录执行，即可按完整用例名复跑。Vitest 还会使用可用的定义行，Jest 使用 `--runTestsByPath` 精确匹配文件路径。

有基线时，WasItMe 会检查已提交及本地的测试文件改动，包括未跟踪文件。演示里的 `math.test.js` 追加了新用例，所以购物车测试旁会提示文件改过。定义行或失败行本身有变动时，报告会单独标注。Git 识别出的重命名会显示旧路径。用例匹配仍要求相对路径和完整名称一致，因此移动后的测试可能无法判断。

<strong>如何选择基线、判断两次失败是否相同</strong>

默认依次查找 `origin/HEAD`、`origin/main`、`main`、`origin/master`、`master`，取第一个可用引用和 `HEAD` 的共同祖先作为基线。用 `--base <ref>` 可直接指定某次提交。如果 CI 使用浅克隆，需要先拉取足够的提交历史。

当前工作区的失败文件默认重试一次，可用 `--retries` 设置为 1 到 5 次。基线默认跑一轮，可用 `--base-retries` 指定在同一临时工作树里额外跑 0 到 5 轮。基线上同一用例时过时败、报错变化、缺失或被跳过时，结果为 **Inconclusive**。

WasItMe 按相对路径和测试全名匹配用例，去掉堆栈、终端颜色和工作目录前缀后，比较第一条有效错误信息。报错相同不一定意味着根因相同。基线默认运行自己的测试。

</details>

## 功能

<details>
<summary><strong>按排查目标查找命令</strong></summary>

| 想排查什么 | 在目标项目里运行 | 重点看什么 |
| --- | --- | --- |
| 未提交的改动让哪些测试失败了？ | `wasitme --base HEAD` | [本地失败、在 `HEAD` 通过的用例](#怎么看结果) |
| 哪些测试依赖我改过的文件？ | `wasitme --changed --base HEAD` | [关联测试文件和实际运行范围](#按改动筛选测试) |
| 当前分支新增了哪些失败？ | `wasitme --only branch-only` | 默认对照分叉点，只显示基线上通过的失败用例 |
| 哪些测试反复出现重试才通过的情况？ | `wasitme history --flaky` | [多次记录中出现的不稳定候选用例](#本地测试历史) |
| 哪些失败可能相互关联？ | `wasitme --diagnose` | [错误分组和排查建议](#按相似错误分组) |
| 哪次提交引入了回归？ | `wasitme --bisect` | [每个用例最后通过和首次失败的提交](#找出首次失败的提交) |
| 新测试能复现我刚在本地修好的问题吗？ | `wasitme --verify-fix --base HEAD` | [在 `HEAD` 失败、在本地通过的断言](#验证修复) |
| PR 里该贴哪些结果？ | `wasitme --markdown` | [按判断结果分组的摘要](#报告与-ci) |
| 让编程助手先看哪里？ | `wasitme --agent --base HEAD` | [优先排查的用例和 MCP 工具](#接入-codex-和-claude-code) |

WasItMe 默认重跑一次失败的测试文件。首轮全部通过时，会跳过基线对照。想只看本地新增的回归，可以运行 `npx wasitme --base HEAD --only branch-only`。`--only` 控制显示范围，`--fail-on` 控制退出码。[退出码与 CI 策略](#报告与-ci)

查看[兼容性实测报告](docs/compatibility.md)，了解 Vue Core、Pinia、Zod、Redux 和 Playwright 示例中所选的 792 个测试、基线耗时及复现步骤。

</details>

<details>
<summary><strong>测试框架、项目配置与环境诊断</strong></summary>

WasItMe 会自动识别所选包的测试框架。工具先看 `scripts.test` 开头的命令，再看框架配置文件或 `jest` 字段，最后看声明的依赖。若某一步匹配到多个框架，请用 `--runner vitest`、`--runner jest` 或 `--runner playwright` 指定。找不到线索时，默认使用 Vitest。可运行 `wasitme init` 保存[项目默认配置](#项目默认配置)。

<strong>筛选用例、调整重试次数或使用项目测试脚本</strong>

```bash
wasitme --base-retries 2 --timeout 60    # 基线最多跑三轮，每轮限时 60 秒
wasitme --base origin/main -- pnpm test  # 与本地 origin/main 指向的提交对比
wasitme --retries 2 -- vitest run src/cart.test.ts -t subtotal
wasitme --base HEAD -- jest src/cart.test.js -t subtotal
wasitme --runner jest -- npm test -- src/cart.test.js
```

直接传入 `-- jest`、`-- playwright test` 或 `-- vitest run` 时会选择对应框架。文件名请放在框架选项之前，便于重试时替换。集成测试使用 Jest 30.5.2、Playwright Test 1.66.1 和 Vitest 4.1.12。项目测试的 JSON 报告通过 `runner` 字段记录所选框架，取值为 `jest`、`playwright` 或 `vitest`。

WasItMe 为 Jest 添加 `--ci`，避免自动写入新快照。请使用单次运行的命令，让 WasItMe 管理报告格式和输出文件。监听模式、更新快照和 Jest 的 `--onlyChanged` 会与对照流程冲突。按改动筛选测试时，把 `--changed` 放在分隔符前传给 WasItMe。

如果测试脚本只运行一次且能转发参数，可以用 `-- npm test`、`-- pnpm test` 或 `-- yarn test`。WasItMe 会识别以 `vitest`、`jest` 或 `playwright test` 开头的 `test` 脚本。脚本使用包装命令或环境变量前缀时，请显式指定框架，例如 `wasitme --runner jest -- pnpm test`。

### Playwright Test

在 WasItMe 源码目录执行 `npm run demo -- --runner playwright --diagnose`。购物车演示只用测试框架，无需浏览器。运行页面测试时，按目标项目平时的方式准备好 `@playwright/test`、浏览器和服务。

```bash
wasitme --base HEAD -- playwright test tests/cart.spec.ts --project=chromium -g subtotal
wasitme --changed --runner playwright --record
wasitme --verify-fix --base HEAD --runner playwright -- npm test
```

请为各个 project 设置唯一名称。报告会区分项目和嵌套测试组，复现命令会定位文件、项目和标题。WasItMe 管理重试、JSON 报告和临时输出，关闭快照更新，将符合预期的失败视为跳过。缺少浏览器时会报告对照不完整。UI 模式、分片、自定义报告器参数和框架重试参数与对照流程冲突。Action 使用 `runner: playwright`，项目配置使用 `"runner": "playwright"`。

### 诊断项目环境

在目标项目运行 `wasitme doctor`，或用 `wasitme doctor --workspace @shop/web --runner jest --base HEAD --json` 指定子包、框架和基线。命令会检查运行环境、Git 根目录、项目配置、基线引用、运行目录、已安装的测试框架入口和声明的本地依赖链接。检查过程只读，省去启动测试和创建临时检出的步骤。实际对照时还会比较两边的包清单和锁文件。

全部检查通过时退出码为 0，任一检查失败时为 2。诊断 JSON 包含 `version`、`exitCode` 和 `checks`，每项记录 `name`、`ok`、`message`。测试报告使用独立的版本化协议。

| 失败项 | 排查方法 |
| --- | --- |
| `configuration` | 修改 `wasitme.config.json` 中提示的选项，或用 `--no-config` 跳过项目配置。 |
| `baseline` | 拉取目标分支历史，再用 `--base` 指定基线。排查未提交的改动时可用 `--base HEAD`。 |
| `runner` | 核对框架选择并安装目标项目的测试依赖。 |
| `dependencies` | 检查报错中指定的包和已安装的工作区链接。 |

## 项目默认配置

在终端运行 `wasitme init`，按提示选择框架、基线、重试次数和失败策略。确认 JSON 后，工具会在 Git 根目录创建 `wasitme.config.json`，从子包运行也一样。已有文件和符号链接会受到保护。即使配置已存在，也可用 `--dry-run` 预览新配置。

```bash
wasitme init --dry-run --json
wasitme init --yes --runner vitest --retries 2 --retry-workers auto
```

使用 `--yes`、`--json`、`--dry-run` 或重定向输入输出时会跳过交互。初始化先检查根目录，缺少线索时再检查工作区成员。无法识别或匹配多个框架时，请传入 `--runner`。成功时 JSON 包含 `path`、`config` 和 `written`，失败时返回 `error` 和退出码 2。

所有配置项均为可选项，进入子包运行时也会生效。需要编辑器补全时，可用 `$schema` 指向[配置 Schema](docs/config.schema.json)。例如在项目内安装 CLI 后可添加 `"$schema": "./node_modules/wasitme/docs/config.schema.json"`。

```json
{
  "runner": "vitest",
  "base": "origin/main",
  "retries": 2,
  "retryWorkers": "auto",
  "baseRetries": 1,
  "timeout": 60,
  "failOn": "branch-only,unknown"
}
```

命令行参数和 Action 输入优先。直接指定 `jest`、`playwright` 或 `vitest` 命令时采用对应的测试框架。省略 `base` 可自动选择分叉点。验修模式使用独立的退出规则，忽略配置中的 `failOn`。用 `--no-config` 可在本次运行中跳过配置文件。

</details>

<details>
<summary><strong>按改动筛选测试、工作区与性能</strong></summary>

## 按改动筛选测试

在 WasItMe 源码目录运行 `npm run demo -- --changed`。演示只改动 `cart.js`，因此会运行导入它的 `math.test.js`，跳过 `tax.test.js` 里无关的历史失败。

```bash
wasitme --changed --base HEAD
wasitme --changed --bisect -- vitest run src/cart.test.ts
wasitme --changed --verify-fix --base HEAD -- jest -t subtotal
wasitme --changed --workspace @shop/web --json -- pnpm test
```

WasItMe 在启动测试前解析基线，默认比较分叉点与当前工作区，包含已暂存、未暂存和未被忽略的未跟踪文件。只看本地改动时用 `--base HEAD`。首轮将基线 SHA 传给 Vitest 的 `--changed`、Playwright 的 `--only-changed` 或 Jest 的 `--changedSince`。重试、基线对照和二分定位会直接运行需要比较的测试文件。Jest 支持用 `-t` 筛选用例名。传入文件路径会让 Jest 关闭改动筛选，因此显式路径和 `--changed` 需二选一。

| JSON 字段 `changed.mode` | 实际运行范围 |
| --- | --- |
| `related` | 测试框架根据依赖图选取测试文件。动态导入和运行时读取的文件可能漏选，需要完整检查时可省略 `--changed`。 |
| `full` | 按选定的工作区和框架筛选条件运行完整范围。`changed.reason` 会说明原因，例如文件删除、共享配置变化、Git 路径转义、基线不在 `HEAD` 祖先链上，或 Jest、Playwright 包外文件发生改动。 |
| `none` | 工作区与基线一致，跳过测试进程。 |

`changed.files` 列出相对 Git 根目录的改动路径，`changed.testFiles` 列出首轮报告中包含用例的测试文件，路径相对测试运行目录。工作区无改动或框架成功筛选出零个关联测试时，失败归因模式返回 0。`--verify-fix` 需要实际执行用例，这两种情况都会返回 2。GitHub Action 可设置 `changed: 'true'`，并结合 `changed-mode` 和 `total` 判断运行范围。

## npm 和 pnpm 工作区

在 WasItMe 源码目录运行 `npm run demo -- --workspace @shop/web`。演示只修改 `@shop/core` 的计价逻辑，`@shop/web` 里原有的测试在本地算出 7，在基线上算出 12。追加 `--verify-fix`，可以用新增的回归测试验证修复。

在自己的仓库中，可以按完整包名或相对 Git 根目录的路径选择一个包，也可以直接进入子包目录运行 WasItMe。

```bash
wasitme --workspace @shop/web --base HEAD
wasitme --workspace packages/web --verify-fix --base HEAD -- vitest run cart.test.js
wasitme --workspace @shop/web --json -- pnpm test
```

测试筛选路径和报告中的文件位置以所选子包为准。`--report` 的保存路径相对命令调用目录。在根目录省略 `--workspace` 时，测试范围由根目录的框架配置决定。找不到目标包或匹配到多个包时，工具会在启动测试前以退出码 2 结束。

在 Git 根目录的 `package.json` 中声明 `workspaces`，或在 `pnpm-workspace.yaml` 中声明 `packages` 列表。WasItMe 使用 `packages/*`、`apps/**` 和 `!apps/legacy` 等 Git 通配规则匹配已跟踪和未被忽略的包清单。支持 `{apps,packages}/*` 这样的非嵌套花括号选项，每条规则最多展开为 256 条路径。在 pnpm 分行列表或单行数组中请给这类路径加引号。当前支持单个工作区根目录和无 YAML 别名的路径列表。工具会沿每个子包的父目录查找安装在中间层的依赖。

### 查看耗时与重复比较

排查失败时，可以连续运行两次 `wasitme --workspace @shop/web --base HEAD --timings --cache`。`--timings` 除了记录每轮测试耗时，还会在终端、Markdown 和 JSON 的 `stages` 中显示工作区发现、Git 操作、依赖准备、测试覆盖和清理等实际执行的阶段。搭配 `--quiet` 可精简输出。

用 `--cache` 显式开启同一基线提交的工作区依赖复用。每次对照都会重新检出源码。WasItMe 检查包清单和锁文件，对比文件内容和权限，删除残留文件并重建链接。为控制内存用量，超过 2 MiB 的文件每次重新复制。启用工作区缓存的报告会在 `cache.reusedFiles` 和 `cache.copiedFiles` 中记录复用和复制的文件数。

系统临时目录下的 `wasitme-v1-<uid>` 会为每个仓库保留一份依赖。运行 `wasitme cache status` 查看当前仓库已保存的文件数和逻辑字节数，运行 `wasitme cache clear` 清理该仓库的缓存。运行中的比较使用独立目录，结束时可重新写入缓存。

使用 `--bisect --cache` 时，二分查找的每个兼容提交在通过相同校验后都可以复用基线依赖。缓存计数汇总本次对照中所有检出目录的复用和复制次数。每次探测仍使用对应提交的源码执行测试。

```bash
wasitme --retry-workers auto --timings
wasitme --retry-workers 2 --cache --bisect --workspace @shop/web
```

`--retry-workers` 通过框架原生参数设置重试、基线和二分探测的 worker 上限。`auto` 使用 Node 检测到的可用并行度，也可传正整数。每一轮都会按剩余测试文件数收缩上限。首次运行使用项目自身配置。若脚本已设置 worker 参数或 Jest 的 `--runInBand`，可省略此选项，全程沿用框架设置。JSON 的 `stages[].workers` 和 `--timings` 会列出各轮请求的上限。项目配置使用 `retryWorkers`，Action 使用 `retry-workers`。

在本仓库运行 `npm run bench`，可对比五个不同提交在默认和热缓存模式下的准备耗时、清理耗时和检出目录占用。基准使用 npm 和 pnpm 两种布局、32 个包和 4,096 个依赖文件，还用四个各等待 250 ms 的独立 Vitest 文件比较单 worker 和自动并行的重试耗时。各项均取五轮中位数。

</details>

<details>
<summary><strong>定位首次失败的提交和验证修复</strong></summary>

## 找出首次失败的提交

运行 `npx wasitme demo --bisect --quiet`。演示里有 8 个提交，第 5 个把乘法改成了加法，WasItMe 检查其中 4 个就能定位这次改动。临时仓库每次生成的提交 ID 都会变化。

```text
Bisect  4 of 8 first-parent commits checked
Branch only  1
  cart total  ·  math.test.js:5
    Last good  3943b745
    First bad  db39e2a3
    Commit  Add price and quantity in the cart total
    Author  WasItMe Demo
```

在自己的项目里，沿 `HEAD` 的第一父链选一个已知通过的提交作为基线。下面假设 `HEAD~8` 通过。定位后，把报告里两次提交的 ID 依次代入 `git diff <last-good> <first-bad>`，就能查看引入失败的改动。

```bash
wasitme --bisect --base HEAD~8 -- vitest run src/cart.test.ts -t subtotal
wasitme --bisect --base HEAD~8 --apply-tests-to-base --json -- jest src/cart.test.js
```

只有 `branch-only` 用例进入二分查找。WasItMe 先在临时目录复测已提交的 `HEAD`，再分别定位每个用例。多个用例共用同一提交的测试结果。基线和每个用作判断依据的提交都要至少跑两轮并得到一致结果，可用 `--base-retries` 增加次数。排查新增的回归测试时，加上 `--apply-tests-to-base` 可将当前测试文件复制到每次检出中。`--verify-fix` 需单独运行。

二分查找假设用例从通过变为持续失败，且归一化后的报错一致。沿第一父链查找时，结果可能指向引入问题的合并提交。如果问题曾修复又复发，请从最近一次已知通过的提交开始查找。JSON 中的 `bisect.commitCount` 表示基线之后的提交数，`bisect.checkedCommits` 表示实际尝试检查的不同提交数。每个用例的检查记录见 `failures[].bisect.probes`。

| 状态 | 判断依据 |
| --- | --- |
| `found` | 最后通过的 `lastGood` 和首次失败的 `firstBad.sha` 相邻。提交标题和作者见 `firstBad.subject` 与 `firstBad.author`。 |
| `working-tree` | 已提交的 `HEAD` 上测试通过。可检查本地改动和环境差异。 |
| `inconclusive` | 结果矛盾或无法确定分界。查看 `reason`、`lastGood` 和可用的 `knownBad`。 |

遇到测试缺失、报错不同或依赖配置不兼容时，工具会尝试检查相邻提交。单个用例跳过 8 个提交后停止查找。定位结果为 `inconclusive` 时会记录诊断并以退出码 2 结束。成功定位后按 `--fail-on` 决定退出码。

如果提示基线不在第一父链上，运行 `git log --first-parent --oneline`，从列表中选一个测试通过的提交。浅克隆需要先补齐历史。使用 `--base HEAD` 时，搜索区间里没有更早的提交，只能检查本地改动。

## 验证修复

运行 `npx wasitme demo --verify-fix`。旧版购物车把单价和数量相加。买两件单价 2 元的商品，两种算法都得到 4 元。新用例改为买四件单价 3 元的商品，基线算出 7 元，修复后算出 12 元。

在自己的项目里，选中回归测试，并将基线指向仍有问题的提交。

```bash
wasitme --verify-fix --base HEAD -- vitest run src/cart.test.ts -t subtotal
wasitme --verify-fix --base HEAD -- jest src/cart.test.js -t subtotal
wasitme --verify-fix --base HEAD^ --base-retries 1 --json -- vitest run src/cart.test.ts
```

`--verify-fix` 会重跑首次实际执行的用例，包括通过的用例，再把选中的当前测试文件复制到临时基线。单独使用 `--apply-tests-to-base` 时，沿用失败归因流程，只复制持续失败用例所在的测试文件。两种模式都支持 `*.test.*` 和 `*.spec.*` 形式的独立 JS 或 TS 测试文件，包括 JSX、TSX 和 CJS/ESM 变体。遇到符号链接或其他文件名会报告 `apply-tests` 诊断。业务代码、fixture 和辅助模块取自基线。

| 基线 | 当前 | 验证结果 |
| --- | --- | --- |
| 断言失败 | 通过 | `verified-fix` · 已验证修复 |
| 通过 | 通过 | `not-reproduced` · 未复现 |
| 断言失败 | 失败 | `still-failing` · 仍然失败 |
| 通过 | 失败 | `introduced-failure` · 当前引入失败 |
| 对照不完整或结果不稳定 | | `unknown` · 无法判断 |

Jest 还支持 `__tests__` 目录下的 JS 或 TS 测试文件。验证修复时，基线失败需要 Vitest 明确的 `AssertionError:` 报错、Jest 的 `matcherResult` 断言记录或 Playwright 单条明确的 `expect(...).to...` 断言。导入缺失、基线运行时异常、重跑时跳过、基线结果不稳定或 Jest 内部重试都会得到 `unknown`。首次跳过的用例（包括被 `-t` 过滤的用例）不参与对照，全部跳过时返回 2。

至少一条用例验证修复，且其余实际执行的用例两边都通过时，退出码为 **0**。没有复现问题或当前仍有失败时返回 **1**。无法判断或运行异常时优先返回 **2**。

JSON 的 `appliedTests` 列出已复制的路径。验证修复时查看 `verification` 和 `exitCode`，每条记录含 `runs.current`、`runs.base` 和 `reproduce`。v1 的 `summary` 和 `failures` 仍记录首次失败的归因结果。`--only` 和 `--fail-on` 仅用于失败归因。

</details>

<details>
<summary><strong>追踪不稳定测试和归类相似报错</strong></summary>

## 本地测试历史

在 WasItMe 源码目录运行 `npm run demo -- history --flaky`。演示会在临时仓库记录两次运行。两次运行中，`cold cache` 都在首次执行时失败，重试后通过。演示结束时会自动清理记录。

在自己的项目里，给需要保存的每次运行加上 `--record`。可以从仓库内任意目录查询历史。

```bash
wasitme --record --base HEAD
wasitme history
wasitme history --flaky
wasitme history --regressions --limit 5 --json
wasitme history --trend --limit 10
wasitme history clear  # 删除本仓库所有 worktree 共享的运行记录
```

- `history` 按时间从新到旧列出运行摘要。`--regressions` 逐次列出 `branch-only` 用例和对应提交。如果 `--bisect` 找到了首次失败的提交，也会一并显示。
- `--flaky` 按测试框架、相对 Git 根目录的文件路径和完整用例名分组。至少两次独立记录中出现 `retry-passed` 的用例才会入选。计数表示出现该现象的运行次数。每次选取的测试范围可能不同，因此无法据此推算失败率。
- `--trend` 按时间从早到晚展示最近 N 次记录的分支回归数，包含零次回归的运行。比较时请结合框架、子包、运行模式和用例总数判断。
- `--limit N` 限制汇总后的显示条数，默认 10 条。`history --json` 返回独立的 v1 对象，包含 `view`、`recordedRuns` 和对应的数组（`runs`、`flaky`、`regressions` 或 `trend`）。`history clear --json` 用 `cleared` 返回删除条数。

WasItMe 在 `<git-common-dir>/wasitme-history-v1` 下保留最近 100 条摘要。同一仓库的多个 worktree 共享记录，各个独立克隆的历史互相隔离。记录包含提交 ID、运行设置、统计、耗时、退出码、诊断码，以及 `--only` 筛选前的失败用例路径、名称和判定结果，省略原始错误、日志和命令参数。写入成功时，测试 JSON 会增加 `recordedAt` 字段。写入失败会保留分析结果，返回退出码 2 和 `history-write` 诊断。

## 按相似错误分组

```bash
wasitme --diagnose --html findings.html
wasitme --diagnose --only branch-only,unknown --json
```

`--diagnose` 对 `--only` 筛选后的首次失败用例分组，按组内用例数从多到少排列。展开 HTML 报告的 **Failure patterns** 可跳转到每个用例。排查建议结合错误类型、判定结果、测试行改动和共同的首次失败提交生成。判断是否存在共同根因时，请核对各用例证据。退出策略仍按原始判定执行。

JSON 的 `diagnosis[].members` 是 `failures` 数组中从零开始的索引。`match` 取值为 `exact`、`normalized` 或 `single`。归一化忽略非断言错误里的 ISO 时间戳和 UUID，保留断言值、状态码和端口号。缺失错误信息的用例各自单列。在 Action 中设置 `diagnose: 'true'` 可将分组写入摘要。

</details>

<details>
<summary><strong>终端、HTML 与 JSON 报告 · CI 退出码</strong></summary>

## 报告与 CI

运行 `npx wasitme demo -i`，或在目标项目运行 `wasitme -i`。输入 `/tax` 按用例名、文件或判定结果搜索，输入 `/` 恢复列表。输入编号可查看每次尝试、报错和复现命令。按 `q` 或直接回车退出。交互浏览需要终端和常规输出模式，使用 `--only` 筛选后的报告，浏览时无需重跑测试。

运行 `npx wasitme demo --html report.html`。离线打开单文件报告，即可搜索用例和文件、筛选判定结果、查看每次运行的证据并复制复现命令。加 `--bisect` 可查看首次失败的提交。在自己的项目里，用 `wasitme --record --html history.html` 查看匹配用例在历史中重试通过的次数。文件中含错误信息和命令参数，分享前请检查内容。输出路径相对命令调用目录，需指定新文件。

```bash
wasitme --only branch-only,unknown        # 集中查看需要排查的用例
wasitme --fail-on branch-only             # 新增失败或运行异常时阻止 CI 通过
wasitme --fail-on branch-only,unknown     # 无法判断时也阻止通过
wasitme --verbose                         # 展开各阶段耗时和完整的归一化报错
wasitme --quiet --no-color                # 隐藏进度，查看纯文本摘要
wasitme --markdown                        # 输出不含原始报错的 PR 摘要
wasitme --report findings.md -- npm test  # 同时将 Markdown 保存到新文件
wasitme --html report.html --json > results.json
wasitme --json > results.json             # 导出基线提交、重试记录和报错
```

运行进度写入标准错误流。在 GitHub Actions 的步骤中使用 `--github` 可生成下文所述的摘要、源码标注和步骤输出。

- `--only` 支持 `branch-only`、`also-on-base`、`retry-passed` 和 `unknown`，作用于终端、HTML、Markdown 和 JSON 的用例详情。退出码按完整分析结果计算。筛选后的 JSON 还包含 `totalFailures` 和 `only`。
- `--quiet` 隐藏进度并精简终端报告，`--verbose` 展开每轮耗时和不同报错，两者互斥。`--no-color` 关闭终端颜色，重定向输出时自动使用纯文本。
- JSON 用 `durationMs` 记录总耗时，进入基线对照时还会记录 `baseRef` 和 `baseMode`。每个失败用例都带有复现命令参数数组 `reproduce`。有源码位置时，`line`、`column`、`locationKind` 和 `failureLine` 表示定位信息。`fileChange` 表示文件状态，`previousFile` 记录重命名前的路径，`changedLines` 只列出与改动重合的定义行和失败行。
- JSON 中的 `stages` 记录每轮测试进程的耗时。每个失败用例的 `runs.current` 和 `runs.base` 分别记录当前工作区与基线上的状态、归一化报错和测试框架提供的用例耗时（毫秒）。无法判断时可查看 `reasonCode` 和 `reason`，运行诊断信息在顶层 `problems` 中。
- 测试套件异常只影响对应文件。重名仅在需要对照该用例时触发退出码 2，验修模式也会对照通过的用例。其他名称唯一的失败用例可继续对照。全局运行错误会中止对照。
- `--timeout` 为每轮测试单独计时，包括重试和基线对照。取值为 1 到 2147483 的整数秒，默认不限时。运行测试时发生超时或收到 SIGINT、SIGTERM 信号，WasItMe 会终止测试进程组并清理临时工作树。

默认策略 `--fail-on any` 关注全部失败。也可传入与 `--only` 相同的分类名列表，用逗号分隔。策略会检查全部失败，包括筛选后隐藏的用例。例如指定 `--fail-on branch-only` 后，即使存在历史失败、重试通过或基线缺少用例，仍可能返回 0。

| 退出码 | 含义 |
| --- | --- |
| `0` | 没有命中策略的失败，也没有运行异常。 |
| `1` | 至少一个失败命中策略，默认包括重试后通过的用例。 |
| `2` | 策略选中的 `unknown` 或任何运行异常，包括参数无效、套件异常和报告写入失败。优先级高于 1。 |

### 比较两次报告

```bash
wasitme --save-json before.json
wasitme --previous before.json --save-json after.json --html comparison.html
```

两次运行应选择相同的测试范围。`--previous` 要求传入 v1 测试报告，且测试框架、工作区路径和修复验证模式一致。`delta` 用本次的完整统计减去前次统计，展示筛选条件不会影响计数。测试范围缩小也可能使失败数下降。失败策略按本次运行判定。在 CI 中可将 JSON 作为工作流产物保存，比较前先下载上次报告。

### JSON 协议

`--json` 在标准输出中写入一个 JSON 对象。读取前先检查 `schemaVersion`。版本 1 允许增加字段和诊断码，消费方应兼容未知字段和诊断码。[JSON Schema（2020-12）](docs/report.schema.json)

- `summary` 始终统计首次运行的完整结果。`failed` 等于 `branchOnly + alsoOnBase + retryPassed + inconclusive`。请结合 `summary.failed`、`exitCode` 和 `failOn` 策略列表判断结果。选项无效时策略列表为空。
- `diagnostics` 用 `code`、`stage`、`message` 和可选的 `file`、`name` 描述运行异常。例如 `suite-error` 可定位到具体文件，`timeout` 标明超时阶段，`base-resolution` 表示基线解析失败。`problems` 保留相应的文本信息。用例也可能只有 `reasonCode`，运行过程本身正常。
- `reproduce` 是命令参数数组。检查内容后，运行首个元素指定的程序，其余元素按顺序逐个传参。报告含 `workspace` 时，在相对调用目录的 `workspace.cwd` 中执行。`workspace.path` 相对 Git 根目录，`workspace.name` 记录可用的包名。

</details>

<details>
<summary><strong>GitHub Actions · PR 检查与评论</strong></summary>

### 本地 GitHub Action

如果项目用 npm 管理依赖并已提交锁文件，可将下面的工作流保存为 `.github/workflows/wasitme.yml`。它会在项目目录旁安装 WasItMe，比较 PR 合并提交与目标分支的基线提交。新增回归、无法判断的用例或运行异常都会使检查失败。

```yaml
name: WasItMe
on: pull_request
permissions:
  contents: read
jobs:
  compare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          path: app
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
        working-directory: app
      - name: Install WasItMe
        run: npm install --prefix wasitme-tools --ignore-scripts --no-save wasitme@1.13.0
      - name: Compare tests with the PR base
        id: regression
        uses: ./wasitme-tools/node_modules/wasitme
        with:
          working-directory: app
          base: ${{ github.event.pull_request.base.sha }}
          fail-on: branch-only,unknown
          timings: 'true'
```

在工作区项目中，可在 `with` 下添加 `workspace: '@shop/web'` 选定子包。要指定测试文件，可添加 `command: '["vitest", "run", "cart.test.js"]'`。如果已将 WasItMe 源码单独检出到 `wasitme`，可跳过安装步骤，直接使用 `uses: ./wasitme`。

设置 `bisect: 'true'` 可在标注和步骤摘要中查看首次失败的提交。验证修复时指定回归测试，设置 `verify-fix: 'true'` 并省略 `fail-on`。参见[完整输入参数](action.yml)和源码里的 `.github/workflows/test.yml`。

如果 GitHub 检出的是 PR 的合并提交，它的第一父提交就是 PR 基线。此时搜索范围里只有合并提交本身。要定位 PR 内部的具体提交，请检出 `github.event.pull_request.head.sha`，再把 `base` 设为该分支第一父链上已知通过的提交。

Action 会生成 Markdown 步骤摘要，并标注测试断言或定义所在行。命中失败策略的用例标为错误，其余归因失败标为警告。可以读取 `steps.regression.outputs.exit-code`，结合 `failed`、`total`、`branch-only`、`also-on-base`、`retry-passed`、`inconclusive`、`verified-fixes` 和 `base-sha` 判断结果。退出码 1 或 2 会使步骤失败。需要在失败后读取输出时，给后续步骤加上 `if: always()`。

用 `save-json` 和 `html` 指定相对 `working-directory` 的新文件路径。把 `previous` 指向下载好的 JSON 报告，可在步骤摘要和 `branch-only-delta` 输出中查看回归数的变化。

在 GitHub.com 上对可信的同仓库 `pull_request` 工作流，为任务配置 `contents: read` 和 `pull-requests: write`。在一个任务的 `with` 下添加以下输入，WasItMe 会创建或更新一条带标记的 GitHub Actions 机器人评论。跨仓库 PR 和其他事件会跳过评论，API 异常时返回 2。建议同一 PR 的评论任务串行执行，避免并发更新。

```yaml
pr-comment: 'true'
github-token: ${{ github.token }}
```

</details>

<details>
<summary><strong>Codex 和 Claude Code · Skill、MCP 和精简报告</strong></summary>

## 接入 Codex 和 Claude Code

项目内安装后，复制 `node_modules/wasitme/skills/wasitme/SKILL.md`。Codex 使用 `.agents/skills/wasitme/SKILL.md`，Claude Code 使用 `.claude/skills/wasitme/SKILL.md`。打开新会话，通过 `$wasitme` 或 `/wasitme` 说明需要排查的测试范围和基线。

可在 `AGENTS.md` 或 `CLAUDE.md` 中加入以下说明。

> 本地修改后测试失败时，运行 `wasitme --base HEAD --agent`。按需追加 `--runner jest` 或 `--runner playwright`。即使退出码非零也要读取报告。优先检查仅在当前分支失败的用例，说明无法判断的原因，修复后重跑受影响的测试。

### 精简输出

```bash
wasitme --base HEAD --agent --save-json full.json
wasitme --verify-fix --base HEAD --agent -- vitest run src/cart.test.ts -t subtotal
```

`--agent` 输出单行 JSON。即使使用 `--only`，`failed`、`branchOnly`、`existing`（基线已有）、`retryPassed` 和 `unknown` 仍统计首次运行的全部失败。先看 `exitCode`、`diagnostics` 和存在时的 `changed.mode`，再按 `suggestedFocus` 定位优先排查的用例。验证修复时看 `verification` 中各类结果的数量，二分定位时看 `cases[].bisect.firstBad` 中的首次失败提交 SHA。

精简结果最多展示十个用例和五条诊断，超出部分分别计入 `omittedCases` 和 `omittedDiagnostics`。超过 240 个字符的名称和消息以 `…` 结尾。用 `--save-json` 指定新路径即可保存同一次运行的 v1 报告，包含每次尝试、错误，以及按需开启的耗时或诊断分组。需要全部失败详情时请省略 `--only`。

### 通过标准输入输出接入 MCP

按客户端选择一条命令。在可信的目标项目中启动服务，测试会执行工作区和所选 Git 版本中的代码。已全局安装时，可将 `npx -y wasitme@1.13.0 mcp` 换成 `wasitme mcp`。

```bash
codex mcp add wasitme -- npx -y wasitme@1.13.0 mcp
claude mcp add --transport stdio wasitme -- npx -y wasitme@1.13.0 mcp
```

| 工具 | 参数示例 | 结果 |
| --- | --- | --- |
| `check_failures` | `{"base":"HEAD","changed":true}` | 本地回归、已有失败、重试通过和无法判断的用例 |
| `verify_fix` | `{"base":"HEAD","workspace":"@shop/web"}` | 与存在缺陷的版本对照，验证修复 |
| `find_regression` | `{"base":"HEAD~8"}` | 从指定的已通过测试的第一父链祖先提交开始二分定位 |
| `get_flaky_tests` | `{"limit":5}` | 查询本地历史中至少两轮重试才通过的用例 |
| `get_test_summary` | `{"runner":"jest"}` | 重新运行对照，返回计数和诊断 |

除 `get_flaky_tests` 外，其他工具都会启动测试，支持 `base`、`workspace`、`runner`、`changed`、`retries`、`baseRetries`、`timeout`（每次执行的秒数上限）和 `record`。用 `record: true` 保存历史。归因和二分时可用 `applyTestsToBase` 将当前失败的测试文件复制到对照版本。需要指定文件或框架参数时使用 CLI。每条连接同时执行一个工具，取消后会停止测试并清理临时工作树。测试失败时读取 `exitCode`，工具参数校验失败或运行出现诊断时 `isError` 为真。

### 报告大小实测

在 Node 24 的四用例 demo 中，精简结果比去掉空白的 v1 JSON **少用 79%–84% 的 token**。仅统计 CLI 报告正文，去掉首尾空白后用 `tiktoken` 0.14.0 的 `o200k_base` 编码。每格依次列出 UTF-8 字节数和 token 数。

| 框架 | v1 JSON | 去掉空白的 v1 | `--agent` |
| --- | ---: | ---: | ---: |
| Vitest | 5,157 / 1,429 | 3,254 / 932 | 631 / 193 |
| Jest | 5,465 / 1,505 | 3,526 / 1,008 | 628 / 189 |
| Playwright Test | 5,934 / 1,680 | 3,959 / 1,175 | 635 / 190 |

在源码仓库运行 `npm run --silent demo -- --runner vitest --agent --save-json full.json > agent.json`。换成 `jest` 和 `playwright` 时分别使用新路径。用 `JSON.stringify(JSON.parse(text))` 去掉多余空白。每次运行的提交 ID 和耗时会有差异。

</details>

<details>
<summary><strong>依赖要求与临时工作区隔离</strong></summary>

## 适用范围与安全性

单包项目通过符号链接复用已安装的 `node_modules`。对于工作区，WasItMe 会将已安装的依赖克隆到临时检出目录，把内部链接重新指向基线中的包。第三方包通过 peer 依赖间接引用内部包时也能读取旧代码。依赖较多时需要额外时间和临时磁盘空间。工具只使用已安装的依赖和已有的构建产物。

两边的工作区成员、依赖配置、脚本和锁文件都需要一致，包括其他子包。`workspace:` 依赖需使用已安装的链接。注入式副本及 `file:`、`link:`、`portal:` 本地依赖会阻止对照。退出码为 2 时可查看 `diagnostics`。

请只在可信的项目和版本上运行。当 Git 元数据目录只读时，WasItMe 会创建读取原仓库 Git 对象的临时本地克隆，检出指定提交。两种检出方式都会共用本地环境、已安装的依赖以及测试调用的外部服务。

</details>

<details>
<summary><strong>参与贡献、运行测试和打包</strong></summary>

## 参与贡献

在 WasItMe 源码仓库根目录安装开发依赖并运行检查。

```bash
npm ci
npm test              # 测试 CLI、Git 对照、测试框架和 MCP
npm run test:package  # 用打包产物验证 npx、全局安装和项目内安装
```

修改内置演示后，用 `node bin/wasitme.js demo` 试跑本地代码。源码仓库还提供了使用不同测试框架、工作区和本地历史的购物车示例。

```bash
npm run demo                         # Vitest
npm run demo -- --only branch-only
npm run demo -- --runner jest
npm run demo -- --runner playwright
npm run demo -- --workspace @shop/web
npm run demo -- history --flaky
npm run --silent demo -- --base-retries 2 --json
```

要在其他项目中试用本地源码，可先运行 `npm link`，或进入目标项目运行 `node /path/to/WasItMe/bin/wasitme.js --base HEAD`。反馈问题时，请附上执行的命令、测试框架版本、Git 基线、预期判定和实际结果。最小复现示例有助于验证修复。

`npm pack` 保留本地文档链接，`npm run pack:release` 生成指向同版本 npm 文件的链接。

</details>

## 许可证

[MIT](LICENSE) © WasItMe contributors
