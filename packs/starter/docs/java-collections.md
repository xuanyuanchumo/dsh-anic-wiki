# Java 集合框架与 Stream 基础

## 集合层次

- 顶层接口是 Iterable 与 Collection；Collection 下分为 List、Set、Queue/Deque。
- Map 不属于 Collection，单独表示键值映射：HashMap、TreeMap、LinkedHashMap 等。
- 常用实现：ArrayList 适合随机访问；LinkedList 适合频繁头尾操作但随机访问慢；HashSet/HashMap 依赖 hashCode/equals；TreeSet/TreeMap 依赖比较器并保持有序。

## 选择与避坑

- 作为 Map 键或 Set 元素的对象应不可变，或至少在使用期间不改变参与哈希计算的字段。
- 遍历集合时直接 remove 可能触发 ConcurrentModificationException；使用 Iterator.remove、removeIf 或收集后再处理。
- List.of、Map.of、Set.of 与 copyOf 可创建不可变集合，适合作为共享只读数据。

## Stream 管道

- 一次 Stream 操作由**数据源 → 零个或多个中间操作 → 终止操作**组成。
- filter、map、sorted、distinct 等中间操作是惰性的；collect、forEach、reduce、count 等终止操作才真正触发计算。
- 一个 Stream 只能消费一次；需要复用时应重新从数据源创建。
- 副作用应尽量收敛到终止操作；并行流仅适用于数据量大、计算密集且无共享可变状态的场景。

## 自检问题

- ArrayList 与 LinkedList 在中间插入、随机读取上的复杂度差异是什么？
- 为什么 Stream 的 filter 不会立刻执行？
