# Java 并发与虚拟线程

## 基础并发模型

- 平台线程由操作系统线程支撑，创建与栈内存成本较高，数量有限。
- synchronized 提供互斥与可见性；volatile 保证可见性与有序性但不保证原子性。
- ExecutorService 管理任务执行与线程池；Future/CompletableFuture 表达异步结果与组合。
- 线程安全策略优先级：不可变对象 → 线程封闭 → 并发容器/原子类 → 显式锁。

## 虚拟线程（Java 21 正式特性）

- 虚拟线程由 JVM 调度，多个虚拟线程复用少量载体线程；阻塞时会被卸载，适合**高并发、以阻塞 I/O 为主**的任务。
- 创建方式：`Executors.newVirtualThreadPerTaskExecutor()` 或 `Thread.ofVirtual()`。
- 不要池化虚拟线程；应使用信号量、连接池等机制保护有限的 downstream 资源。
- CPU 密集型任务不会因虚拟线程获益，应使用并行流或固定大小平台线程池。
- 取消仍通过 interrupt 协作完成，阻塞方法通常响应中断。

## 钉住（Pinning）与注意事项

- 在 JDK 21–23 中，虚拟线程在 synchronized 块内阻塞或执行本地方法/外部函数时可能被钉在载体线程上；JDK 24 及以后已改进 synchronized 场景。
- 可通过 JFR 事件或 VM 选项诊断钉住；存在阻塞调用时优先考虑 ReentrantLock。
- 大量虚拟线程会放大 ThreadLocal 实例数量，迁移时应减少 ThreadLocal 依赖或改用显式上下文传递。

## 自检问题

- 虚拟线程适合 CPU 密集任务吗？为什么？
- 为什么不建议把虚拟线程放入线程池复用？
