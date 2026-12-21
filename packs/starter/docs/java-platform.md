# Java 平台与运行机制

## 核心组成

- **JDK（Java Development Kit）**：开发工具包，包含编译器 javac、运行时、javadoc、jshell、jar 等工具与 Java SE 类库。
- **JRE（Java Runtime Environment）**：运行 Java 应用所需的类库与 JVM；现代 JDK 同时提供完整运行时。
- **JVM（Java Virtual Machine）**：执行字节码的虚拟机，负责类加载、内存管理、即时编译（JIT）与垃圾回收（GC）。

## 从源码到运行

1. 源文件 `.java` 由 javac 编译为平台无关的字节码 `.class`。
2. JVM 加载并校验字节码，解释执行热点方法，并通过 JIT 编译为本地机器码。
3. 程序运行在 JVM 管理的堆、栈、方法区等内存区域中；对象不再可达后由 GC 自动回收。

## 版本与兼容

- Java SE 采用每六个月发布一次的节奏，并提供长期支持（LTS）版本，常见 LTS 包括 8、11、17、21、25。
- 编译参数 `--release` 可同时约束源码语法与 API 版本，比单独设置 source/target 更可靠。
- 学习与排障顺序建议：先掌握语言与标准库，再理解 JVM 内存模型、GC 日志和线程转储。

## 自检问题

- 为什么说“一次编译，到处运行”依赖的是 JVM 而不是字节码本身？
- JDK、JRE、JVM 三者的包含关系是什么？
