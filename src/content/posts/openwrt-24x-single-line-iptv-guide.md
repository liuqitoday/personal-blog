---
author: Freddy
pubDatetime: 2026-03-13T10:50:00.000Z
modDatetime: 2026-12-10T08:30:00.000Z
title: "OpenWrt 24.x 单线复用：宽带拨号与 IPTV 直播融合（直播篇）"
tags:
  - "网络"
description: "光猫到路由器只有一根网线时，用 OpenWrt 24.x 的 DSA VLAN 同时承载 PPPoE 宽带与 IPTV 组播，再用 rtp2httpd 把组播转成 HTTP，让局域网任意设备看直播。含天津移动实测参数、无机顶盒方案与排障命令。"
---

把 IPTV 融进局域网，让手机、电视、电脑都能看直播，这件事本身不复杂；真正容易翻车的是**光猫配置、VLAN 划分和组播的接收路径**。这篇只讲第一阶段：**直播**。

FCC 快速换台、回看、EPG 和播放列表维护放在[进阶篇](/posts/openwrt-24x-single-line-iptv-advanced/)里。先把直播跑通，再动那些东西，排障会简单很多。

## 先约定本文的示例环境

下面的示例值来自我在天津移动的实测环境，**不是通用默认值**，照抄前请换成你自己的：

| 项目 | 本文示例 | 说明 |
| --- | --- | --- |
| 光猫管理地址 | `192.168.1.1` | 你家可能不同 |
| 路由器 LAN | `192.168.123.1` | OpenWrt 的 LAN 地址 |
| IPTV VLAN | `30` | 天津移动实测；同城不同光猫仍可能不同 |
| 组播 VLAN | 不单独配置 | 我这套环境组播走 IPTV VLAN，社区提到的 `511` 未验证 |
| rtp2httpd 端口 | `4022` | 默认是 `5140`，我在 LuCI 里改成了 `4022` |
| 上游接口 | `wan.30` / `eth1.30` | 取决于你的 WAN 底层设备名 |

> 如果你刚装好 rtp2httpd、什么都没改，端口就是 `5140`。本文后面统一写 `192.168.123.1:4022`，你按自己的地址和端口替换即可。

---

## 一、动手前先理清四件事

### 1. 单线复用本质是 VLAN Trunk

物理上只有一根网线连接光猫和路由器，要同时跑两套业务，就必须把它当成 **Trunk 口**：

- 一套 VLAN 负责 PPPoE 宽带上网；
- 一套 VLAN 负责 IPTV 专网；
- 两者通过 802.1Q 标签区分，互不干扰。

### 2. 光猫是绝对前提：Internet 桥接，IPTV 也建议桥接

如果光猫连接 OpenWrt 的那个端口，没有同时绑定/透传 Internet 和 IPTV 的对应 VLAN，OpenWrt 里怎么配都不可能成功。

除了 VLAN，还要看光猫里 IPTV 业务的工作模式：

- **桥接**：光猫只做二层透传，路由器通过 DHCP（或当地要求的 PPPoE）直接从运营商 IPTV 网络拿到地址。这是本文推荐的模式。
- **路由**：光猫自己做 IPTV 的拨号/地址分配/NAT。直播组播有时仍能看到，但路由器的单播流量要去运营商的 FCC/回看网段时，可能被光猫拦住。我在天津移动这套环境就遇到过：光猫 IPTV 处于路由模式时，`10.206.0.0/16` 不通，FCC 起不来；改成桥接后才通。细节放在[进阶篇](/posts/openwrt-24x-single-line-iptv-advanced/)。

> **如果你还在用运营商机顶盒**：把 IPTV 改成桥接可能影响机顶盒的拨号/认证。本文面向的是无机顶盒、软终端（手机/电视/电脑）场景；有 STB 的读者请先确认改动不会影响家里的电视业务。

### 3. 直播、FCC、回看不是一回事

很多人把这三个概念混在一起，排障时就容易走错方向：

- **直播（组播）**：重点是 VLAN、组播加入和 `rtp2httpd` 把 RTP 转 HTTP。**在这套环境里，直播组播不需要机顶盒身份**，但需要网络层准入（VLAN、IPTV 地址、IGMP）。
- **FCC（快速换台）**：换台时先向 FCC 服务器拉一小段单播，快速出画面，再切回组播。需要 IPTV 内网地址、FCC 服务器地址和正确的路由。
- **回看（Catchup）**：时移回放，需要 M3U 里的 `catchup-source`，可能还涉及回看账号/token。

**黄金法则：先跑通直播，再追求 FCC/回看。** 直播都不通时，不要先去调 FCC。

### 4. IGMP Snooping 与 IGMP Proxy

不要轻信“一律全开”或“一律全关”：

- **IGMP Snooping（二层）**：防止组播在局域网内泛洪。一开电视全网卡死，优先怀疑它。
- **IGMP Proxy（三层）**：让组播跨网段转发。光猫直连能看、接路由器不行，优先怀疑它。
- `rtp2httpd` 通过 Linux 内核 Socket 自行加入组播组，**通常不需要额外安装 igmpproxy**。两者同时运行可能引入额外的 IGMP 行为，排障时先只保留一种，避免互相干扰。不装 igmpproxy 时确实收不到组播流，再把它作为排障手段尝试。

---

## 二、OpenWrt 24.x 的 DSA 差异

网上的大量教程基于老版本的 `swconfig` 架构编写，直接照抄会找不到菜单。OpenWrt 24.x 用户注意：

1. **DSA 架构在 OpenWrt 24.x 上已是主流**：VLAN 配置不再使用 `eth0.1` 这种命名或“交换机（Switch）”页面，而是“网络 → 设备（Devices）”和“网络 → 接口（Interfaces）”的层级分离。
2. **设备与接口的区别**：
   - **设备**偏底层：`wan`、`eth1`、`wan.30`、`eth1.30`（VLAN 子设备）。
   - **接口**偏协议层：把 PPPoE 或 DHCP 协议绑定到特定设备上。
3. **不要随便乱动 `br-lan`**：第一阶段只需在 WAN 侧物理设备上拆逻辑接口，除非你要专门划一个物理 LAN 口给机顶盒，否则不需要配置桥 VLAN 过滤。
4. **包管理器**：OpenWrt 24.10 稳定版仍使用 `opkg`；snapshot/主线分支已切换为 `apk`。安装插件前按固件版本选择命令。

---

## 三、实战步骤

### 第 0 步：备份是唯一的后悔药

在 LuCI 中进入“系统 → 备份 / 升级”导出配置，或者通过 SSH 备份 `/etc/config/network`、`/etc/config/firewall` 和 `/etc/config/dhcp`。

### 第 1 步：确认 WAN 设备与 IPTV VLAN

1. 进入“网络 → 接口”，查看当前 `WAN` 接口绑定的是哪个底层设备（例如 `wan`，也可能显示为 `eth1 (wan)`，或者已经带 VLAN 的 `wan.41` / `eth1.41`）。如果你现在能正常上网，**千万不要随意更改当前的 WAN 接口本身**。
2. 获取本地真实的 IPTV VLAN ID。切勿照搬网上的数字，必须以你本地光猫配置和抓包结果为准。
   - 天津移动这套环境实测 IPTV VLAN 是 `30`。
   - 同城不同分局、不同光猫仍可能不同；如果 `30` 拿不到地址，先抓包确认。
   - 社区提到的组播 VLAN `511`，我这套环境未验证，本文不依赖它；不要照抄。
3. 确认光猫里 IPTV 业务是**桥接**还是**路由**。本文的直播配置默认按桥接写；路由模式下的 FCC/回看问题见进阶篇。

### 第 2 步：在 WAN 设备上创建 802.1Q VLAN 子设备

1. 进入“网络 → 设备”，点击“添加设备配置”。
2. 类型选择 **802.1Q VLAN（8021q）**。
3. **基础设备**选择当前 WAN 接口实际绑定的底层设备（例如 `wan`，或 `eth1 (wan)` 这种显示方式）。
4. **VLAN ID** 填入你的 IPTV VLAN（本文示例为 `30`）。
5. 保存后，新设备命名通常是“基础设备名 + `.VLANID`”，例如 `wan.30` 或 `eth1.30`。

### 第 3 步：创建并配置 IPTV 接口

1. 进入“网络 → 接口”，点击“添加新接口”，命名为 `iptv`。
2. 设备选择刚才创建的 VLAN 子设备（例如 `wan.30` 或 `eth1.30`）。
3. **协议选择策略**：
   - **先试 DHCP 客户端**：适合大多数地区的第一步验证。
   - **如果当地明确要求 PPPoE**：部分地区 IPTV 需要独立拨号，按实际情况选择 PPPoE 并填入机顶盒专用账号。
4. 进入该接口的“高级设置”，**务必进行以下操作**（防止干扰正常上网）：
   - 取消勾选“使用默认网关”。
   - 关闭“使用对端通告的 DNS 服务器”。
   - 关闭“IPv6 前缀委派”。
   - 如果是 PPPoE 模式，将网关跃迁值（metric）设置得比普通 WAN 更大（更靠后）。

**关于 DHCP 鉴权：**

如果 DHCP 长时间拿不到地址，可能是运营商对 IPTV 专网做了准入限制。常见的有：

- DHCP Option 60（Vendor Class，厂商类标识）；
- DHCP Option 12（主机名）、Option 61（客户端标识）；
- MAC 绑定；
- 独立的 PPPoE 账号。

路由模式下通常由光猫代做 DHCP/鉴权；**桥接模式下路由器直接面对运营商 DHCP，才更容易遇到 Option 60 这类要求**。如果你还有机顶盒，可以抓它的开机 DHCP 流程；没有机顶盒，先试运营商/光猫常见厂商类标识，或直接问宽带师傅，不要盲目克隆别人的 MAC。

### 第 4 步：独立防火墙区域设置

1. 进入“网络 → 防火墙”，新增一个名为 `iptv` 的 zone（区域）。
2. 覆盖网络勾选刚才建立的 `iptv` 接口。
3. 基本策略设置为：**入站（Input）ACCEPT，出站（Output）ACCEPT，转发（Forward）REJECT**。这是便于初期调试的宽松配置。
4. **关于入站收紧**：很多教程会说“稳定后把 Input 改成 REJECT，只放行 IGMP”。**不要直接这么做。** 原因：
   - 直播的 RTP 是发往路由器的 **UDP** 流量，不是 IGMP；只放行 IGMP 会把组播画面挡掉。
   - FCC/回看的单播回包也需要入站放行；只放行 IGMP 同样不够。
   - 如果要收紧，至少按 rtp2httpd 的排障文档放行：IGMP；目标地址为频道组播地址或运营商组播网段的 UDP；以及 FCC 本地回包端口范围（可先用 `fcc-listen-port-range` 固定，再在防火墙放行）。运营商媒体源地址可能变化，只按来源 IP 和目标端口放行通常不够。
   - 对大多数家庭场景，IPTV 是独立 VLAN，保持 Input ACCEPT 更省事、更不容易误伤。
5. **关于动态伪装（Masquerading）**：**默认不要开。**
   - 它解决不了“光猫路由模式不转发 `10.206.0.0/16`”的问题——那是上游网络的策略，不是 NAT 能修的。
   - `rtp2httpd` 是路由器本机进程，流量走 **OUTPUT**，不经过 forward/masquerade。
   - 只有当你让局域网设备直接访问 IPTV 单播网，或者 `rtp2httpd` 跑在 NAS/二级路由/容器后面时，才需要另行考虑 NAT/端口转发。

### 第 5 步：安装与配置 rtp2httpd

[rtp2httpd](https://rtp2httpd.com) 是一个社区开源项目，能把 IPTV 组播（RTP/UDP）转成 HTTP 单播流，降低局域网设备播放的门槛。它还支持 FCC、内置 Web 播放器等进阶功能。

> **版本说明**：本文验证于 **rtp2httpd 3.17.2**。官方安装脚本默认拉最新版，后续版本的界面和参数可能变化。

**安装：**

```bash
uclient-fetch -q -O - https://raw.githubusercontent.com/stackia/rtp2httpd/main/scripts/install-openwrt.sh | sh
```

安装脚本会提示选择 GitHub 访问方式；国内网络直连失败时，可以选 `ghfast.top` 或 `gh-proxy.com` 镜像。如果连脚本本身都拉不下来，先用能访问的镜像/代理把 `install-openwrt.sh` 下载到路由器，再执行 `sh install-openwrt.sh`。安装完成后会自动部署主程序、LuCI 管理界面和语言包。更多安装方式见 [官方文档](https://rtp2httpd.com/guide/installation)。

**配置服务：**

1. 在 LuCI 的“服务”菜单中找到 `rtp2httpd`，勾选“启用”。
2. **端口**：默认 `5140`。本文作者改成了 `4022`；你按自己的监听端口写后面的 URL 即可。
3. **上游接口**：极其关键，必须指定为你创建的 `iptv` 接口（或其底层设备 `wan.30` / `eth1.30`）。接口配错是“服务启动了但播不出画面”的最常见原因。
4. **外部 M3U（可选）**：rtp2httpd 可以直接拉取 M3U，自动把 `rtp://` 改写成自己的 HTTP 地址，并代理 EPG。播放列表和 EPG 的细节放在[进阶篇](/posts/openwrt-24x-single-line-iptv-advanced/)；第一阶段用单个测试地址就够了。

> **`--noconfig` 的坑**：LuCI 安装的 init 脚本默认 `use_config_file=0`，会用 `--noconfig` 启动 rtp2httpd。此时你手动编辑 `/etc/rtp2httpd.conf` **不会生效**。要么在 LuCI 勾选 “Use config file instead of individual options”，要么改 `/etc/config/rtp2httpd`，要么手动用 `--config` 指定配置文件。这个坑不少人踩过。

### 第 6 步：测试验证

1. 浏览器访问 `http://192.168.123.1:4022/status`，确认服务运行正常且不报错。
2. 用一个已知有效的组播地址测试 HTTP 流。天津移动这套环境的天津卫视是 `225.2.1.111:5000`，对应：

   ```text
   http://192.168.123.1:4022/rtp/225.2.1.111:5000
   ```

3. 也可以访问 `http://192.168.123.1:4022/player`，用 rtp2httpd 内置的 Web 播放器测试。

**三个我在用的检查法：**

- **看流有没有真的下来**：用 `curl` 拉 12 秒，正常应该有几 MB 到十几 MB（我这套环境一个高清台约 8.6 Mbps，12 秒约 13 MB）：

  ```bash
  curl -sS -o /dev/null \
    -w 'size=%{size_download} speed=%{speed_download}\n' \
    --max-time 12 \
    'http://192.168.123.1:4022/rtp/225.2.1.111:5000'
  ```

  如果 size 是 0 或只有几百字节，优先查：上游接口是否选对、防火墙是否放行、IGMP 有没有真正发出。固件没有 `curl` 的话，先按包管理器安装（24.10 用 `opkg install curl`，apk 固件用 `apk add curl`）。

- **看组播组有没有加入**：空闲时不应该有该频道的组播组，播放时才出现：

  ```bash
  ip maddr show dev wan.30
  ```

  接口名按你的实际设备替换。停止播放后可能有短暂残留，别把它当成唯一判据。

- **看 rtp2httpd 日志**：

  ```bash
  logread -f | grep -iE "rtp2httpd|rtp2httpd"
  ```

  > 两个容易踩的坑：syslog 标签是 `rtp2httpd`，不是二进制名 `rtp2httpd`，只 grep `rtp2httpd` 会一条都看不到；另外默认日志级别是 1（只记 error），`Successfully joined group` 和 `FCC: Unicast stream started successfully` 都是 info 级，需要把 LuCI 里的日志级别调到 3（info）才会出现；FCC 超时是 warn 级，调到 2 即可。

  调到对应级别后，正常起播会看到 `Successfully joined group` 之类的日志；FCC 成功会看到 `FCC: Unicast stream started successfully`；FCC 不可达会看到 `FCC: Server response timeout (80 ms), falling back to multicast`。后者说明单播没通，但组播回退仍能播，只是换台慢。

**关于带宽：**

- 我这套天津移动环境，一个高清频道实测约 **8.6 Mbps**；4K 频道会更高。
- 组播走 IPTV 专网，空闲时零流量，**不占 PPPoE 宽带**；但“IPTV 完全不影响宽带”这句话不要绝对化——FCC/回看的单播会占 IPTV 专网带宽，接入线路的总容量仍然是共享的。
- 如果你只有 100M 宽带，同时看多个 4K 频道，仍要看光猫/OLT 的 IPTV 带宽配置，而不是只看宽带套餐。

---

## 四、没有机顶盒能不能玩？

可以，但要分清“直播”和“回看”：

- **直播组播**：不需要机顶盒身份。需要的是二层进 IPTV VLAN、拿到 IPTV 内网地址、能发 IGMP。我这套环境就是无机顶盒，直播正常。
- **FCC**：协议本身不带机顶盒账号鉴权，但依赖 FCC 服务器可达、IPTV 内网地址和正确路由。光猫路由模式可能拦住它；细节见进阶篇。
- **回看**：可能需要回看账号/token，或者 M3U 里的 `catchup-source`。没有机顶盒不一定拿不到，但不要默认它一定能用；单独验证。

网络准入才是真正的门槛：VLAN、DHCP Option 60/12/61、MAC 绑定、独立 PPPoE 账号。路由模式下通常由光猫代做；桥接模式下才由路由器直接面对运营商 DHCP。**“需要 Option 60”是可能，不是一定**——不同地区、不同光猫的 DHCP 策略不一样，以你自己的 DHCP 结果为准。

---

## 五、常见问题

| 现象 | 优先检查 |
| --- | --- |
| 服务启动了，但播放器一直转圈 | 上游接口是否选了 `iptv`；防火墙是否放行组播 UDP；`ip maddr` 有没有组播组 |
| IPTV 接口拿不到 DHCP 地址 | VLAN ID 是否正确；光猫 IPTV 是否桥接；是否需要 Option 60/12/61 或 MAC 绑定 |
| `ip maddr` 有组播组，但 `curl` 没数据 | 光猫/OLT 是否真的把组播送到这个 VLAN；防火墙是否挡了 UDP；IGMP Snooping/Querier 是否正常 |
| 只有部分频道能播 | 源本身失效；该频道是否在当前 IPTV 套餐/组播网内；带宽是否够 |
| 换台很慢，日志有 80 ms 超时 | FCC 单播没通；先看光猫 IPTV 模式、FCC 地址和路由，见进阶篇 |
| `http://路由器:端口/status` 打不开 | 端口是否写错（默认 5140，本文示例 4022）；防火墙 Input 是否放行；服务是否真的启动 |
| 看着看着卡顿 | Wi-Fi/播放器缓冲；IGMP Snooping 设置；同网段是否有其他组播接收者争抢 |

---

## 结语

做到这里，局域网应该已经能稳定看 IPTV 直播了。这是第一阶段的目标。

如果你还想折腾 **FCC 快速换台、回看、EPG、播放列表自动更新**，以及想搞清楚“为什么光猫路由模式会拦、masquerading 为什么没用、`--noconfig` 为什么让配置不生效”，继续看[进阶篇](/posts/openwrt-24x-single-line-iptv-advanced/)。

最后提醒一句：本文的 VLAN、地址、端口都来自我这套天津移动环境，**方法可以复用，数值不要照搬**。先抓包、先 traceroute、先看日志，再改配置。
