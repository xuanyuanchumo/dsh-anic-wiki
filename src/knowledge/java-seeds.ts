/**
 * Java 官方资料离线学习摘要（4 篇）：平台运行机制、面向对象、集合与 Stream、并发与虚拟线程。
 * 来源：dev.java / docs.oracle.com 官方教程与 JDK 21 文档；内容为原创中文归纳，非官方文档全文转载。
 * 整理日期：2026-12-21。
 */
import type { OfflineKnowledgeSeed } from "./seed-types";

export const JAVA_OFFLINE_SEEDS: readonly OfflineKnowledgeSeed[] = [
  {
    id: "java-platform-runtime",
    category: "java",
    title: "Java 平台与运行机制",
    sourceUrl: "https://docs.oracle.com/en/java/javase/21/",
    siteDomain: "docs.oracle.com",
    capturedAt: "2026-12-21",
    text: `# Java 平台与运行机制

## 核心组成

- **JDK（Java Development Kit）**：开发工具包，包含编译器 javac、运行时、javadoc、jshell、jar 等工具与 Java SE 类库。
- **JRE（Java Runtime Environment）**：运行 Java 应用所需的类库与 JVM；现代 JDK 同时提供完整运行时。
- **JVM（Java Virtual Machine）**：执行字节码的虚拟机，负责类加载、内存管理、即时编译（JIT）与垃圾回收（GC）。

## 从源码到运行

1. 源文件 \`.java\` 由 javac 编译为平台无关的字节码 \`.class\`。
2. JVM 加载并校验字节码，解释执行热点方法，并通过 JIT 编译为本地机器码。
3. 程序运行在 JVM 管理的堆、栈、方法区等内存区域中；对象不再可达后由 GC 自动回收。

## 版本与兼容

- Java SE 采用每六个月发布一次的节奏，并提供长期支持（LTS）版本，常见 LTS 包括 8、11、17、21、25。
- 编译参数 \`--release\` 可同时约束源码语法与 API 版本，比单独设置 source/target 更可靠。
- 学习与排障顺序建议：先掌握语言与标准库，再理解 JVM 内存模型、GC 日志和线程转储。

## 自检问题

- 为什么说“一次编译，到处运行”依赖的是 JVM 而不是字节码本身？
- JDK、JRE、JVM 三者的包含关系是什么？`,
  },
  {
    id: "java-language-oop",
    category: "java",
    title: "Java 面向对象与语言基础",
    sourceUrl: "https://dev.java/learn/oop/",
    siteDomain: "dev.java",
    capturedAt: "2026-12-21",
    text: `# Java 面向对象与语言基础

## 对象、类与封装

- **对象**由状态（字段）与行为（方法）组成；**类**是创建对象的蓝图。
- **封装**：隐藏内部状态，只通过方法暴露受控操作，降低耦合与误用风险。
- **包（package）**用于命名空间与访问控制，把相关类与接口组织在一起。

## 继承与接口

- Java 中每个类只能有**一个直接父类**（单继承），但可以实现多个接口。
- **接口**定义能力契约；实现类必须提供接口声明的抽象方法，编译器在编译期检查契约。
- **多态**让调用方依赖抽象类型而非具体实现，便于替换与测试；优先组合而非深层继承。

## 方法契约与异常

- 重写 equals 时必须同步重写 hashCode，并保持自反、对称、传递与一致性。
- 受检异常用于调用方可恢复的预期失败；运行时异常通常表示编程错误或不可恢复状态。
- 使用 try-with-resources 自动关闭实现了 AutoCloseable 的资源，避免泄漏。

## 现代语法要点

- var 仅用于局部变量类型推断，不牺牲静态类型检查。
- record 适合承载不可变数据载体；sealed 类型可限定允许的子类型，配合模式匹配让分支更完整。

## 自检问题

- 抽象类与接口各自适合什么场景？
- 为什么修改 equals 后不重写 hashCode 会破坏 HashMap？`,
  },
  {
    id: "java-collections-streams",
    category: "java",
    title: "Java 集合框架与 Stream 基础",
    sourceUrl: "https://dev.java/learn/api/collections-framework/",
    siteDomain: "dev.java",
    capturedAt: "2026-12-21",
    text: `# Java 集合框架与 Stream 基础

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
- 为什么 Stream 的 filter 不会立刻执行？`,
  },
  {
    id: "java-concurrency-virtual-threads",
    category: "java",
    title: "Java 并发与虚拟线程",
    sourceUrl: "https://dev.java/learn/new-features/virtual-threads/",
    siteDomain: "dev.java",
    capturedAt: "2026-12-21",
    text: `# Java 并发与虚拟线程

## 基础并发模型

- 平台线程由操作系统线程支撑，创建与栈内存成本较高，数量有限。
- synchronized 提供互斥与可见性；volatile 保证可见性与有序性但不保证原子性。
- ExecutorService 管理任务执行与线程池；Future/CompletableFuture 表达异步结果与组合。
- 线程安全策略优先级：不可变对象 → 线程封闭 → 并发容器/原子类 → 显式锁。

## 虚拟线程（Java 21 正式特性）

- 虚拟线程由 JVM 调度，多个虚拟线程复用少量载体线程；阻塞时会被卸载，适合**高并发、以阻塞 I/O 为主**的任务。
- 创建方式：\`Executors.newVirtualThreadPerTaskExecutor()\` 或 \`Thread.ofVirtual()\`。
- 不要池化虚拟线程；应使用信号量、连接池等机制保护有限的 downstream 资源。
- CPU 密集型任务不会因虚拟线程获益，应使用并行流或固定大小平台线程池。
- 取消仍通过 interrupt 协作完成，阻塞方法通常响应中断。

## 钉住（Pinning）与注意事项

- 在 JDK 21–23 中，虚拟线程在 synchronized 块内阻塞或执行本地方法/外部函数时可能被钉在载体线程上；JDK 24 及以后已改进 synchronized 场景。
- 可通过 JFR 事件或 VM 选项诊断钉住；存在阻塞调用时优先考虑 ReentrantLock。
- 大量虚拟线程会放大 ThreadLocal 实例数量，迁移时应减少 ThreadLocal 依赖或改用显式上下文传递。

## 自检问题

- 虚拟线程适合 CPU 密集任务吗？为什么？
- 为什么不建议把虚拟线程放入线程池复用？`,
  },
];
