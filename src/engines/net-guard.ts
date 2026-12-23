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

/**
 * 非公网 IPv4 判定（IANA 特殊用途地址段 + 保留/组播/广播）。
 * 含 CGNAT 100.64/10、链路本地 169.254/16、私网 10/8·172.16/12·192.168/16、
 * 文档段 192.0.2/24·198.51.100/24·203.0.113/24、基准段 198.18/15、6to4 中继 192.88.99/24、
 * 保留 192.0.0/24、组播 224/4 及以上、未指定 0/8、回环 127/8。
 */
export function isNonPublicIPv4(n: number): boolean {
  const a = n >>> 24;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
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

/** IPv6 受限地址判定：未指定/回环/IPv4-compatible/IPv4-mapped/NAT64/6to4/Teredo/特殊用途/本地/组播。 */
export function isBlockedIPv6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (groups.every((g) => g === 0)) return true;
  const embedded = ipv4FromGroups(g6, g7);
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isNonPublicIPv4(embedded);
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isNonPublicIPv4(embedded);
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isNonPublicIPv4(embedded);
  }
  // 本地用途 NAT64 前缀 64:ff9b:1::/48 不保证可公网路由
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1 && g3 === 0) return true;
  if (g0 === 0x2002) return isNonPublicIPv4(ipv4FromGroups(g1, g2));
  // Teredo/文档/基准/ORCHID(v1/v2)：2001::/32、2001:db8::/32、2001:2::/48、2001:10::/28、2001:20::/28
  if (g0 === 0x2001) {
    if (g1 === 0 || g1 === 0xdb8) return true;
    if (g1 === 0x0002 && g2 === 0) return true;
    if ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020) return true;
  }
  // 丢弃专用 100::/64 与新文档前缀 3fff::/20
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return true;
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xff00) === 0xff00) return true;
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
