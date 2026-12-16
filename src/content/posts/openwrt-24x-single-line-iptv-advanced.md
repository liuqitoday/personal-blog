---
author: Freddy
pubDatetime: 2026-12-10T08:30:00.000Z
title: "OpenWrt 单线复用进阶：FCC、回看与 EPG 的实测与取舍"
tags:
  - "网络"
description: "直播跑通之后，FCC、回看和 EPG 才是容易误解的部分。基于天津移动 2026-12-12 实测：光猫 IPTV 改 VLAN 绑定桥接（30→871）后回看通了，FCC 被服务端拒绝 result=2 不要加 ?fcc=；附 rtp2httpd 3.17.2 的日志、验证命令、EPG 选源与播放列表维护方法。"
modDatetime: 2026-12-13T03:00:00.000Z
---

这篇是[直播篇](/posts/openwrt-24x-single-line-iptv-guide/)的续篇。前提是你已经能用 `rtp2httpd` 在局域网看组播直播；如果直播还没通，先回去把 VLAN、上游接口和防火墙跑通，再来看 FCC/回看。

> **2026-12-13 更新**：光猫已换成中兴 F7005MV3，IPTV 走 OTHER 桥接 + LAN1 VLAN 绑定（`30 → 871`，组播 `511`）；直播、回看实测正常，FCC 仍被服务器拒绝 `result=2`。换猫过程见[《自己换光猫：中兴 F7005MV3 替换 F7610MV3》](/posts/replace-ont-f7005mv3/)。

先说结论：**FCC、回看和“机顶盒鉴权”不是同一层的问题。** 很多教程把它们混在一起，导致排障方向完全跑偏。这篇按三层拆开讲：

1. **网络准入**：VLAN、DHCP Option 60、MAC 绑定——决定你能不能拿到 IPTV 内网地址；
2. **FCC**：快速换台，决定换台时那几秒单播能不能拉起来；
3. **回看**：时移回放，决定过去的节目能不能播，通常还涉及 `catchup-source` 和账号/token。

## 本文的实测环境与结论边界

下面的“实测”都来自我在天津移动这套环境，**不是全国通用结论**：

| 项目             | 值                                           | 备注                                                                             |
| ---------------- | -------------------------------------------- | -------------------------------------------------------------------------------- |
| 光猫 IPTV 模式   | 桥接（2026-12-12 起）                        | 2026-12-12 换上 F7005MV3；VLAN 绑定 30→871、组播 511；回看已通，FCC 被服务端拒绝 |
| IPTV VLAN        | 路由器侧 `30` → WAN 侧 `871`，组播 `511`     | 30 只是路由器侧标签；同城不同光猫仍可能不同                                      |
| 路由器 LAN       | `192.168.123.1`                              | 你的可能不同                                                                     |
| rtp2httpd 端口   | `4022`                                       | 默认 `5140`                                                                      |
| rtp2httpd 版本   | `3.17.2`                                     | 本文验证的版本                                                                   |
| 光猫管理地址     | `192.168.1.1`                                | 不是路由器地址                                                                   |
| 天津移动 FCC     | `10.206.255.108:8027`                        | 华为协议，rtp2httpd 官方汇总里也有                                               |
| 实测单台码率     | 约 `9.1 Mbps`                                | 高清频道直播/回看；4K 更高                                                       |
| 路由器 IPTV 地址 | DHCP 拿到 `10.180.x.x/16`，网关 `10.180.0.1` | 桥接后运营商下发，地址随租约变化，以实际为准                                     |

我会把“公开可核实的上游文档/源码”和“只在我这套环境成立的实测”分开标注。前者可以直接引用，后者请你自己 traceroute / 抓包验证后再照做。

---

## 一、先把 FCC、回看、网络准入分开

| 层面     | 它解决什么                 | 关键条件                                       | 常见误区                               |
| -------- | -------------------------- | ---------------------------------------------- | -------------------------------------- |
| 网络准入 | 让路由器拿到 IPTV 内网地址 | VLAN、DHCP Option 60、MAC 绑定                 | 把它当成“机顶盒鉴权”，以为一定要抓 STB |
| FCC      | 换台时快速出画面           | FCC 服务器可达、IPTV 内网地址、正确路由/接口   | 以为 FCC 一定要机顶盒认证              |
| 回看     | 播放过去的节目             | `catchup-source`、回看服务器、可能的账号/token | 以为 FCC 通了回看就一定通              |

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
rtp://225.2.1.111:5000?fcc=10.206.255.108:8027&fcc-type=huawei
```

rtp2httpd 的[各地 FCC 地址汇总](https://github.com/stackia/rtp2httpd/blob/main/docs/reference/cn-fcc-collection.md)里也能查到天津移动的这条 FCC 地址，所以它不是孤立的“抓包玄学”；但**能不能从你家到达它，取决于光猫和 IPTV 接口的配置**。补充：默认 Telecom 协议和 `fcc-type=huawei` 两种，路由模式下都是 80 ms 超时回落；2026-12-12 改桥接、网络层打通后两种协议都被服务端拒绝（`result=2`，见 2.4 节），所以我现在不在播放列表里加 `?fcc=`。上面只是参数格式示例。

### 2.3 为什么光猫路由模式下不通

我在光猫 IPTV 处于**路由模式**时看到的现象：

- 路由器能拿到 IPTV 接口地址，但访问 `10.206.0.0/16` 时 `traceroute` 返回 `!A`（管理禁止）；
- rtp2httpd 日志出现 `FCC: Server response timeout (80 ms), falling back to multicast`；
- 回看那边也一样：RTSP 连 `10.206.255.108:554` 直接回 `503 Host is unreachable`（详见第三节），连握手的机会都没有。

这些现象指向同一件事：**光猫没有把路由器发往 `10.206.0.0/16` 的单播流量转发到运营商 IPTV 网络。** 这不是 rtp2httpd 的 bug，也不是 masquerading 能修的——NAT 改不了上游的转发策略。

### 2.4 改桥接（2026-12-12 已实测）：回看通了，FCC 被服务端拒绝

2026-12-12 换上 F7005MV3（换猫过程见[同系列文章](/posts/replace-ont-f7005mv3/)）后，我把 IPTV 改成了桥接，结论先行：**直播正常、回看通了、FCC 被服务端拒绝。** 网络层已经打通，FCC 卡在服务端。

光猫侧（这次通过脚本提交加密 Web 表单、配合 Telnet 改数据库完成）：

- OTHER 连接改桥接：WAN VLAN `871`、组播 VLAN `511`、`PortMask=0`、`VlanPortMask=1`（不做端口绑定，只走 VLAN 绑定）；
- VLAN 绑定：LAN1 用户侧 VLAN `30` → WAN VLAN `871`；
- INTERNET 上网桥接原样保留：VLAN `2061`、LAN1 端口绑定 `PortMask=1`，PPPoE 不受影响，路由器 eth1 协商 2500M，下载实测约 1169 Mbps（老猫千兆口约 970 Mbps）。

> **千万别这样改（已实测断网）**：把 OTHER 改成桥接、VLAN 模式选“透传”、端口绑定勾 LAN1，会把整个 LAN1 口占掉，上网桥接被挤没，全家断网。正确做法是上面的 VLAN 绑定：untagged 流量给上网 2061，VLAN 30 给 OTHER 871，OTHER 桥接本身不绑端口（`PortMask=0`、`VlanPortMask=1`）。

路由器侧：IPTV 接口保持 `eth1.30`，改 DHCP 直接向运营商拿地址，实测拿到 `10.180.x.x/16`、网关 `10.180.0.1`（12-12 和 12-13 两次实测地址不同，会随 DHCP 租约变化，以 `ifstatus iptv` 实际为准），`defaultroute=0`、`metric 200`，不抢默认路由。再补两条静态路由并 UCI 持久化：

```bash
uci set network.iptv.proto='dhcp'
uci set network.iptv.defaultroute='0'
uci set network.iptv.peerdns='0'
uci set network.iptv.metric='200'
uci set network.iptv.delegate='0'

uci set network.iptv_rt_fcc=route
uci set network.iptv_rt_fcc.interface='iptv'
uci set network.iptv_rt_fcc.target='10.206.0.0'
uci set network.iptv_rt_fcc.netmask='255.255.0.0'
uci set network.iptv_rt_fcc.gateway='10.180.0.1'
uci set network.iptv_rt_fcc.metric='100'

uci set network.iptv_rt_catchup=route
uci set network.iptv_rt_catchup.interface='iptv'
uci set network.iptv_rt_catchup.target='10.128.0.0'
uci set network.iptv_rt_catchup.netmask='255.255.255.0'
uci set network.iptv_rt_catchup.gateway='10.180.0.1'
uci set network.iptv_rt_catchup.metric='100'

uci commit network
/etc/init.d/network reload
```

网关换成你实际拿到的。验收结果（2026-12-12）：

- 直播：12 秒约 13.68 MB，约 9.1 Mbps，正常；2026-12-13 复测 CCTV-3，10 秒 11,091,248 字节（约 8.9 Mbps），HTTP 200；
- 回看：RTSP 服务器返回 200，日志 `RTSP: Stream started successfully`，12 秒约 13.6 MB，正常；2026-12-13 复测 12 秒 13,692,416 字节，仍正常。路由模式下这里是 `503 Host is unreachable`，桥接后消失；
- FCC：华为、电信两种协议都被服务器拒绝，`result=2`；换 8 个频道、换端口段、换天津备用 FCC 地址都一样。服务器能通、协议有应答，是服务端明确拒绝，疑似只给机顶盒终端开通或频道级未开通，网络层再折腾没用。**结论：不要在播放列表里加 `?fcc=`**，换台直接走组播，省掉那 80 ms 超时等待。

两个副作用要知道：

- 桥接后 `eth1.30` 是运营商网段，光猫管理页 `192.168.1.1` 不再经路由器可达，这是预期行为；要管理光猫，电脑直连光猫其他 LAN 口；
- 回滚基线留好：撤销 LAN1 的 VLAN 绑定、删除 OTHER 桥接，路由器 IPTV 接口改回静态 `192.168.1.143/24`、网关 `192.168.1.1`，直播立刻恢复，只是回看回到 503、FCC 不通。删除 OTHER 时 `eth1.30` 可能短暂抖动、PPPoE 重拨，属正常；不要删 INTERNET 桥接。

> **边界**：以上是天津移动 + F7005MV3 这一套的实测。不同光猫的绑定表结构、VLAN 号都可能不同，Telnet 改数据库前先备份配置、先摸清表结构再改；如果你还在用运营商机顶盒，改桥接可能影响机顶盒，请先确认。

### 2.5 PBR 不是必需的

很多教程会说“回看/FCC 要配策略路由（PBR）”。在这套 rtp2httpd 方案里，**通常不需要**：

- rtp2httpd 提供 `upstream-interface`（默认）、`upstream-interface-fcc`、`upstream-interface-rtsp`、`upstream-interface-multicast` 等选项，可以分别把 FCC、RTSP、组播的 socket 绑定到 IPTV 接口；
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
logread -f | grep -i rtp2httpd
```

> 默认日志级别是 1（只记 error；0=FATAL、1=ERROR、2=WARN、3=INFO、4=DEBUG），下面两条分别是 info / warn 级，先把 LuCI 的日志级别调到 3（info）再复现。

正常：

```text
FCC: Unicast stream started successfully
```

没通分两种：

```text
FCC: Server response timeout (80 ms), falling back to multicast
```

超时说明 FCC 信令没在 80 ms 内得到响应（我路由模式下就是这种），rtp2httpd 会自动回退到组播。**回退后直播仍能看，只是换台慢。**

另一种是服务器有应答但拒绝（我桥接后实测 `result=2`，两种协议、多个频道都一样）：这说明网络层已通，是服务端不给资源，再查路由没用，把播放列表里的 `?fcc=` 去掉即可。

超时的话按顺序查：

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
http://192.168.123.1:4022/央视/CCTV-1/catchup?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}
```

注意地址里有分组那一段（`/央视/CCTV-1/catchup`），是 rtp2httpd 按 M3U 的 `group-title` 生成的。占位符由播放器填充；上面 `${(b)...}-${(e)...}` 是 mytv 的写法，Kodi 的 IPTV Simple PVR 用 `{utc:YmdHMS}`/`{utcend:YmdHMS}`，具体的时间格式、参数名（`playseek`、`tvdr` 等）因运营商和播放器而异。rtp2httpd 的 [M3U/EPG 文档](https://github.com/stackia/rtp2httpd/blob/main/docs/guide/m3u-integration.md)里有完整说明，不要照抄别人家的 URL。

### 3.2 为什么回看可能还需要账号

回看的 URL 里经常带 `auth`、`token`、`stbid` 之类的参数，或者需要机顶盒的账号绑定。这类信息：

- 有机顶盒：可以从抓包/配置里拿；
- 没有机顶盒：不一定拿得到，要看运营商是否允许软终端；
- FCC 成功：只证明 FCC 服务器可达，不证明回看服务器/账号可用。

所以**不要因为 FCC 日志成功就宣布回看可用**，单独用播放器点一个过去的节目验证。

天津移动实测更新（2026-12-12）：桥接打通后，mipha 列表的回看地址可直接播，RTSP 返回 200、日志 `RTSP: Stream started successfully`，没有再卡鉴权。路由模式下这里是 503，根本到不了鉴权那一步——所以我这套环境里回看的门槛是网络层，不是账号。

### 3.3 没有机顶盒的回看

我的建议是把它当成“可能可用，但不保证”：

- 先确认回看服务器地址和 `catchup-source` 格式；
- 再确认是否需要账号/token；
- 最后才去折腾路由。

`10.128.0.0/24` 这条路由，在天津移动这套环境里是我和 `10.206.0.0/16` 一起补的；真正让回看从 503 变 200 的是 `10.206.0.0/16`（回看服务器在 `10.206.255.108`），`10.128.0.0/24` 是按原配置保留的，这次没有单独验证它的作用。要不要跟着加，以你的 traceroute/抓包结果为准，不要直接照搬。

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

| 源                             | 状态                                              | 结论                                                                                  |
| ------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `e.erw.cc`                     | EPG 地址 `http://e.erw.cc/e.xml.gz` 返回 HTTP 567 | 已失效，对播放器来说等同于不可用                                                      |
| `kuke31/xmlgz` 的 `all.xml.gz` | 可用                                              | ERW 同源节目单的免费版；README 写明“七天回看（含当天），每天 00:30、10:05 各更新一次” |
| `112114`                       | 部分网络可访问                                    | 在我这套天津移动路由上实测超时，所以本文不把它作为推荐源；你的网络能通可以自己试      |

kuke31 的 `all.xml.gz` 我实测：

- 压缩包约 1.34 MB，解压后约 18.4 MB；
- 510 个频道；
- 节目覆盖约 7 天（含当天，另含次日凌晨部分节目）；
- 用 chilinha 的 152 个台按 `tvg-name`/频道名匹配，命中 116 个。

116/152 是正常水平：没命中的主要是天津地方台、付费频道和咪咕体育系列，不是配置错误。不要期待“全覆盖”。

### 4.3 怎么把 EPG 换成 kuke31

有三条路：

1. **改一份自己的 M3U**：把第一行的 `url-tvg` 换成 kuke31 的地址，rtp2httpd 通过 External M3U 拉这份列表；
2. **用 Cloudflare Worker/本地脚本**：拉 mipha 和 chilinha 的列表合并（见第五节），改写头部和/或 `rtp://`、回看地址，再给 rtp2httpd 或播放器；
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

### 5.2 mipha：2026-12-06 新抓的天津移动列表，已经核实过

[mipha 的天津移动列表](https://mipha.vercel.app/iptvlist/)是另一份天津移动组播源，2026-12-06 重新抓过，我 2026-12-10 核实过：

- 组播带回看那版是 `IPTV.m3u`，地址是 `https://mipha.vercel.app/iptvlist/IPTV.m3u`，156 个台；
- 自带 `catchup-source`（154 个台）和 `?fcc=`（76 个台），EPG 头已经是 kuke31 的 `all.xml.gz`；
- 直接把它设为 rtp2httpd 的 `external_m3u` 就能用（我 2026-12-10 18:11 实测 `/playlist.m3u` 156 个台、`/epg.xml` 返回 200）；不过它自带 76 条 `?fcc=`，我现在会先在自建列表服务里去掉，见 5.3；
- 和 chilinha 比：主力台组播地址基本相同，真正地址不同的只有 2 个（环球旅游、财富天下在 mipha 里是纯 RTSP 地址）；mipha 多了天津卫视 4K、睛彩系列等，少了卡酷少儿 SD、茶频道、IPTV5+、生态环境 SD、足球 SD 这 5 个台；
- 咪咕体育 19–22 不是真缺：同一组播地址在 mipha 里叫咪咕体育 18 / 睛彩竞技 / 睛彩篮球 / 睛彩青少，是改名了，流是一样的；mipha 的名字来自机顶盒官方频道列表，更准。

注意：**别用它的全单播版 `IPTV_rtsp.m3u`** 做直播，156 个台全是 RTSP；组播带回看版 `IPTV.m3u` 是正解，2026-12-12 桥接后回看已实测可用（桥接前 RTSP 503，见第三节）。它自带的 `?fcc=` 参数建议去掉，天津移动 FCC 服务端拒绝（`result=2`，见 2.4 节）。

mipha 没有公开的源码仓库或更新日程，维护是作者手动的（上次是“发现好多频道失效了”才重新扫了一遍），不是定期更新。文件本身也没有更新日期，只能靠指纹比对：2026-12-10 的 `IPTV.m3u` 是 53,833 字节，SHA256 是 `8ac969bb70ca68b11fdc761bff306a0e0856ac89a39d00d3b42bd95bde235abc`，变了就是更新过。

2026-12-13 起，我的 `external_m3u` 不再直接指向 mipha，而是指向一个自建的列表服务：返回内容与 mipha 的 156 个台一致，自动去掉 `?fcc=`（保留 `fec=4999`），EPG 仍是 kuke31。当天实测该服务返回 156 个台、0 条 `fcc=`、154 条 `catchup-source`、56 条 `fec=4999`。mipha 直接当 `external_m3u` 的写法仍然可用，只是会保留 76 条 `?fcc=`，日志里会看到 FCC 尝试。

### 5.3 Cloudflare Worker：从合并版到只去 FCC 的最小版

先说清楚 Worker 的定位，避免重复造轮子：

- rtp2httpd 本身已经会把 `rtp://` 改写成自己的 HTTP 地址，并代理 EPG；
- 所以如果你用 rtp2httpd 的 External M3U，Worker 能做的事主要是**去掉列表里的 FCC 参数、替换掉已失效的 EPG URL**（以及可选地合并自己的补充频道）；
- 如果你让 mytv 等播放器直接加载 Worker 的 M3U，而不经过 rtp2httpd 的列表转换，那么 Worker 才需要同时改写 `rtp://` 和 `url-tvg`。

我曾按第三种架构部署过合并版（2026-12-10 部署验证）：Worker 同时拉 mipha 和 chilinha，按组播地址去重合并，mipha 优先，chilinha 只补 mipha 没有的 5 个台，一共 159 个台。合并版现在已经不再使用；**2026-12-13 起我用的是更小的版本：列表与 mipha 的 `IPTV.m3u` 同源（156 个台），去掉 URL 里的 `fcc`/`fcc-type`（保留 `fec=4999`），EPG 头继续用 kuke31。** rtp2httpd 的 `external_m3u` 指向它，rtp2httpd 自己改写 `rtp://` 并代理 EPG。当前列表实测 156 个台、0 条 `fcc=`、154 条 `catchup-source`、56 条 `fec=4999`（2026-12-13）。

下面的代码保留的是早期合并版，作为参考；最小版不需要合并逻辑，核心就是对列表文本做参数删除。原合并逻辑：环球旅游、财富天下这两个 mipha 里只有单播地址的，直播地址换成 chilinha 的组播地址，回看还留着 mipha 的。直播地址统一改成 `http://192.168.123.1:4022/rtp/`，回看地址统一改成 `http://192.168.123.1:4022/rtsp/`，EPG 统一成 kuke31，边缘缓存 1 小时。任一源拉不到就只用另一份，两份都拉不到返回 502。

核心逻辑（可直接部署）：

```js
// 合并 mipha + chilinha：按组播地址去重，mipha 优先，chilinha 补缺。
const MIPHA = "https://mipha.vercel.app/iptvlist/IPTV.m3u";
const CHILINHA =
  "https://raw.githubusercontent.com/chilinha/tv/main/mobile.m3u";
const EPG = "https://raw.githubusercontent.com/kuke31/xmlgz/main/all.xml.gz";
const ROUTER = "http://192.168.123.1:4022"; // 换成你的路由器 LAN 地址和端口

function parse(text) {
  const entries = [];
  let header = "",
    pending = null;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    if (s.startsWith("#EXTM3U")) {
      header = s;
      continue;
    }
    if (s.startsWith("#EXTINF")) {
      pending = s;
      continue;
    }
    if (s.startsWith("#")) continue;
    if (pending !== null) {
      entries.push({ extinf: pending, url: s });
      pending = null;
    }
  }
  return { header, entries };
}

const keyOf = e => e.url.split("?")[0];
const nameOf = e => e.extinf.split(",").pop().trim();

async function fetchList(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  const list = parse(await res.text());
  return list.entries.length < 50 ? null : list;
}

export default {
  async fetch(request) {
    const cache = caches.default;
    const cacheKey = new Request(request.url, { method: "GET" });
    const hit = await cache.match(cacheKey);
    if (hit) return hit;

    const [mipha, chilinha] = await Promise.all([
      fetchList(MIPHA),
      fetchList(CHILINHA),
    ]);
    if (!mipha && !chilinha)
      return new Response("both upstreams failed", { status: 502 });

    // mipha 里只有 RTSP 地址的台（环球旅游、财富天下），直播地址换成 chilinha 的组播地址
    const byName = new Map((chilinha?.entries ?? []).map(e => [nameOf(e), e]));
    const seen = new Map();
    for (const e of mipha?.entries ?? []) {
      if (e.url.startsWith("rtsp://")) {
        const alt = byName.get(nameOf(e));
        if (alt?.url.startsWith("rtp://")) e.url = alt.url;
      }
      if (!seen.has(keyOf(e))) seen.set(keyOf(e), e);
    }
    let added = 0;
    for (const e of chilinha?.entries ?? []) {
      if (!seen.has(keyOf(e))) {
        seen.set(keyOf(e), e);
        added++;
      }
    }

    const header = mipha?.header ?? `#EXTM3U url-tvg="${EPG}"`;
    const lines = [
      header,
      ...[...seen.values()].flatMap(e => [e.extinf, e.url]),
    ];
    let body = lines.join("\n") + "\n";
    body = body.replace(/rtp:\/\/([\d.:]+)/g, `${ROUTER}/rtp/$1`);
    body = body.replace(
      /catchup-source="rtsp:\/\/([^"]+)"/g,
      `catchup-source="${ROUTER}/rtsp/$1"`
    );
    body = body.replace(/^rtsp:\/\/(.+)$/gm, `${ROUTER}/rtsp/$1`);
    body = body.replace(
      /url-tvg="http:\/\/e\.erw\.cc\/e\.xml\.gz"/,
      `url-tvg="${EPG}"`
    );

    const res = new Response(body, {
      headers: {
        "content-type": "audio/x-mpegurl; charset=utf-8",
        "cache-control": "public, max-age=3600",
        "x-iptv-merged": `mipha=${mipha?.entries.length ?? 0},chilinha=${chilinha?.entries.length ?? 0},added=${added},total=${seen.size}`,
      },
    });
    await cache.put(cacheKey, res.clone());
    return res;
  },
};
```

几点说明：

- 如果你走 rtp2httpd 的 External M3U，`rtp://` 那一段改写可以删掉，只保留头部替换（以及按需去掉 `fcc` 参数）；rtp2httpd 会自己把 `rtp://` 转成 HTTP。也可以用 5.2 那节的方式直接指向 mipha 的 `IPTV.m3u`，不经过 Worker，代价是会保留 76 条 `?fcc=`，日志里会看到 FCC 尝试。
- 缓存 1 小时；源站抖动时通常还能命中旧副本。要更稳可以加 KV/定时任务，但这里不展开。
- 国内网络访问 `*.workers.dev` 可能不稳定，建议绑定自己的域名；如果路由器访问不了 Worker，Worker 方案就不适合你，改用本地脚本生成 M3U 更稳。
- Worker 只处理 M3U 文本（包括改写 EPG 地址），不代理视频流；视频流仍然走本地 rtp2httpd。
- 公开 IPTV 源可能涉及运营商条款，建议只自用，不要在文章里镜像/分发源文件。

部署方式用 `wrangler deploy` 或 Cloudflare 控制台的 Quick Edit 都可以；记得把 `ROUTER` 换成你的值。部署后验证：

```bash
curl -s https://你的-worker域名/ | head -3
curl -s https://你的-worker域名/ | grep -m1 '^http://192.168.123.1:4022/rtp/'
```

第一行应该是 `#EXTM3U x-tvg-url="https://raw.githubusercontent.com/kuke31/xmlgz/main/all.xml.gz"`，下面应该出现 `http://192.168.123.1:4022/rtp/...`。响应头里还有 `X-IPTV-Merged: mipha=156,chilinha=152,added=5,total=159`，一眼能看到合并结果。

> 上面的验证对应合并版；2026-12-13 的最小版返回头是 `x-iptv-stripped-fcc: channels=156,fcc-params-removed=76`，不再有 `X-IPTV-Merged`。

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

| 要确认的事       | 命令                                                                                                                                        | 正常表现                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 直播流真的有数据 | `curl -sS -o /dev/null -w 'size=%{size_download} speed=%{speed_download}\n' --max-time 12 'http://192.168.123.1:4022/rtp/225.2.1.111:5000'` | 12 秒约 13 MB；0 或几百字节说明没收到流                                                          |
| 组播组是否加入   | `ip maddr show dev eth1.30`（换成你自己的 IPTV 设备名）                                                                                     | 空闲时没有该组；播放时出现                                                                       |
| rtp2httpd 日志   | `logread -f \| grep -i rtp2httpd`                                                                                                           | 把日志级别调到 info（3）后，可见 `FCC: Unicast stream started successfully` 等                   |
| FCC 是否可达     | `traceroute -n -m 5 10.206.255.108`                                                                                                         | 能到 FCC 服务器；`!A`/超时说明被光猫或上游拦截；能到但日志 `result=2` 是服务端拒绝，去掉 `?fcc=` |
| IPTV 接口状态    | `ubus call network.interface.iptv status`                                                                                                   | 有 IP、有网关；没有地址先查 VLAN/DHCP                                                            |
| EPG 是否可用     | `curl -I 'http://e.erw.cc/e.xml.gz'`、`curl -I 'https://raw.githubusercontent.com/kuke31/xmlgz/main/all.xml.gz'`                            | 前者截至 2026-12 实测返回 567；后者应为 200                                                      |
| 播放列表是否正常 | `curl -s '你的-M3U-地址' \| head -3`                                                                                                        | 第一行有 `url-tvg`，下面有可播放的 URL                                                           |

**关于带宽的结论再强调一次：** 约 9.1 Mbps/台是我这套天津移动高清频道的实测；组播走 IPTV 专网，空闲零流量，不占 PPPoE 宽带。但 FCC/回看的单播会占 IPTV 专网带宽，接入线路总容量仍是共享的——不要把它说成“IPTV 绝对不影响宽带”。

---

## 八、哪些是实测，哪些是通用

为了避免读者照抄翻车，最后把结论分个类：

**我在天津移动这套环境实测的：**

- IPTV VLAN：路由器侧标签 `30` → WAN 侧 `871`、组播 `511`（2026-12-12 桥接实测）；
- FCC 服务器 `10.206.255.108:8027`，`fcc-type=huawei`；
- 光猫路由模式拦 `10.206.0.0/16`：traceroute 到光猫回 `!A`，ping `10.206.255.108` 100% 丢包；
- 路由模式下 FCC 两种协议（默认 Telecom、`fcc-type=huawei`）都是 80 ms 超时回落，回看 RTSP `503 Host is unreachable`；
- 高清台直播/回看约 9.1 Mbps，12 秒约 13.6 MB；
- 2026-12-12 桥接实测：OTHER 桥接 `PortMask=0`、`VlanPortMask=1` + VLAN 绑定 30→871，路由器 DHCP 拿 `10.180.x.x/16`、网关 `10.180.0.1`，补 `10.206.0.0/16`、`10.128.0.0/24` 两条静态路由后回看通（RTSP 200）；FCC 两种协议均被服务端拒绝 `result=2`，不要加 `?fcc=`；
- OTHER 桥接透传绑 LAN1 会占掉 LAN1 导致全家断网（已实测），不要这样改；
- kuke31 的 EPG 对 chilinha 152 个台命中 116 个；
- e.erw.cc 的 EPG 地址返回 567，chilinha 最后更新 2026-02-02；
- Worker 合并版（mipha + chilinha 补 5 = 159 个台）2026-12-10 部署验证过，现已退役；当前改用去掉 `?fcc=` 的最小版 Worker（列表与 mipha 同源，156 个台），2026-12-13 实测 0 条 `fcc=`、154 条 `catchup-source`、56 条 `fec=4999`；mipha 直接当 `external_m3u` 仍可用，但会保留 76 条 `?fcc=`。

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
- [mipha 天津移动 IPTV 列表](https://mipha.vercel.app/iptvlist/)
