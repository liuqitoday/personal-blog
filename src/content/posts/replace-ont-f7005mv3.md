---
author: Freddy
pubDatetime: 2026-12-13T03:00:00.000Z
title: "自己换光猫：中兴 F7005MV3 替换 F7610MV3，把千兆口换成 2.5G"
tags:
  - "网络"
description: "天津移动 XG-PON 1000M 环境，把中兴 F7610MV3 换成 F7005MV3 的完整记录：USB 备份、离线改 SN/LOID/MAC、PON 注册、INTERNET 桥接、2.5G 口 PPPoE，以及 IPTV 单线桥接与回看。含踩坑清单、回滚方案；所有敏感参数均已脱敏。"
---

家里宽带是 1000M，但老光猫只有千兆口，测速长期卡在 970 Mbps 左右；换了一台中兴 F7005MV3（XG-PON ONU，带一个 2.5G 口）之后，路由器 `eth1` 协商到 2500M，PPPoE 实测下载约 1.17 Gbps。这篇记录换猫的完整过程：备份、离线改身份、注册、桥接、IPTV 单线复用，以及中间踩过的坑。

IPTV 的直播、回看和 FCC 细节已经拆成两篇：[直播篇](/posts/openwrt-24x-single-line-iptv-guide/)和[进阶篇](/posts/openwrt-24x-single-line-iptv-advanced/)。这篇只讲“换猫本身”，IPTV 部分只保留和换猫相关的步骤。

> **隐私说明**：文中所有 SN、MAC、LOID、设备标识、密码、机器码、配置备份哈希都写成占位符或示例值。真实值只保存在本地，不要贴到评论区、issue、网盘或任何公开仓库。
>
> **风险说明**：换光猫涉及运营商的线路认证和远程管理。不同地区、不同运营商的政策不一样，有的会让装维直接换绑，有的只认原设备。本文只是我在天津移动这套环境里的个人记录，不构成对运营商条款的建议；动手前先确认当地政策，并保留老光猫作为回滚。

## 一、为什么换：千兆口先到顶

- 老猫是中兴 F7610MV3，四个千兆口，WiFi 6。1000M 宽带跑满千兆口时，实测约 970 Mbps，这是物理口的上限，不是套餐问题。
- 新猫 F7005MV3 有一个 2.5G 口（LAN1，最右侧）和三个千兆口，没有 WiFi、没有电话口。我这台机器的硬件是 ZX279133 双核 Cortex-A53、512MB DDR3、256MB SPI NAND，足够做纯桥接。
- 路由器是 iStoreOS（OpenWrt 24.10），WAN 口 `eth1` 支持 2.5G。换猫后 `cat /sys/class/net/eth1/speed` 返回 `2500`，测速约 1169 Mbps；老猫时期约 970 Mbps。
- 老猫的 WiFi 本来就没启用，家里也没有固话，所以新猫砍掉 WiFi/电话口对这套环境没有影响。**如果你在用光猫的 WiFi 或固话，先确认新猫能不能满足，别只看 2.5G 口。**

我没有刷第三方固件。原厂固件 + Telnet 改配置 + 路由器 PPPoE 拨号，已经能满足“桥接 + 2.5G”的目标；刷机收益不大，变砖风险却是实打实的。下面的步骤也全部基于原厂固件。

## 二、换猫到底换了什么

运营商不是“认这台机器”，而是认线路上的几个身份参数：

| 参数          | 作用                    | 我这次的处理                   |
| ------------- | ----------------------- | ------------------------------ |
| SN（GPON SN） | OLT 识别 ONU 的主要标识 | 把老猫的 SN 写到新猫           |
| LOID / REG_ID | 部分地区的光路注册/认证 | 照抄老猫的 LOID 和 REG_ID      |
| MAC1–MAC8     | 设备侧 MAC、业务 MAC    | 照抄老猫的 8 个 MAC            |
| 设备标识号    | 运营商系统里的终端标识  | 由 OUI + SN 组成，随 SN 一起变 |

理论上两条路：

1. **让运营商换绑**：打 10086 / 找装维，把老猫的 SN 解绑，把新猫的 SN 录进系统。这是最“正规”的方式，但各地政策、装维权限差别很大，有的地区根本不支持用户自备光猫。
2. **离线克隆老猫身份**：在新猫不插光纤的情况下，把老猫的 SN、LOID、MAC 写进去，让 OLT 认为还是原来那台设备。我走的是这条路。

第二条路的前提是：**老猫还在、还能读配置、你愿意承担运营商侧的风险**。如果运营商系统里对 SN 做了强绑定，克隆后可能拨号 691、ITMS 掉线，甚至被判定为异常终端；遇到这种，不要再反复试密码，直接找装维解绑。

> 老猫是唯一的回滚。不要扔、不要恢复出厂、不要删配置。新猫方案失败时，光纤插回老猫、路由器 WAN 插回老猫，至少能恢复上网和直播。

## 三、设备、工具和红线

### 3.1 设备

| 项目     | 我这套环境                                           |
| -------- | ---------------------------------------------------- |
| 线路     | 天津移动 XG-PON 1000M                                |
| 老猫     | 中兴 F7610MV3，4×千兆，WiFi 6                        |
| 新猫     | 中兴 F7005MV3，1×2.5G + 3×千兆 + 2×USB，无 WiFi/电话 |
| 路由器   | iStoreOS（OpenWrt 24.10），WAN 为 `eth1`             |
| 管理方式 | 电脑直连光猫 LAN2/3/4，`http://192.168.1.1/`         |

### 3.2 工具

- 一台 Windows 电脑（Telnet、PowerShell 脚本和 zxcfg 都在 Windows 上操作；Linux/macOS 也可以，但命令要自己换）。
- 一个 **FAT32** U 盘（不要 NTFS/exFAT），用来备份和恢复光猫配置。
- Telnet 客户端；Windows 自带 `telnet` 可选安装，或者用 PuTTY。
- `zxcfg`：解包/打包中兴光猫配置。仓库见文末参考。
- `zteOnu`（可选）：Telnet 没开时尝试打开。新批次不一定支持，打不开就停，不要反复重置。

### 3.3 红线

1. **先备份，再改**。备份没做完，不要动 SN/MAC。
2. **改身份必须在断光纤的状态下做**。插着光纤改身份，容易触发运营商侧注册/远程管理，风险更高。
3. **不要重置新猫**。新批次重置后 Telnet 可能打不开，而解包配置又需要机器码，容易进入“要机器码才能解包、要 Telnet 才能取机器码”的死循环。
4. **不要刷固件、不要动系统分区、不要擦 u-boot / parameter tags**。这些操作失败后很难救回来。
5. **不要用“透明”桥接绑定 LAN1**。这是实测会全家断网的做法，后面会讲正确姿势。
6. **不要把 SN、MAC、LOID、机器码、配置备份发到任何公开地方**。包括本文的评论区。

## 四、先记录老猫的身份（脱敏示例）

把下面这些值抄到一个本地文件里，最好再拍一张老猫背面标签的照片：

| 字段              | 示例占位            | 从哪里读                                        |
| ----------------- | ------------------- | ----------------------------------------------- |
| SN                | `<旧猫 SN>`         | 机身标签、光猫后台状态页、Telnet `setmac show2` |
| 厂商 ID           | `<VENDORID>`        | SN 前 4 位，中兴通常是 `ZTEG`                   |
| GPON SN           | `<GPONSN>`          | SN 后 8 位                                      |
| OUI               | `<OUI>`             | 6 位十六进制，和 SN 一起组成设备标识号          |
| 设备标识号        | `<OUI>-<SN>`        | 后台状态页                                      |
| LOID              | `<LOID>`            | 宽带业务页/装维资料                             |
| REG_ID / PASSWORD | `<REG_ID>`          | 同上；有的地区为空                              |
| MAC1–MAC8         | `<MAC1>` … `<MAC8>` | Telnet `setmac show2`，或后台设备信息           |
| EN                | `<EN>`              | 标签上的设备编号，部分运营商使用                |

几个容易踩的点：

- **标签上的 MAC 不一定是 MAC1**。我这台老猫标签上印的 MAC 实际对应 `MAC4`，不是 `MAC1`。不要按“标签 MAC = MAC1”去做偏移，也不要用“多个 WAN MAC 取最小”的老说法。最稳的办法是 Telnet 跑 `setmac show2`，把 8 个 MAC 全部抄下来。
- **SN 要拆对**。中兴的 SN 一般由 4 位厂商 ID + 8 位序列号组成；`setmac` 里要分别写 `VENDORID`、`GPONSN`、`OUI` 和完整的 `SN`。少写一个字段，OLT 可能就不认。
- **LOID 和 REG_ID 可能相同，也可能是两个值**。照抄，不要猜。
- **不同光猫的配置备份加密 key 不同**。老猫的备份不一定能用新猫的机器码解开；备份是回滚用的，不是跨设备恢复用的。

## 五、备份新猫、取机器码、验证 zxcfg

### 5.1 USB 备份原厂配置

1. FAT32 U 盘插新猫 USB 口。
2. 超管账号登录 `http://192.168.1.1/start.ghtml`。默认超管账号通常是 `CMCCAdmin`，密码因批次/运营商而异，以机身标签或装维为准；我这台的默认密码没有被改过，但**具体值不写进文章**。
3. 「管理 → 设备管理 → USB 备份配置 → 开始备份」。
4. U 盘会生成 `e8_Config_Backup/ctce8_<型号>.cfg`，复制到电脑，记为“原厂备份”。
5. 改完 IPTV 桥接后再备份一次，记为“当前配置”。两份分开存，不要互相覆盖。

> 原厂备份是恢复出厂状态的依据；当前配置备份是恢复你改完桥接后的状态。两者的用途不同，文件名也建议加前缀区分。

### 5.2 打开 Telnet

我这台新猫的 Telnet 默认是开的，账号密码是中兴常见的默认值；**具体密码不写进文章，脚本里也不要写死**。如果你的机器 Telnet 关闭：

1. 先试 `zteOnu`：
   ```bash
   ./zteonu -i 192.168.1.1 --telnet
   ```
2. 新批次可以试 `--new` 模式，但作者也说明未在真机确认；打不开就停，不要为了开 Telnet 去重置。
3. Telnet 打开后，用 `sendcmd 1 DB save` 之类命令持久化配置。

Telnet 能进之后，先跑只读命令确认身份：

```sh
setmac show2
```

把完整输出保存到本地，重点核对 SN、LOID、MAC1–MAC8 是否与老猫一致。

### 5.3 取 32 位机器码

机器码是中兴配置备份的加密 key，每台设备不同。Telnet 执行：

```sh
hexdump -c -s 0x42 -n 32 /tagparam/paramtag | sed 's/^.\{7\}//g;s/ //g' | awk '{ORS=(NR%2==0)?"":""; print}' | sed 's/$/\n/g'
```

返回一个 32 位字符串，保存到本地文件（例如 `machinecode.txt`），**不要发到网上**。zxcfg 解包/打包、配置恢复都要用它。

### 5.4 用 zxcfg 做一次原样打包验证

这一步不是改配置，而是证明“机器码 + 工具”能把你自己的备份原样还原。还原不了，就不要继续改身份。

解包：

```powershell
zxcfg.exe -i ctce8_<型号>.cfg -o ctce8_<型号>.xml -m 0 -k <32位机器码> -g 1
```

再原样打包：

```powershell
zxcfg.exe -i ctce8_<型号>.xml -o repack.cfg -m 2 -t 2 -k <32位机器码> -g 1 -n <型号> -l 1
```

校验 `repack.cfg` 和原厂备份的 SHA256/MD5 是否一致。**必须完全一致**才继续。

我踩过的坑：

- `-n` 只写型号，不要带 `ZXHN ` 前缀；写成 `-n "ZXHN <型号>"` 会得到不同大小的文件。
- `-l 1` 不能漏；漏了也会导致打包结果和原始文件不一致。
- 不同版本的 zxcfg 参数可能略有差异，先看 `zxcfg.exe --help`，不要照抄别人的命令。

## 六、离线改身份（不插光纤）

### 6.1 切到“集采”区域

先只读：

```sh
cat /etc/init.d/regioncode
cat /userconfig/flag_type
```

我这台机器上能看到 `403:Tianjin`、`466:Jicai`，活动区域是 `403`。天津区域下直接写 SN/MAC 会失败，所以先切到 `466`：

```sh
upgradetest sfactoryconf 466
cat /userconfig/flag_type    # 应为 current : 466
```

**不要用 `upgradetest sdefconf`**：它只改默认配置标志、删配置并重启，实测区域标志仍然是 403。也不要用 `setmac 1 2208 466` 当区域开关。

### 6.2 写 SN

```sh
setmac 1 2176 <VENDORID>      # 厂商 ID，例如 ZTEG
setmac 1 2177 <GPONSN>        # SN 后 8 位
setmac 1 768  <OUI>           # 6 位十六进制
setmac 1 512  <旧猫 SN>       # 完整 SN
```

### 6.3 写 LOID / REG_ID

```sh
setmac 1 2180 <LOID>
setmac 1 2179 <REG_ID/PASSWORD>
```

不要填 `2181` / `2178`（PONPASSWD / GPONPWD），除非你的运营商明确要求；也不要填 `32769`（PONMAC），除非装维给了值。

### 6.4 写 MAC1–MAC8

```sh
setmac 1 256 <MAC1>
setmac 1 257 <MAC2>
setmac 1 258 <MAC3>
setmac 1 259 <MAC4>
setmac 1 260 <MAC5>
setmac 1 261 <MAC6>
setmac 1 262 <MAC7>
setmac 1 263 <MAC8>
```

八个都要写，顺序不要错。再次提醒：标签 MAC 不一定是 MAC1，以 `setmac show2` 为准。

### 6.5 切回天津并重启

```sh
upgradetest sfactoryconf 403
cat /userconfig/flag_type    # 应为 current : 403
```

然后重启一次，让新 MAC 生效。重启后检查 `br0`、`eth0`、`pon0` 的 MAC 是否已经是老猫的 `MAC1`。

### 6.6 提权并固定 ITMS 状态

```sh
sendcmd 1 DB set DevAuthInfo 1 Level 1
sendcmd 1 DB set PDTCTUSERINFO 0 Status 0
sendcmd 1 DB set PDTCTUSERINFO 0 Result 1
sendcmd 1 DB set PDTCTUSERINFO 0 UserName <LOID>
sendcmd 1 DB save
```

这一步是为了让光猫的 Web 管理权限和 ITMS 注册状态符合预期。不同固件版本的字段可能不同，先 `sendcmd 1 DB p PDTCTUSERINFO` 看一遍再改。

### 6.7 改身份后的核对

- `setmac show2`：SN、LOID、REG_ID、MAC1–MAC8 全部正确。
- `flag_type` 回到 `403`。
- Telnet 还能连。

这三项不对，就不要继续。接下来先建 INTERNET 桥接（第七节），桥接建好后再做插光纤前的最后核对。

## 七、建 INTERNET 桥接（第一次失败的原因）

第一次换猫失败，不是因为 SN 写错，也不是因为宽带密码不对，而是新猫原厂只有 `1_TR069_R_VID_2583` 这一条管理连接，没有 INTERNET 桥接 WAN，路由器的 PPPoE 根本没有通道。

### 7.1 Web UI 方式

1. 超管登录后台。
2. 「网络 → 宽带设置 → 新建连接」。
3. 业务类型选 **INTERNET**。
4. 连接模式选 **桥接**。
5. VLAN 模式选 **改写(tag)**。
6. VLAN ID 填 **2061**（这是我这套天津移动的值，你的可能不同）。
7. 勾选 IPv4/IPv6。
8. 绑定 **LAN1**（也就是 2.5G 口，最右侧）。
9. 保存。

### 7.2 命令行复核

```sh
sendcmd 1 DB p WANC
sendcmd 1 DB p MultiWancConfProduct
sendcmd 1 DB p PortBinding
```

应看到：

- INTERNET 连接名类似 `2_INTERNET_B_VID_2061`，`VLANID=2061`，桥接。
- `MultiWancConfProduct` 里 INTERNET 行的 `PortMask=1`。
- `PortBinding` 里 `WCPPP1 → IGD.LD1.ETH1`。

不要删 `1_TR069_R_VID_2583`。它是远程管理/ITMS 通道，删了可能影响运营商侧管理，也影响后续排查。

### 7.3 插光纤前最后核对

- `setmac show2`：身份值仍然正确。
- `flag_type` 是 `403`。
- `sendcmd 1 DB p WANC` 至少有两行，包含 `2_INTERNET_B_VID_2061`。
- `PortBinding` 是 `WCPPP1 → IGD.LD1.ETH1`，INTERNET 行 `PortMask=1`。
- Telnet 还能连。

任何一项不对，都不要插光纤。

## 八、插光纤、PON 注册、PPPoE

1. 新猫断电，插光纤，再上电。
2. 后台看 PON 状态，到 **O5** 即注册成功。记录 RX/TX 光功率；我这台大约 RX `-14 dBm`、TX `+5 dBm`，只要在正常范围即可。
3. 路由器 WAN 插新猫 **LAN1（2.5G 口）**。
4. iStoreOS 的 WAN 保持 **`eth1` untagged PPPoE**；不要改成 DHCP，也不要用 `eth1.30` 拨号。
5. 验证：
   - PPPoE 拨号成功，普通上网正常；
   - `cat /sys/class/net/eth1/speed` 返回 `2500`；
   - 默认路由是 `default via <运营商网关> dev pppoe-wan`，不是 IPTV 的网关。

如果 PPPoE 报 691 或认证失败：

- 逐字核对 SN / LOID / REG_ID，一个字符都不能错。
- 后台提示“终端已在 ITMS 平台注册过”，自己解不了，打 10086 / 找装维解绑老 SN。
- 不要反复试密码，不要重置光猫。

## 九、关 TR-069（可选，但建议）

TR-069 是运营商的远程管理通道。它可能下发配置、改超管密码、改 WiFi 参数。对“自己换猫 + 桥接”的场景，建议关掉使能，但**保留连接本身**：

```sh
sendcmd 1 DB set MgtServer 0 Tr069Enable 0
sendcmd 1 DB set MgtServer 0 PeriodicInformEnable 0
sendcmd 1 DB save
```

不要删 `1_TR069_R_VID_2583`。删了会失去远程管理和部分 ITMS 通道，而且本次操作不需要删。

时间顺序上，严格说是“PON 到 O5、上网正常后再关”。我这次是在插光纤前就关了，结果 ITMS 下发可能卡在 30% 左右，但桥接上网不受影响；不要把这个 30% 误判成 PON 注册失败。

## 十、IPTV 单线桥接：ONT + 路由器

目标是：路由器到光猫只有一根 2.5G 网线，同时承载上网和 IPTV：

- 上网：untagged PPPoE → 光猫 INTERNET 桥接 VLAN `2061`；
- IPTV：路由器 tagged VLAN `30` → 光猫 VLAN 绑定改写为 WAN VLAN `871` → OTHER 桥接（组播 VLAN `511`）。

### 10.1 光猫侧

1. 新建 OTHER 桥接：业务类型 OTHER、连接模式桥接、VLAN 模式改写(tag)、VLAN ID `871`、组播 VLAN `511`、IPv4/IPv6、**不要绑定任何 LAN 口**。
2. 创建后立刻把 OTHER 行的端口掩码清掉（Web 后端默认可能给 `31`，包含 LAN1，会和 INTERNET 的 `PortMask=1` 冲突）：
   ```sh
   sendcmd 1 DB set MultiWancConfProduct 2 PortMask 0
   sendcmd 1 DB save
   ```
   行号 `2` 是 `MultiWancConfProduct` 里 OTHER 那行的 Row No；你的行号可能不同，先 `sendcmd 1 DB p MultiWancConfProduct` 看清楚。
3. 设置 LAN1 的 VLAN 绑定：绑定模式 **VLAN 绑定**（不是端口绑定），规则 `30/871`。
4. 复核：
   ```sh
   sendcmd 1 DB p VLANBIND
   sendcmd 1 DB p MultiWancConfProduct
   sendcmd 1 DB p PortBinding
   ```
   应看到 VLANBIND 的 LAN 是 LAN1、`BindingMode=1`、`BindingRule=30/871`；OTHER 行 `PortMask=0`、`VlanPortMask=1`、`Wvlan=871`、`Mvlan=511`；INTERNET 行 `PortMask=1` 原样保留。

> **千万别用“透明”桥接绑定 LAN1**。这是实测会全家断网的做法：整个 LAN1 口被 OTHER 占掉，INTERNET 桥接被挤没。正确做法是 OTHER 桥接不绑端口，只走 VLAN 绑定。

### 10.2 路由器侧

```sh
uci set network.iptv=interface
uci set network.iptv.proto='dhcp'
uci set network.iptv.device='eth1.30'
uci set network.iptv.defaultroute='0'
uci set network.iptv.peerdns='0'
uci set network.iptv.metric='200'
uci set network.iptv.delegate='0'
uci commit network
ifdown iptv; ifup iptv
```

再加两条持久化路由（网关换成你实际 DHCP 拿到的）：

```sh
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
ifdown iptv; ifup iptv
```

> `10.128.0.0/24` 是我按原配置保留的，作用没有单独验证；这套环境里真正让回看从 503 变 200 的是 `10.206.0.0/16`。不要把它当成通用必需项。

防火墙加一个 `iptv` zone：input/output `ACCEPT`，forward `REJECT`。`rtp2httpd` 的 `upstream_interface` 指向 `eth1.30`。

> **绝对不要手工跑裸 `udhcpc -i eth1.30`**。BusyBox 的 `udhcpc` 会忽略 UCI 的 `defaultroute=0`，把默认路由改成 IPTV 网关，导致全家断网。切换和测试都走 `ifdown/ifup iptv`。

### 10.3 验收

- 直播：`curl` 一个组播地址，HTTP 200，10 秒约 11 MB，约 8.9–9.1 Mbps。
- 回看：RTSP `playseek` URL，HTTP 200，日志 `RTSP: Stream started successfully`。
- FCC：服务器返回 `result=2`，这是天津移动服务端拒绝，不是你的 ONT/VLAN/路由问题。**不要再为 FCC 改 ONT**，把播放列表里的 `?fcc=` 去掉即可。

完整步骤和排障命令见[直播篇](/posts/openwrt-24x-single-line-iptv-guide/)和[进阶篇](/posts/openwrt-24x-single-line-iptv-advanced/)。

## 十一、管理方式变了

桥接后，路由器的 `eth1.30` 是运营商的 `10.180.x.x/16`，不再有 `192.168.1.x`，所以**不能从路由器访问光猫管理页**。

要管理光猫：

1. 电脑网线直连新猫 **LAN2/LAN3/LAN4**（不要占用 LAN1）。
2. 电脑网卡自动获取 `192.168.1.x`。
3. 浏览器打开 `http://192.168.1.1/start.ghtml`，Telnet 也是 `192.168.1.1:23`。

这是桥接后的预期行为，不是故障。

## 十二、踩坑清单

| 现象                              | 原因                                         | 处理                                                       |
| --------------------------------- | -------------------------------------------- | ---------------------------------------------------------- |
| PPPoE 拨不上，PON 是 O5           | 新猫只有 TR-069 连接，没有 INTERNET 桥接 WAN | 新建 INTERNET 桥接，绑定 LAN1，VLAN 2061                   |
| `setmac` 写 SN/MAC 失败           | 区域还在天津（403）                          | 切到集采（466）再写，完成后切回 403                        |
| `upgradetest sdefconf` 后区域没变 | 它只改默认配置标志，不是区域开关             | 用 `upgradetest sfactoryconf`                              |
| zxcfg 打包 Hash 不一致            | `-n` 带了 `ZXHN ` 前缀，或漏了 `-l 1`        | 用正确型号和 `-l 1`，先看 `--help`                         |
| 标签 MAC 和 MAC1 对不上           | 标签 MAC 可能是 MAC4 等其他槽位              | 以 `setmac show2` 的 256–263 为准                          |
| 改完 OTHER 后全家断网             | 用了“透明”桥接并绑定 LAN1，占掉整个口        | 改用 OTHER 桥接 + LAN1 VLAN 绑定，OTHER `PortMask=0`       |
| 路由器默认路由被 IPTV 抢走        | 手工跑了裸 `udhcpc`，或没设 `defaultroute=0` | 用 `ifdown/ifup iptv`，检查 `network.iptv` 的 defaultroute |
| 桥接后访问不了 `192.168.1.1`      | 路由器已没有 `192.168.1.x`                   | 电脑直连 LAN2/3/4                                          |
| FCC 日志 `result=2`               | 天津移动 FCC 服务端拒绝                      | 去掉播放列表里的 `?fcc=`，不要改 ONT                       |
| 新猫重置后 Telnet 打不开          | 新批次可能无法用 zteOnu 开启                 | 不要重置；已有机器码和备份再考虑恢复                       |
| 拨号 691 / 提示终端已注册         | SN/LOID 不对，或运营商侧未解绑老 SN          | 核对身份；找装维解绑，不要反复试密码                       |
| 老猫 Telnet 密码和新猫不同        | 两台设备的默认凭据不同                       | 确认当前操作的是哪台猫，别混用                             |

## 十三、回滚

### 13.1 换回老猫（最终回滚）

1. 新猫断电，拔光纤。
2. 光纤插回老猫，老猫上电。
3. 路由器 WAN 插回老猫的 LAN 口。
4. 确认 PON O5、PPPoE 拨号成功、直播恢复。
5. 新猫收好，不要重置。

### 13.2 恢复新猫配置

- **原厂状态**：用原厂备份 `ctce8_<型号>.cfg`，配合新猫的 32 位机器码。
- **当前状态**（改完 IPTV 桥接后）：用第二次 USB 备份，同样需要机器码。
- 恢复方法：把对应文件放到 U 盘 `e8_Config_Backup` 目录，后台「管理 → 设备管理 → USB 恢复配置」。
- **每台猫的 key 不同**，不要拿老猫的备份去恢复新猫，也不要用错机器码。
- 老猫也建议做一份 USB 备份，并单独保存它的机器码；我这次没有给老猫补做备份，回滚只能靠它原样不动，属于遗憾。

### 13.3 只回滚 IPTV

- 撤销 LAN1 的 VLAN 绑定（绑定模式改回端口绑定或删除规则）。
- 删除 OTHER 桥接；不要删 INTERNET 桥接。
- 路由器 IPTV 接口改回静态 `192.168.1.143/24`、网关 `192.168.1.1`。
- 直播会立刻恢复；回看回到 503、FCC 不通，这是路由模式的旧状态。

删除 OTHER 时 `eth1.30` 可能短暂抖动、PPPoE 重拨，属于正常现象。

## 十四、结果与边界

这次换猫的结果：

- PON O5，光功率正常；路由器 `eth1` 协商 2500M，PPPoE 正常，测速约 1169 Mbps（老猫约 970 Mbps）。
- IPTV 单线桥接正常：直播 HTTP 200，约 8.9–9.1 Mbps；回看 RTSP 200。
- FCC 仍被天津移动服务器拒绝 `result=2`；网络层没有问题，不要再改 ONT。
- 换猫后光猫管理页只能从 LAN2/3/4 访问，这是桥接的预期副作用。

边界也要说清楚：

- 这套流程只对“中兴光猫 + XG-PON + 原厂固件 + Telnet 可开”的场景成立；华为、烽火、天翼/联通定制机的命令和表结构完全不同。
- VLAN 号（2061/2583/871/511/30）和 IPTV 网段是天津移动这套环境的实测值，同城不同分局、不同光猫都可能不同，不要照抄。
- 运营商可能对自备光猫有政策限制；克隆身份、关 TR-069 都可能影响远程管理和后续报修，风险自担。
- 文中所有 SN/MAC/LOID/密码/机器码都是占位符。真实值只留在本地，不要上传公开仓库，也不要贴在文章评论区。

## 十五、一页纸流程

1. 记录老猫 SN、LOID/REG_ID、MAC1–MAC8、设备标识号。
2. 新猫 FAT32 U 盘备份原厂配置，复制到电脑，校验 Hash。
3. 打开 Telnet，保存 `setmac show2`；取 32 位机器码。
4. 用 zxcfg 解包再原样打包，Hash 必须与原始备份一致。
5. 断光纤，切区域 466，写 SN/LOID/MAC，切回 403，重启。
6. 提权 + 固定 ITMS 状态；插光纤前核对所有身份值。
7. 新建 INTERNET 桥接（VLAN 2061，绑定 LAN1）；复核 WANC/PortBinding/PortMask。
8. 插光纤，PON O5；路由器 WAN 插 LAN1，`eth1` untagged PPPoE，确认 2500M。
9. 关 TR-069 使能，保留 TR-069 连接。
10. 新建 OTHER 桥接（VLAN 871，组播 511，不绑口）；LAN1 VLAN 绑定 30/871。
11. 路由器 `network.iptv` 改 DHCP，加 10.206/16、10.128/24 路由，防火墙 zone，rtp2httpd 上游接口。
12. 验收直播、回看；FCC 看到 `result=2` 就停手，去掉 `?fcc=`。

## 参考

- [rtp2httpd](https://rtp2httpd.com)：组播转 HTTP、FCC、回看、EPG。
- [zteOnu](https://github.com/Septrum101/zteOnu)：中兴光猫 Telnet 开启工具。
- [zxcfg](https://github.com/yuleniwo/zxcfg)：中兴光猫配置解包/打包工具。
- [OpenWrt 24.x 单线复用：直播篇](/posts/openwrt-24x-single-line-iptv-guide/)
- [OpenWrt 单线复用进阶：FCC、回看与 EPG](/posts/openwrt-24x-single-line-iptv-advanced/)
