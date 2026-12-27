/**
 * 网络目的地受限判定（SSRF 防御的纯函数集合，从 import-web 拆出以控制单文件规模）。
 * 职责：IPv4/IPv6 字面量解析与 IANA 特殊用途地址段判定；主机名黑名单。
 * 边界：纯函数，零 IO、零网络；不抛异常（非法输入按"受限" fail-closed 处理）。
 * 失败模式：无法解析的 IPv6 字面量返回受限（fail-closed）。
 * 质量属性：SEC-01、SEC-05。
 */

/** 解析点分十进制 IPv4 为 32 位无符号整数；非法返回 undefined。 */
export function parseIPv4(host: string): number | undefined {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return undefined;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => n < 0 || n > 255)) return undefined;
  const [a, b, c, d] = nums as [number, number, number, number];
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

/** 点分 IPv4 四段转 32 位无符号整数（仅用于静态表构造）。 */
function v4(a: number, b: number, c: number, d: number): number {
  return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0) >>> 0;
}

/**
 * IANA IPv4 Special-Purpose Address Registry 中不应作为公网抓取目标的网段：
 * 未指定 0/8、私网 10/8·172.16/12·192.168/16、CGNAT 100.64/10、回环 127/8、
 * 链路本地 169.254/16、协议分配 192.0.0/24、文档段 192.0.2/24·198.51.100/24·203.0.113/24、
 * 基准段 198.18/15、6to4 中继 192.88.99/24，以及 AS112（192.31.196/24、192.175.48/24）
 * 与 AMT（192.52.193/24）专用基础设施段；组播 224/4 及以上、保留/广播 240/4。
 * 数据表形式便于审计与新增网段，避免散落的条件判断。
 */
const SPECIAL_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  [v4(0, 0, 0, 0), v4(0, 255, 255, 255)], // 0.0.0.0/8
  [v4(10, 0, 0, 0), v4(10, 255, 255, 255)], // 10.0.0.0/8
  [v4(100, 64, 0, 0), v4(100, 127, 255, 255)], // 100.64.0.0/10 CGNAT
  [v4(127, 0, 0, 0), v4(127, 255, 255, 255)], // 127.0.0.0/8
  [v4(169, 254, 0, 0), v4(169, 254, 255, 255)], // 169.254.0.0/16
  [v4(172, 16, 0, 0), v4(172, 31, 255, 255)], // 172.16.0.0/12
  [v4(192, 0, 0, 0), v4(192, 0, 0, 255)], // 192.0.0.0/24 IETF Protocol Assignments
  [v4(192, 0, 2, 0), v4(192, 0, 2, 255)], // 192.0.2.0/24 TEST-NET-1
  [v4(192, 31, 196, 0), v4(192, 31, 196, 255)], // 192.31.196.0/24 AS112-v4 (RFC 7534)
  [v4(192, 52, 193, 0), v4(192, 52, 193, 255)], // 192.52.193.0/24 AMT (RFC 7450)
  [v4(192, 88, 99, 0), v4(192, 88, 99, 255)], // 192.88.99.0/24 6to4 Relay Anycast (RFC 3068)
  [v4(192, 168, 0, 0), v4(192, 168, 255, 255)], // 192.168.0.0/16
  [v4(192, 175, 48, 0), v4(192, 175, 48, 255)], // 192.175.48.0/24 Direct Delegation AS112 (RFC 7534)
  [v4(198, 18, 0, 0), v4(198, 19, 255, 255)], // 198.18.0.0/15 Benchmarking
  [v4(198, 51, 100, 0), v4(198, 51, 100, 255)], // 198.51.100.0/24 TEST-NET-2
  [v4(203, 0, 113, 0), v4(203, 0, 113, 255)], // 203.0.113.0/24 TEST-NET-3
  [v4(224, 0, 0, 0), v4(239, 255, 255, 255)], // 224.0.0.0/4 Multicast
  [v4(240, 0, 0, 0), v4(255, 255, 255, 255)], // 240.0.0.0/4 Reserved + 广播
];

/** 非公网 IPv4 判定（32 位无符号整数输入）；精确匹配上表任一网段即受限。 */
export function isNonPublicIPv4(n: number): boolean {
  const value = n >>> 0;
  return SPECIAL_IPV4_RANGES.some(([start, end]) => value >= start && value <= end);
}

/** 解析 IPv6 字面量为 8 个 16 位分组（支持 :: 压缩与末尾内嵌 IPv4）；非法返回 undefined。 */
export function parseIPv6Groups(raw: string): number[] | undefined {
  const input = raw.toLowerCase();
  const dbl = input.indexOf("::");
  if (dbl >= 0 && dbl !== input.lastIndexOf("::")) return undefined;
  const head = dbl >= 0 ? input.slice(0, dbl) : input;
  const tail = dbl >= 0 ? input.slice(dbl + 2) : "";
  const toGroups = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i] ?? "";
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return undefined;
        const v4 = parseIPv4(tok);
        if (v4 === undefined) return undefined;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return undefined;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };
  const h = toGroups(head);
  const t = toGroups(tail);
  if (!h || !t) return undefined;
  if (dbl < 0) return h.length === 8 ? h : undefined;
  const zeros = 8 - h.length - t.length;
  if (zeros < 1) return undefined;
  return [...h, ...Array.from({ length: zeros }, () => 0), ...t];
}

function ipv4FromGroups(hi: number, lo: number): number {
  return (((hi & 0xffff) << 16) | (lo & 0xffff)) >>> 0;
}

/**
 * IPv6 受限地址判定：未指定/回环/内嵌 IPv4 的兼容·映射·转换形态/NAT64/6to4/Teredo/
 * 特殊用途/本地/组播/SRv6 SID 与 AS112 专用前缀。
 */
export function isBlockedIPv6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (groups.every((g) => g === 0)) return true;
  const embedded = ipv4FromGroups(g6, g7);
  // ::/96（IPv4-compatible，已废弃）
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isNonPublicIPv4(embedded);
  }
  // ::ffff:0:0/96（IPv4-mapped）
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isNonPublicIPv4(embedded);
  }
  // ::ffff:0:0:0/96（IPv4-translated，RFC 2765）：仅按内嵌 IPv4 是否为公网判定
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isNonPublicIPv4(embedded);
  }
  // 64:ff9b::/96（NAT64 well-known）与 64:ff9b:1::/48（local-use NAT64，整个 /48 不保证公网路由）
  if (g0 === 0x64 && g1 === 0xff9b) {
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isNonPublicIPv4(embedded);
    if (g2 === 1) return true;
  }
  if (g0 === 0x2002) return isNonPublicIPv4(ipv4FromGroups(g1, g2));
  // Teredo/AS112-v6/文档/基准/ORCHID(v1/v2)：2001::/32、2001:4:112::/48、2001:db8::/32、
  // 2001:2::/48、2001:10::/28、2001:20::/28
  if (g0 === 0x2001) {
    if (g1 === 0 || g1 === 0xdb8) return true;
    if (g1 === 0x0004 && g2 === 0x0112) return true;
    if (g1 === 0x0002 && g2 === 0) return true;
    if ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020) return true;
  }
  // 2620:4f:8000::/48 Direct Delegation AS112 Service (RFC 7535)
  if (g0 === 0x2620 && g1 === 0x004f && g2 === 0x8000) return true;
  // 5f00::/16 Segment Routing (SRv6) SIDs (RFC 9602)，不具公网可达性
  if (g0 === 0x5f00) return true;
  // 丢弃专用 100::/64 与新文档前缀 3fff::/20
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return true;
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xff00) === 0xff00) return true;
  // 0000::/8 其余 IETF 保留空间（已放行上述内嵌 IPv4 形态）：如 ::2:0:0:1 一律拒绝。
  if (g0 === 0) return true;
  return false;
}

/**
 * 防御性拒绝明显的内网/回环/链路本地/元数据主机（宿主 HTTP provider 不限制目的地址）。
 * 注意：非 IP 字面量的普通域名一律返回 false —— 域名是否指向内网必须靠 DNS 解析结果判定
 * （见 import-web 的 assertHostResolvesPublic），本函数不负责该判断。
 */
export function isBlockedWebHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal" || host === "metadata") return true;
  const bracketed = host.startsWith("[") && host.endsWith("]");
  if (bracketed || host.includes(":")) {
    const inner = bracketed ? host.slice(1, -1) : host;
    const groups = parseIPv6Groups(inner);
    if (!groups) return true;
    return isBlockedIPv6(groups);
  }
  const v4 = parseIPv4(host);
  if (v4 !== undefined) return isNonPublicIPv4(v4);
  return false;
}
