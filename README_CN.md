<div align="center">
  <h1>WasItMe</h1>
  <p><b>测试失败了，是我改坏的，还是之前就有问题？</b></p>
  <p><a href="README.md">English</a> · 中文</p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22.12%2B-387A4F?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12+" /></a>
  <a href="https://vitest.dev/"><img src="https://img.shields.io/badge/runner-Vitest-6E8427?style=flat-square&amp;logo=vitest&amp;logoColor=white" alt="Vitest" /></a>
  <a href="https://github.com/xia0ne/WasItMe/actions/workflows/test.yml"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-326E99?style=flat-square" alt="macOS and Linux" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/runtime_deps-0-12524E?style=flat-square" alt="Zero runtime dependencies" /></a>
</div>

<p align="center">
  <img src="docs/hero.svg" width="1000" alt="侦探猫查看四个失败的测试，只有购物车总价在基线上通过、在当前分支失败。" />
</p>

> 💡 四个测试都失败了，先查 **cart total（购物车总价）**。税费测试在基线上也失败，缓存测试重跑就过了，折扣测试则是这次新增的。[查看四种判断结果](docs/demo.svg)。

## 功能

- **对照 Git 基线**：先在当前目录运行 Vitest，连同未提交的改动一起测试。对持续失败的用例，再到临时 Git 工作树里验证。无需暂存改动或切换分支。
- **重跑失败文件**：只重跑包含失败用例的文件，找出重试后能通过的测试。首次运行全部通过时，直接结束。
- **定位并复现失败**：查看测试位置、相对基线的改动和单条复现命令，也可以生成适合贴进 PR 的 Markdown 摘要，或导出带执行记录和报错的 JSON。

## 快速开始

需要 macOS 或 Linux、Node.js 22.12+ 和 Git。当前预览版从源码运行。

**先试试演示**

```bash
git clone https://github.com/xia0ne/WasItMe.git
cd WasItMe
npm ci
npm run demo
```

演示会创建一个临时 Git 仓库，故意改错购物车的计算公式，跑一遍真实的 Vitest 测试，结束后自动清理。

运行 `npm run demo -- --only branch-only`，可以集中查看仅在当前分支失败的用例。终端会显示定义行和复现命令。

```text
Branch only  1
  cart total  ·  math.test.js:5
    Test file modified
    Current  failed → failed    Base  passed
    AssertionError: expected 7 to be 12 // Object.is equality
    Rerun  npx --no-install vitest run ./math.test.js:5 -t '^cart total$'
```

运行 `npm run --silent demo -- --base-retries 2 --json`，可以查看三轮基线测试的结果和耗时。

**用在自己的项目里**

在 WasItMe 目录运行 `npm link`，然后进入已安装 Vitest 的单包 Git 项目，按需选择一条命令：

```bash
wasitme                                  # 与当前分支的分叉点对比
wasitme --base HEAD                      # 只看未提交的改动
wasitme --base-retries 2 --timeout 60    # 基线最多跑三轮，每轮限时 60 秒
wasitme --base origin/main -- pnpm test  # 与本地 origin/main 指向的提交对比
wasitme --retries 2 -- vitest run src/cart.test.ts -t subtotal
wasitme --help
```

<details>
<summary><strong>不做全局链接，或使用项目里的测试脚本</strong></summary>

也可以进入要检查的项目，直接运行 `node /path/to/WasItMe/bin/wasitme.js`。WasItMe 尚未发布到 npm。

默认执行 `vitest run`。如果项目的测试脚本只运行一次 Vitest 且能转发参数，也可以用 `-- npm test`、`-- pnpm test` 或 `-- yarn test`。文件名请放在 Vitest 选项之前，方便重试时替换。报告格式和输出文件由 WasItMe 设置。

</details>

## 怎么看结果

| 终端提示 | 演示里发生了什么 |
| --- | --- |
| **Branch only** · 仅当前分支失败 | `cart total` 每次都算出 7，预期是 12。基线上的同一测试通过了。 |
| **Also on base** · 基线也失败 | `legacy tax rule` 在两个版本上报了相同的错。 |
| **Passed on retry** · 重试通过 | `cold cache` 第二次运行就通过了，可能是偶发问题。 |
| **Inconclusive** · 无法判断 | 基线上没有 `new discount` 这个新测试。用例被跳过、每次报错不同，也可能导致无法判断。 |

WasItMe 优先显示 Vitest 提供的用例定义行。如果堆栈指向同文件中的另一行，报告也会标出失败行。缺少定义位置时，会采用同文件里的堆栈位置。在自己的项目里，把 `Rerun` 后面的命令复制到原工作目录执行，即可按完整用例名和可用的定义行复跑。

有基线时，WasItMe 会检查已提交及本地的测试文件改动，包括未跟踪文件。演示里的 `math.test.js` 追加了新用例，所以购物车测试旁会提示文件改过。定义行或失败行本身有变动时，报告会单独标注。Git 识别出的重命名会显示旧路径。用例匹配仍要求相对路径和完整名称一致，因此移动后的测试可能无法判断。

<details>
<summary><strong>如何选择基线、判断两次失败是否相同</strong></summary>

默认依次查找 `origin/HEAD`、`origin/main`、`main`、`origin/master`、`master`，取第一个可用引用和 `HEAD` 的共同祖先作为基线。用 `--base <ref>` 可直接指定某次提交。如果 CI 使用浅克隆，需要先拉取足够的提交历史。

当前工作区的失败文件默认重试一次，可用 `--retries` 设置为 1 到 5 次。基线默认跑一轮，可用 `--base-retries` 指定在同一临时工作树里额外跑 0 到 5 轮。基线上同一用例时过时败、报错变化、缺失或被跳过时，结果为 **Inconclusive**。

WasItMe 按相对路径和测试全名匹配用例，去掉堆栈、终端颜色和工作目录前缀后，比较第一条有效错误信息。报错相同不一定意味着根因相同。基线只运行自己的测试。

</details>

## 报告与 CI

```bash
wasitme --only branch-only,unknown        # 集中查看需要排查的用例
wasitme --verbose                         # 展开各阶段耗时和完整的归一化报错
wasitme --quiet --no-color                # 隐藏进度，查看纯文本摘要
wasitme --markdown                        # 输出不含原始报错的 PR 摘要
wasitme --report findings.md -- npm test  # 同时将 Markdown 保存到新文件
wasitme --json > results.json             # 导出基线提交、重试记录和报错
```

运行进度写入标准错误流。WasItMe 不会自动向 GitHub 发送报告。

- `--only` 支持 `branch-only`、`also-on-base`、`retry-passed` 和 `unknown`，作用于终端、Markdown 和 JSON 输出。退出码按完整分析结果计算。筛选后的 JSON 还包含 `totalFailures` 和 `only`。
- `--quiet` 隐藏进度并精简终端报告，`--verbose` 展开每轮耗时和不同报错，两者互斥。`--no-color` 关闭终端颜色，重定向输出时自动使用纯文本。
- JSON 用 `durationMs` 记录总耗时，进入基线对照时还会记录 `baseRef` 和 `baseMode`。每个失败用例都带有复现命令参数数组 `reproduce`。有源码位置时，`line`、`column`、`locationKind` 和 `failureLine` 表示定位信息。`fileChange` 表示文件状态，`previousFile` 记录重命名前的路径，`changedLines` 只列出与改动重合的定义行和失败行。
- JSON 中的 `stages` 记录每轮测试进程的耗时。每个失败用例的 `runs.current` 和 `runs.base` 分别记录当前工作区与基线上的状态、归一化报错和 Vitest 提供的用例耗时（毫秒）。无法判断时可查看 `reasonCode` 和 `reason`，运行诊断信息在顶层 `problems` 中。
- 测试套件异常只影响对应文件，重名只影响有歧义的用例。WasItMe 会继续对照其他失败用例，并以退出码 2 结束。全局运行错误会中止对照。
- `--timeout` 为每轮测试单独计时，包括重试和基线对照。取值为 1 到 2147483 的整数秒，默认不限时。运行测试时发生超时或收到 SIGINT、SIGTERM 信号，WasItMe 会终止测试进程组并清理临时工作树。

| 退出码 | 含义 |
| --- | --- |
| `0` | 没有测试失败。 |
| `1` | 首次运行有失败，且每个失败都有明确结果，包括重试后通过的用例。 |
| `2` | 至少一个用例无法判断，或测试运行、命令参数有问题。 |

## 适用范围与安全性

WasItMe 通过符号链接复用已安装的 `node_modules`。如果项目声明了工作区、使用本地依赖链接，或两边的依赖配置不同，工具会跳过基线对照。锁文件和脚本需要一致。同一文件内有重名用例、测试初始化失败或缺少报告时，也可能无法可靠判断。

请只在可信的项目和版本上运行。临时工作树会隔离 Git 跟踪的文件，但两边的测试仍共用本地环境、已安装的依赖以及测试调用的外部服务。

在 WasItMe 目录运行 `npm test`，可验证报告解析和命令行行为。
