# TypeScript 工程规范与严格类型实践

> 来源：TypeScript 官方文档（Handbook / tsconfig reference）、团队工程实践。
> 适用：TypeScript 5.x+（`language: typescript`，`versionRange: >=5.0`）。

## 严格模式基线

生产项目必须开启完整严格族，而不是只开 `strict`：

```json
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "skipLibCheck": true
  }
}
```

- `noUncheckedIndexedAccess`：数组/索引访问返回 `T | undefined`，强制处理越界——这是最高价值的开关之一。
- `exactOptionalPropertyTypes`：区分「属性缺失」与「属性为 `undefined`」，避免序列化与默认值歧义。
- `verbatimModuleSyntax`：强制 `import type` 显式化，保证单文件转译（esbuild/SWC）行为正确。

## 类型设计原则

- **用类型编码不变量**：字面量联合代替布尔标志堆叠，可辨识联合代替可选字段组合。
- 边界处验证，内部信任：外部输入（HTTP/文件/环境变量）用 schema 解析器（Zod 等）收窄，内部函数不重复校验。
- 避免 `any`；确实未知用 `unknown` 并在使用前收窄。
- 避免类型断言 `as` 绕过错误；需要时用类型守卫函数（`value is T`）。

```ts
type Result<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.value;
}
```

## 模块与导出

- 具名导出优先于默认导出：可重命名、可静态分析、重构友好。
- 避免循环依赖：用 `import type` 打断运行时环，或用依赖倒置（接口下沉到叶子模块）。
- 公共 API 显式标注返回类型，内部函数可依赖推断。

## 泛型与工具类型

- 泛型约束用 `extends` 收窄，避免无约束泛型导致内部全是 `unknown`。
- `satisfies` 校验形状同时保留字面量窄类型，优于 `as const` + 断言组合。

```ts
const ROUTES = {
  home: "/",
  kb: "/kb",
} satisfies Record<string, `/${string}`>;
```

## 错误处理

- 不要吞异常：`catch {}` 必须至少记录或转换为领域错误。
- 区分可恢复错误与编程错误；后者应快速失败。
- 异步并发用 `Promise.allSettled` 收集部分失败，而不是 `Promise.all` 整体拒绝。

## 常见陷阱

- `enum` 有运行时开销与语义陷阱，优先字面量联合或 `as const` 对象。
- `Object.keys` 返回 `string[]` 而非 `keyof T`，需要时显式窄化。
- 数值金额不用 `number` 做累加，用整数分或十进制库。
- 索引签名会削弱类型安全，优先 `Record<K, V>` 且 `K` 为字面量联合。

## 检查清单

- [ ] 严格族开关全开（含 `noUncheckedIndexedAccess`）
- [ ] 外部输入在边界处 schema 校验
- [ ] 无 `any`，未知用 `unknown` + 守卫
- [ ] 具名导出为主，公共 API 有显式返回类型
- [ ] 无静默 catch，错误转换为领域错误
