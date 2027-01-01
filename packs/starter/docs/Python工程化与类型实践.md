# Python 工程规范与最佳实践

> 来源：Python 官方文档（python/cpython：PEP 8、PEP 484、PEP 409、What's New 各版本）。
> 适用：Python 3.10+（`language: python`，`versionRange: >=3.10`）。

## 类型注解（PEP 484）

注解在运行期只写入 `__annotations__`，**不做自动类型检查**，需配合 mypy/pyright 才有约束力。

```python
def greeting(name: str) -> str:
    return "Hello " + name
```

- 公共 API 必须标注参数与返回类型；内部小函数可依赖推断。
- 用 `list[str]` / `dict[str, int]` 内建泛型（3.9+），不必从 `typing` 导入 `List`/`Dict`。
- 可选值写 `str | None`（3.10+），不要用 `Optional[str]` 混搭。
- 结构化数据优先 `@dataclass`（可变）或 `NamedTuple`（不可变、可解包）。

```python
from dataclasses import dataclass

@dataclass(frozen=True, slots=True)
class RetryPolicy:
    max_attempts: int = 3
    backoff_seconds: float = 0.5
```

## 异常处理与链接（PEP 3134 / PEP 409）

- 转换异常类型时必须用 `raise ... from err` 保留因果链，否则丢失原始堆栈。
- 明确要隐藏内部细节时用 `raise ... from None`：原始异常仍可从 `__context__` 取到，但不会显示在 traceback 中。

```python
try:
    value = config["timeout"]
except KeyError:
    raise ConfigError("missing timeout") from None
```

- **禁止**裸 `except:`；捕获具体异常类型。
- 不要用异常做常规控制流；用返回值或显式检查。
- 资源清理不要依赖异常分支，用 `with`。

## 上下文管理器与多资源

官方文档指出：多上下文管理应使用单个 `with` 语句（替代已移除的 `contextlib.nested()`），它在某个上下文抛异常时能更正确地终结其余上下文，且更快。

```python
with open("in.log") as infile, open("out.log", "w") as outfile:
    for line in infile:
        if "<critical>" in line:
            outfile.write(line)
```

Python 3.10+ 支持括号换行，长上下文列表可像 import 一样排版：

```python
with (
    open("a.txt") as a,
    open("b.txt") as b,
):
    ...
```

- 自定义上下文管理器用 `@contextlib.contextmanager` 或实现 `__enter__`/`__exit__`。
- 需要「非异常路径也执行」的清理，`try/finally` 与 `with` 等价，优先 `with`。

## 代码风格（PEP 8）

- 4 空格缩进，行长 ≤88（Black/Ruff 默认）或团队约定，禁止混用 Tab。
- 模块 `snake_case`、类 `PascalCase`、常量 `UPPER_SNAKE`、私有前缀 `_`。
- 导入顺序：标准库 → 第三方 → 本地，各组间空行；禁止通配导入 `from x import *`。
- 字符串格式化统一 f-string；日志用惰性 `%s` 占位（`logger.info("x=%s", x)`），避免提前求值。

## 依赖与虚拟环境

- 每个项目独立虚拟环境（`venv`/`uv`），禁止污染系统 Python。
- 锁定可复现依赖（`requirements.lock` / `uv.lock`），区分运行期与开发期依赖。
- 版本约束用兼容范围（`>=1.2,<2`），不用无界 `*`。

## 检查清单

- [ ] 公共 API 有类型注解，`list[str]` 内建泛型
- [ ] 异常转换用 `from err` / `from None`，无裸 `except:`
- [ ] 多资源用单个 `with`（3.10+ 括号换行）
- [ ] 遵循 PEP 8，无通配导入
- [ ] 独立虚拟环境 + 锁定依赖
- [ ] 日志用惰性占位符，不提前格式化
