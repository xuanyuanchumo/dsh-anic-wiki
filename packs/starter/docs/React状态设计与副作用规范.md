# React 规范与最佳实践

> 来源：React 官方文档（reactjs/react.dev：`learn/escape-hatches.md`、`learn/synchronizing-with-effects.md`、`learn/you-might-not-need-an-effect.md`）。
> 适用：React 18 / 19（`language: typescript`，`versionRange: >=18.0`，`environment: browser`）。

## 核心原则：Effect 只用于与外部系统同步

官方文档明确：**不要在 Effect 里派生状态**。若某个值能从既有 state 或 props 算出来，就在渲染期间直接算。

```jsx
function Form() {
  const [firstName, setFirstName] = useState('Taylor');
  const [lastName, setLastName] = useState('Swift');

  // 避免：冗余 state + 不必要的 Effect
  // const [fullName, setFullName] = useState('');
  // useEffect(() => { setFullName(firstName + ' ' + lastName); }, [firstName, lastName]);

  const fullName = firstName + ' ' + lastName; // 渲染期直接派生
}
```

同理，过滤/排序列表也不该存进 state：

```jsx
function TodoList({ todos, filter }) {
  // 避免：把计算结果放进 state 再用 Effect 同步
  const visibleTodos = getFilteredTodos(todos, filter);
}
```

需要缓存昂贵计算时用 `useMemo`，而不是 `useState` + `useEffect`。

## Effect 清理：必须返回清理函数

对外部系统的连接/订阅，必须在 Effect 中返回清理函数断开；开发环境下 React 会额外执行一次 setup/cleanup，用来暴露缺失的清理逻辑。

```jsx
useEffect(() => {
  const connection = createConnection();
  connection.connect();
  return () => connection.disconnect();
}, []);
```

## 数据获取的竞态防护：ignore 标志

官方示例用 `ignore` 标志丢弃过期响应。开发环境网络面板会看到两次请求，但第一次的结果被清理并忽略；生产环境只有一次。

```jsx
useEffect(() => {
  let ignore = false;

  async function startFetching() {
    const json = await fetchTodos(userId);
    if (!ignore) {
      setTodos(json);
    }
  }

  startFetching();

  return () => {
    ignore = true;
  };
}, [userId]);
```

- 更好的做法：用 `AbortController` 真正取消请求，而不只是忽略结果。
- 生产级数据获取应交给框架/库（如 TanStack Query、Next.js 数据获取），避免手写竞态与缓存逻辑。

## Hooks 纪律

- 只在**顶层**调用 Hooks：不在条件、循环、嵌套函数中调用。
- 依赖数组必须完整：缺失依赖导致读到过期闭包值；用 ESLint `react-hooks/exhaustive-deps` 强制。
- 自定义 Hook 以 `use` 开头，内部状态与 Effect 一起封装，便于测试与复用。
- 避免在渲染期产生副作用（修改外部变量、发请求、订阅）。

## 组件纯度与状态管理

- 组件在相同 props/state 下必须返回相同 UI；渲染期不得修改外部可变数据。
- 状态最小化：只存「不可推导的真相」，其余派生。
- 状态提升到最近公共祖先，而不是引入全局状态；确需全局时用专门库，避免 prop drilling。
- `key` 用稳定业务 ID，不用数组索引（索引会让重排后状态错位）。
- 不可变更新：`setItems([...items, item])`，不要 `items.push()` 后直接 `setItems(items)`。

## 性能

- `React.memo` / `useMemo` / `useCallback` 只用于**已测量出的**瓶颈；过早优化增加复杂度。
- 大列表虚拟化；重组件用 `lazy()` + `Suspense` 代码分割。
- 避免在渲染期创建新对象/函数传给 memo 子组件（会击穿 memo）。
- React 18+ 并发特性（`useTransition`、`useDeferredValue`）用于让高优先级输入不被重计算阻塞。

## 检查清单

- [ ] Effect 仅用于外部系统同步，派生数据在渲染期计算
- [ ] 每个订阅/连接 Effect 返回清理函数
- [ ] 异步获取有取消或 ignore 防护
- [ ] Hooks 仅在顶层调用，依赖数组完整
- [ ] 组件渲染期无副作用，状态最小化
- [ ] `key` 用稳定业务 ID，更新保持不可变
- [ ] memo 化只作用于已测量的瓶颈
