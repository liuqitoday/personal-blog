---
author: Freddy
pubDatetime: 2026-12-10T08:30:00.000Z
title: "OpenWrt 单线复用进阶：FCC、回看与 EPG 的实测与取舍"
tags:
  - "网络"
description: "直播跑通之后，FCC、回看和 EPG 才是容易误解的部分。基于天津移动实测：光猫 IPTV 路由模式会拦截 10.206.0.0/16，改桥接并补两条路由后 FCC 才通；附 rtp2httpd 3.17.2 的日志、验证命令、EPG 选源与播放列表维护方法。"
---

这篇是[直播篇](/posts/openwrt-24x-single-line-iptv-guide/)的续篇。前提是你已经能用 `rtp2httpd` 在局域网看组播直播；如果直播还没通，先回去把 VLAN、上游接口和防火墙跑通，再来看 FCC/回看。

先说结论：**FCC、回看和“机顶盒鉴权”不是同一层的问题。** 很多教程把它们混在一起，导致排障方向完全跑偏。这篇按三层拆开讲：

1. **网络准入**：VLAN、DHCP Option 60/12/61、MAC 绑定、独立 PPPoE 账号——决定你能不能拿到 IPTV 内网地址；
2. **FCC**：快速换台，决定换台时那几秒单播能不能拉起来；
3. **回看**：时移回放，决定过去的节目能不能播，通常还涉及 `catchup-source` 和账号/token。

## 本文的实测环境与结论边界

下面的“实测”都来自我在天津移动这套环境，**不是全国通用结论**：

| 项目 | 值 | 备注 |
| --- | --- | --- |
| 光猫 IPTV 模式 | 桥接（最终） | 路由模式下 FCC 不通 |
| IPTV VLAN | `30` | 同城不同光猫仍可能不同 |
| 路由器 LAN | `192.168.123.1` | 你的可能不同 |
| rtp2httpd 端口 | `4022` | 默认 `5140` |
| rtp2httpd 版本 | `3.17.2` | 本文验证的版本 |
| 光猫管理地址 | `192.168.1.1` | 不是路由器地址 |
| 天津移动 FCC | `10.206.255.108:8027` | 华为协议，rtp2httpd 官方汇总里也有 |
| 实测单台码率 | 约 `8.6 Mbps` | 高清频道；4K 更高 |

我会把“公开可核实的上游文档/源码”和“只在我这套环境成立的实测”分开标注。前者可以直接引用，后者请你自己 traceroute / 抓包验证后再照做。

---

## 一、先把 FCC、回看、网络准入分开

| 层面 | 它解决什么 | 关键条件 | 常见误区 |
| --- | --- | --- | --- |
| 网络准入 | 让路由器拿到 IPTV 内网地址 | VLAN、DHCP Option 60/12/61、MAC 绑定、PPPoE | 把它当成“机顶盒鉴权”，以为一定要抓 STB |
| FCC | 换台时快速出画面 | FCC 服务器可达、IPTV 内网地址、正确路由/接口 | 以为 FCC 一定要机顶盒认证 |
| 回看 | 播放过去的节目 | `catchup-source`、回看服务器、可能的账号/token | 以为 FCC 通了回看就一定通 |

常见教程里会把回看/FCC 说成“需要机顶盒鉴权”。更准确的说法是：**网络准入可能需要模仿机顶盒的 DHCP 特征；FCC 协议本身不带机顶盒账号鉴权，但网络层仍可能要求 IPTV 地址或 MAC 绑定；回看则可能另外需要账号/token。** 这三件事要分开验证。

---

## 二、FCC 快速换台

### 2.1 FCC 在做什么

纯组播换台时，播放器中途加入，收到的第一个包大概率不是关键帧（IDR），要等下一个 GOP 才能出画面，所以会有 1–5 秒的等待。

FCC 的思路是：换台时先向 FCC 服务器发一个单播请求，服务器把缓存的关键帧和后续数据直接推给你，播放器立刻能解码；与此同时 rtp2httpd 也加入组播组，等单播和组播数据同步后，无缝切回组播，断开单播。

所以 FCC 要工作，至少需要：

- 一个可达的 FCC 服务器地址；
- 路由器已经拿到 IPTV 内网地址；
- rtp2httpd 的 FCC 流量走 IPTV 接口，而不是普通 WAN。

### 2.2 天津移动的 FCC 地址

天津移动这套环境的 FCC 服务器是：

```text
10.206.255.108:8027
```

端口 `8027` 通常是华为平台，所以 URL 里建议带上 `fcc-type=huawei`：

```text
http://192.168.123.1:4022/rtp/225.2.1.111:5000?fcc=10.206.255.108:8027&fcc-type=huawei
```

如果写在 M3U 里，可以写成：

```text
#EXTINF:-1 tvg-name="天津卫视" group-title="天津频道",天津卫视
rtp://225.2.1.111:5000/?fcc=10.206.255.108:8027&fcc-type=huawei
```

rtp2httpd 的[各地 FCC 地址汇总](https://github.com/stackia/rtp2httpd/blob/main/docs/reference/cn-fcc-collection.md)里也能查到天津移动的这条 FCC 地址，所以它不是孤立的“抓包玄学”；但**能不能从你家到达它，取决于光猫和 IPTV 接口的配置**。

### 2.3 为什么光猫路由模式下不通

我在光猫 IPTV 处于**路由模式**时看到的现象：

- 路由器能拿到 IPTV 接口地址，但访问 `10.206.0.0/16` 时 `traceroute` 返回 `!A`（管理禁止）；
- rtp2httpd 日志出现 `FCC: Server response timeout (80 ms), falling back to multicast`；
- 有时上游直接回 `RTSP 503 Host is unreachable`。

这些现象指向同一件事：**光猫没有把路由器发往 `10.206.0.0/16` 的单播流量转发到运营商 IPTV 网络。** 这不是 rtp2httpd 的 bug，也不是 masquerading 能修的——NAT 改不了上游的转发策略。

### 2.4 改桥接，再补两条路由

在我这台光猫上，解决办法是把 IPTV 业务改成**桥接**，让路由器通过 DHCP 直接拿到运营商 IPTV 网络的地址（`10.166.x.x`），然后补两条静态路由：

```bash
# 先确认 IPTV 接口的网关；不同固件/接口名可能不同
ip route show dev wan.30
ubus call network.interface.iptv status

# 添加路由；把 10.166.x.1 换成上一步看到的实际网关
IPTV_GW=10.166.x.1
ip route add 10.206.0.0/16 via "$IPTV_GW" dev wan.30
ip route add 10.128.0.0/24 via "$IPTV_GW" dev wan.30
```

要在 OpenWrt 里持久化，可以写到 `/etc/config/network`：

```text
config route
    option interface 'iptv'
    option target '10.206.0.0'
    option netmask '255.255.0.0'
    option gateway '10.166.x.1'

config route
    option interface 'iptv'
    option target '10.128.0.0'
    option netmask '255.255.255.0'
    option gateway '10.166.x.1'
```

然后执行 `/etc/init.d/network reload`。也可以在 LuCI 的“网络 → 静态路由”里加。

> **这条结论的边界**：这是我在天津移动、这台光猫上的实测。不同光猫、不同分局可能不一样；有的光猫路由模式下加静态路由也能通，有的必须桥接。**先 traceroute，再决定要不要改桥接。** 如果你还在用运营商机顶盒，改桥接可能影响机顶盒的拨号/认证，请先确认。

### 2.5 PBR 不是必需的

很多教程会说“回看/FCC 要配策略路由（PBR）”。在这套 rtp2httpd 方案里，**通常不需要**：

- rtp2httpd 提供 `upstream-interface`、`upstream-interface-fcc` 等选项，直接把 FCC/组播/RTSP 的 socket 绑定到 IPTV 接口；
- 只要接口绑定正确，并且到目标网段的路由走这个接口，出口和源地址就定了，不需要再写 `ip rule`/PBR。注意：如果路由表里没有 `10.206.0.0/16` 的条目，单靠绑定接口不一定够——这也是 2.4 节要补静态路由的原因。

PBR 更适合“其他设备/其他转发工具”的场景，比如你把机顶盒接在 LAN 口、让路由器转发它的单播流量。本文的架构是 rtp2httpd 本机终结流量，所以优先用 `upstream-interface`。

### 2.6 Masquerading 为什么没用

直播篇里已经提过，这里再展开一次，因为它是被误解最多的点：

- `rtp2httpd` 是运行在路由器上的本机进程，它发出的包走 **OUTPUT** 链，不经过 forward；
- 直播篇的 iptv zone 把 **Forward 设为 REJECT**，LAN 到 IPTV 的转发本来就不通；
- masquerading 是给“转发流量”做源地址伪装的，对 `rtp2httpd` 的本机流量不起作用；
- 光猫路由模式不转发 `10.206.0.0/16`，是上游网络策略，NAT 改不了。

rtp2httpd 的 [FCC 配置文档](https://github.com/stackia/rtp2httpd/blob/main/docs/guide/fcc-setup.md)也明确：**只有当 rtp2httpd 运行在 NAT 设备之后（NAS、二级路由）才需要 NAT 穿透配置；如果它直接拿到 IPTV 内网 IP，不需要任何 NAT 配置。**

**例外**：如果你让局域网设备直接访问 IPTV 单播网，或者 rtp2httpd 跑在 NAS/二级路由/容器后面，那才需要另说——这时是“转发/NAT”场景，不是本文的路由器直装场景。

### 2.7 防火墙：别只放行 IGMP

FCC 和组播一样，需要入站放行：

- 组播 RTP 是发往路由器的 **UDP** 流量，不是 IGMP；
- FCC 的单播回包也需要放行；
- 只放行 IGMP 会出现“组播组加入了，但画面出不来”或“FCC 一直 80 ms 超时”。

rtp2httpd 的排障文档建议：防火墙规则应考虑 IGMP，以及**目标地址**为频道组播地址或运营商组播网段的 UDP；运营商媒体源地址可能变化，只按来源 IP/目标端口放行通常不够。如果你要把 Input 收紧，至少按这个思路放行，或者保持 Input ACCEPT（IPTV 是独立 VLAN，风险可控）。

如果 rtp2httpd 在 NAT 后面、必须用固定端口范围，可以配置 `fcc-listen-port-range`，再在上级路由器做端口转发。华为 FCC 协议原生支持 NAT 穿透，电信/中兴/烽火协议通常需要端口转发；这是“rtp2httpd 在 NAT 后面”的场景，不是本文的路由器直装场景。

### 2.8 验证 FCC 是否工作

```bash
# 看日志
logread -f | grep -iE "rtp2httpd|rtp2httpd"
```

> syslog 标签是 `rtp2httpd`，不是 `rtp2httpd`；而且默认日志级别是 1（只记 error），下面两条分别是 info / warn 级，先把 LuCI 的日志级别调到 3（info）再复现。

正常：

```text
FCC: Unicast stream started successfully
```

没通：

```text
FCC: Server response timeout (80 ms), falling back to multicast
```

后者说明 FCC 信令没在 80 ms 内得到响应，rtp2httpd 会自动回退到组播。**回退后直播仍能看，只是换台慢。** 这时按顺序查：

1. `upstream-interface-fcc` / `upstream-interface` 是否指向 `iptv` 接口；
2. 路由器是否真的拿到了 IPTV 内网地址；
3. `traceroute -n -m 5 10.206.255.108` 是否在光猫处返回 `!A`/超时；
4. 光猫 IPTV 是否处于路由模式；
5. 防火墙是否挡了 FCC 回包。

固件没有 `traceroute` 的话，先按包管理器安装（24.10 用 `opkg install traceroute`，apk 固件用 `apk add traceroute`）。

---

## 三、回看：FCC 通了不等于回看通了

### 3.1 回看需要 `catchup-source`

rtp2httpd 只有在 M3U 的 `#EXTINF` 行里看到 `catchup-source` 属性时，才会创建对应的时移服务。格式示例（**这是格式示例，不是天津移动的真实回看地址**）：

```text
#EXTINF:-1 tvg-id="CCTV1" catchup="default" catchup-source="rtsp://10.0.0.50:554/catchup?playseek={utc:YmdHMS}-{utcend:YmdHMS}",CCTV-1
rtp://239.1.1.1:1234
```

rtp2httpd 会把 `catchup-source` 转换成自己的时移服务，例如：

```text
http://192.168.123.1:4022/CCTV-1/catchup?playseek={utc:YmdHMS}-{utcend:YmdHMS}
```

占位符由播放器填充；具体的时间格式、参数名（`playseek`、`tvdr` 等）因运营商而异。rtp2httpd 的 [M3U/EPG 文档](https://github.com/stackia/rtp2httpd/blob/main/docs/guide/m3u-integration.md)里有完整说明，不要照抄别人家的 URL。

### 3.2 为什么回看可能还需要账号

回看的 URL 里经常带 `auth`、`token`、`stbid` 之类的参数，或者需要机顶盒的账号绑定。这类信息：

- 有机顶盒：可以从抓包/配置里拿；
- 没有机顶盒：不一定拿得到，要看运营商是否允许软终端；
- FCC 成功：只证明 FCC 服务器可达，不证明回看服务器/账号可用。

所以**不要因为 FCC 日志成功就宣布回看可用**，单独用播放器点一个过去的节目验证。

### 3.3 没有机顶盒的回看

我的建议是把它当成“可能可用，但不保证”：

- 先确认回看服务器地址和 `catchup-source` 格式；
- 再确认是否需要账号/token；
- 最后才去折腾路由。

`10.128.0.0/24` 这条路由，在天津移动这套环境里是我和 `10.206.0.0/16` 一起补的；它具体对应哪个业务网段，以你的 traceroute/抓包结果为准，不要直接照搬。

---

## 四、EPG：源在 M3U 头部，不在 LuCI 里单独设置

### 4.1 EPG 是怎么接进来的

rtp2httpd 从 M3U 的第一行读 EPG 地址，两种写法都支持：

```text
#EXTM3U x-tvg-url="https://example.com/epg.xml.gz"
```

或者：

```text
#EXTM3U url-tvg="https://example.com/epg.xml.gz"
```

它会抓取这个地址，并把输出 M3U 的头部改写成自己的 EPG 代理地址，例如：

```text
#EXTM3U x-tvg-url="http://192.168.123.1:4022/epg.xml.gz"
```

所以：

- **EPG 源本身跟着 M3U 头部走**；
- LuCI 里要配的是 **External M3U URL**（或在 `[services]` 里写内联 M3U），告诉 rtp2httpd 去哪里拉列表；
- 没有单独的“EPG URL”字段。你改了源列表的头部，EPG 才会跟着变。

### 4.2 选源：e.erw.cc、kuke31、112114

我实际对比过几个源，结论如下：

| 源 | 状态 | 结论 |
| --- | --- | --- |
| `e.erw.cc` | 根域能打开，但 EPG 地址 `http://e.erw.cc/e.xml.gz` 返回 HTTP 567 | 腾讯 EdgeOne 的“AccessDenied / Restricted Access”；根域能打开，但 EPG 下载被拦截，对播放器来说等同于不可用 |
| `kuke31/xmlgz` 的 `all.xml.gz` | 可用 | ERW 同源节目单的免费版；README 写明“七天回看（含当天），每天 00:30、10:05 各更新一次” |
| `112114` | 部分网络可访问 | 在我这套天津移动路由上实测超时，所以本文不把它作为推荐源；你的网络能通可以自己试 |

kuke31 的 `all.xml.gz` 我实测：

- 压缩包约 1.34 MB，解压后约 16.9 MB；
- 510 个频道；
- 节目覆盖约 7 天（含当天，另含次日凌晨部分节目）；
- 用 chilinha 的 152 个台按 `tvg-name`/频道名匹配，命中 116 个。

116/152 是正常水平：没命中的主要是天津地方台、付费频道和咪咕体育系列，不是配置错误。不要期待“全覆盖”。

### 4.3 怎么把 EPG 换成 kuke31

有三条路：

1. **改一份自己的 M3U**：把第一行的 `url-tvg` 换成 kuke31 的地址，rtp2httpd 通过 External M3U 拉这份列表；
2. **用 Cloudflare Worker/本地脚本**：拉 chilinha 的列表，改写头部和/或 `rtp://`，再给 rtp2httpd 或播放器；
3. **手动改完放路由器**：最直接，但源更新后要重新改，不适合长期维护。

rtp2httpd 的 External M3U 更新间隔默认是 **7200 秒（2 小时）**；也可以在 LuCI 里改。EPG 会跟着 M3U 的重新加载而刷新；用 `--noconfig` 启动时，`SIGHUP` 只触发 M3U/EPG 重载，不重载配置文件。

---

## 五、播放列表来源与维护

### 5.1 chilinha/tv：公开可核实的底座

[chilinha/tv](https://github.com/chilinha/tv) 的 `mobile.m3u` 是我这套环境的基础源：

- 仓库描述是“天津移动/联通 IPTV 组播源”；
- `mobile.m3u` 有 152 个台；
- 最后更新是 **2026-02-02**，之后没有新提交；
- raw 地址截至 2026-12 仍可用，但已经停更；
- 它的第一行 EPG 指向 `e.erw.cc`，而后者截至 2026-12 实测返回 567——所以**直接用这份列表，EPG 是坏的**，必须改写头部或换源。

结论：可以把它当“稳定的底座”，但不要指望它永久更新；频道增减、源失效都要自己维护。

### 5.2 mipha 和其他“更多频道”的列表

另外还有一个 mipha 列表的版本，声称比 chilinha 多了 4K/睛彩台。我在公开网络上无法核实它的仓库或稳定地址：GitHub 同名账号没有公开仓库，搜索也没有结果。所以：

- 如果你手上有这份列表，建议自己托管，或在文章里给出可访问的公开地址；
- 不要只写“来自 mipha”，读者无法复现；
- 带日期的快照（比如 2026-12-06）会很快过期，不适合作为长期维护方案。

另一种做法是：以 chilinha 为底座，自己补几条 4K/睛彩台的 `rtp://` 地址，放进自己的 M3U。这样来源可控，也不依赖别人的更新节奏。

### 5.3 Cloudflare Worker 最小示例

先说清楚 Worker 的定位，避免重复造轮子：

- rtp2httpd 本身已经会把 `rtp://` 改写成自己的 HTTP 地址，并代理 EPG；
- 所以如果你用 rtp2httpd 的 External M3U，Worker 的核心价值只是**替换掉 chilinha 头部那个已失效的 e.erw.cc EPG URL**（以及可选地合并自己的补充频道）；
- 如果你让 mytv 等播放器直接加载 Worker 的 M3U，而不经过 rtp2httpd 的列表转换，那么 Worker 才需要同时改写 `rtp://` 和 `url-tvg`。

下面是一个**最小示例**，按第二种架构写（播放器直接加载 Worker 的列表）。它已在样例 M3U 上验证过改写逻辑；部署后请再用 `curl` 检查一遍：

```js
const UPSTREAM = "https://raw.githubusercontent.com/chilinha/tv/main/mobile.m3u";
const ROUTER = "http://192.168.123.1:4022"; // 换成你的路由器 LAN 地址和端口
const EPG = "https://raw.githubusercontent.com/kuke31/xmlgz/main/all.xml.gz";

function rewrite(text) {
  const lines = text.split(/\r?\n/);
  let sawHeader = false;
  for (let i = 0; i < lines.length; i++) {
    if (!sawHeader && lines[i].trimStart().startsWith("#EXTM3U")) {
      // 去掉原有的 url-tvg / x-tvg-url，再写入新的 EPG 地址
      lines[i] = lines[i].replace(/\s+(?:url-tvg|x-tvg-url)=("[^"]*"|'[^']*')/gi, "");
      lines[i] += ` url-tvg="${EPG}"`;
      sawHeader = true;
      continue;
    }
    if (/^\s*rtp:\/\//i.test(lines[i])) {
      lines[i] = lines[i].replace(/^(\s*)rtp:\/\//i, `$1${ROUTER}/rtp/`);
    }
  }
  return lines.join("\n");
}

export default {
  async fetch() {
    const upstream = await fetch(UPSTREAM, {
      cf: { cacheTtl: 1800, cacheEverything: true },
    });
    if (!upstream.ok) {
      return new Response(`upstream ${upstream.status}`, { status: 502 });
    }
    const body = rewrite(await upstream.text());
    return new Response(body, {
      headers: {
        "content-type": "audio/x-mpegurl; charset=utf-8",
        "cache-control": "public, max-age=1800",
        "access-control-allow-origin": "*",
      },
    });
  },
};
```

几点说明：

- 如果你走 rtp2httpd 的 External M3U，把 `rtp://` 那段改写删掉，只保留头部替换即可；rtp2httpd 会自己把 `rtp://` 转成 HTTP。
- `cf: { cacheTtl: 1800 }` 是 Cloudflare 的边缘缓存；源站抖动时通常还能命中一份不超过 30 分钟的旧副本。要更稳可以加 KV/定时任务，但最小示例不展开。
- 国内网络访问 `*.workers.dev` 可能不稳定，建议绑定自己的域名；如果路由器访问不了 Worker，Worker 方案就不适合你，改用本地脚本生成 M3U 更稳。
- EPG 地址指向 `raw.githubusercontent.com`；如果播放器所在网络访问不了，换成 `ghfast.top` 镜像，或在 Worker 里加一个 `/epg.xml.gz` 代理路由。
- Worker 只处理 M3U 文本（包括改写 EPG 地址），不代理视频流；视频流仍然走本地 rtp2httpd。
- 公开 IPTV 源可能涉及运营商条款，建议只自用，不要在文章里镜像/分发源文件。

部署方式用 `wrangler deploy` 或 Cloudflare 控制台的 Quick Edit 都可以；记得把 `UPSTREAM`、`ROUTER`、`EPG` 换成你的值。部署后验证：

```bash
curl -s https://你的-worker域名/ | head -3
curl -s https://你的-worker域名/ | grep -m1 '^http://192.168.123.1:4022/rtp/'
```

以 chilinha 这份列表为例，第一行应该是 `#EXTM3U url-tvg="https://raw.githubusercontent.com/kuke31/xmlgz/main/all.xml.gz"`，下面应该出现 `http://192.168.123.1:4022/rtp/...`。

### 5.4 维护清单

- 定期 `curl` 一次源列表，确认第一行 EPG 地址和 `rtp://` 行还在；
- 确认 EPG 地址返回 200，且是 gzip/XML，不是 567 拦截页；
- 保留一份本地 fallback M3U，源挂了还能用；
- 频道数突然变化时，先看源仓库的最近提交，再怀疑自己的配置；
- 不要把“上次能用的快照”当成长期方案。

---

## 六、`--noconfig` 与版本注记

这两个坑放在一起说：

1. **版本**：本文验证于 rtp2httpd **3.17.2**。官方安装脚本默认拉最新版，界面和参数可能变化；如果你照抄命令，先用 `rtp2httpd --help`（帮助信息里会打印版本）或 LuCI 页面确认。
2. **`--noconfig`**：LuCI 安装的 init 脚本默认 `use_config_file=0`，会用 `--noconfig` 启动 rtp2httpd。此时 `/etc/rtp2httpd.conf` **不会生效**。解决办法：
   - 在 LuCI 勾选 “Use config file instead of individual options”；
   - 或改 `/etc/config/rtp2httpd`；
   - 或手动用 `--config /etc/rtp2httpd.conf` 启动。
3. 用 `--noconfig` 启动时，`SIGHUP` 只触发 M3U/EPG 重载，不重载配置文件；改完配置要重启服务。

如果你发现自己“改了 `/etc/rtp2httpd.conf` 但完全没变化”，先看进程参数里有没有 `--noconfig`——这是最常见的原因。

---

## 七、验证与排障速查

| 要确认的事 | 命令 | 正常表现 |
| --- | --- | --- |
| 直播流真的有数据 | `curl -sS -o /dev/null -w 'size=%{size_download} speed=%{speed_download}\n' --max-time 12 'http://192.168.123.1:4022/rtp/225.2.1.111:5000'` | 12 秒约 13 MB；0 或几百字节说明没收到流 |
| 组播组是否加入 | `ip maddr show dev wan.30` | 空闲时没有该组；播放时出现 |
| rtp2httpd 日志 | `logread -f \| grep -iE "rtp2httpd|rtp2httpd"` | 把日志级别调到 info（3）后，可见 `Successfully joined group`、`FCC: Unicast stream started successfully` 等 |
| FCC 是否可达 | `traceroute -n -m 5 10.206.255.108` | 能到 FCC 服务器；`!A`/超时说明被光猫或上游拦截 |
| IPTV 接口状态 | `ubus call network.interface.iptv status` | 有 IP、有网关；没有地址先查 VLAN/DHCP |
| EPG 是否可用 | `curl -I 'http://e.erw.cc/e.xml.gz'`、`curl -I 'https://raw.githubusercontent.com/kuke31/xmlgz/main/all.xml.gz'` | 前者截至 2026-12 实测返回 567；后者应为 200 |
| 播放列表是否正常 | `curl -s '你的-M3U-地址' \| head -3` | 第一行有 `url-tvg`，下面有可播放的 URL |

**关于带宽的结论再强调一次：** 8.6 Mbps/台是我这套天津移动高清频道的实测；组播走 IPTV 专网，空闲零流量，不占 PPPoE 宽带。但 FCC/回看的单播会占 IPTV 专网带宽，接入线路总容量仍是共享的——不要把它说成“IPTV 绝对不影响宽带”。

---

## 八、哪些是实测，哪些是通用

为了避免读者照抄翻车，最后把结论分个类：

**我在天津移动这套环境实测的：**

- IPTV VLAN `30`；
- FCC 服务器 `10.206.255.108:8027`，`fcc-type=huawei`；
- 光猫路由模式拦 `10.206.0.0/16`，改桥接后拿 `10.166.x.x`；
- 补 `10.206.0.0/16`、`10.128.0.0/24` 两条路由后 FCC 通；
- 高清台约 8.6 Mbps，12 秒约 13 MB；
- kuke31 的 EPG 对 chilinha 152 个台命中 116 个；
- e.erw.cc 的 EPG 地址返回 567，chilinha 最后更新 2026-02-02。

**可以从 rtp2httpd 上游文档/源码核实的：**

- 默认监听 `5140`；
- FCC 80 ms 信令超时和回退日志；
- `upstream-interface`/`upstream-interface-fcc` 的优先级；
- 只有 rtp2httpd 在 NAT 后面才需要 NAT 穿透；
- M3U 的 `x-tvg-url`/`url-tvg` 会被识别并代理；
- `catchup-source` 才会创建回看服务；
- 3.17.2 这个版本和 `--noconfig` 的行为。

**因地区/设备而异的：**

- 你的 VLAN 不一定是 30；
- 你的光猫路由模式不一定像我这样拦，也可能加静态路由就能通；
- 你的 FCC 地址/协议不一定和天津移动相同；
- 112114 在你家网络可能能访问，也可能超时；
- 你的单台码率、4K 频道数量、IPTV 带宽都和本地有关。

把这些边界写清楚，比给一个“万能配置”更有用。

---

## 结语

到这里，直播、FCC、回看、EPG 和播放列表这几块就串起来了。再回头看直播篇，你会发现真正容易错的不是命令，而是**把不同层的问题混在一起**：VLAN 不通就查 VLAN，FCC 不通就查 FCC 和路由，EPG 坏了就查 M3U 头部——一层一层来，比到处改配置有效得多。

如果这篇帮你少走了弯路，或者你测出了不同地区的 FCC 地址/路由，欢迎按同样的方法验证后分享你的结果；直播部分的基础配置仍然看[直播篇](/posts/openwrt-24x-single-line-iptv-guide/)。

---

## 参考

- [rtp2httpd v3.17.2](https://github.com/stackia/rtp2httpd/releases/tag/v3.17.2)
- [rtp2httpd FCC 配置](https://github.com/stackia/rtp2httpd/blob/main/docs/guide/fcc-setup.md)
- [rtp2httpd 各地 FCC 地址汇总](https://github.com/stackia/rtp2httpd/blob/main/docs/reference/cn-fcc-collection.md)
- [rtp2httpd M3U/EPG 集成](https://github.com/stackia/rtp2httpd/blob/main/docs/guide/m3u-integration.md)
- [rtp2httpd 网络排障提示](https://github.com/stackia/rtp2httpd/blob/main/docs/guide/ai-network-diagnosis.md)
- [rtp2httpd 配置参数](https://github.com/stackia/rtp2httpd/blob/main/docs/reference/configuration.md)
- [chilinha/tv](https://github.com/chilinha/tv)
- [kuke31/xmlgz](https://github.com/kuke31/xmlgz)
