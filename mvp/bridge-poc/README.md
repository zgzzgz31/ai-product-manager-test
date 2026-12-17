# 手机通话控制实验

正常体验网页无需运行本目录的脚本。两种实验都只处理通话状态和控制指令，不会将电话转到其他号码，也没有实现蜂窝通话音频的读取与写回。[K80 实验记录和验收条件](../../docs/03_三端技术可行性_权限矩阵与合规隐私论证.md)区分了实际观测与尚未验证的能力。

## 无需手机的自检

在仓库根目录运行 `node mvp/server.mjs`，打开一个[机主页](http://localhost:8765/)。另开终端，使用 Python 3 运行下列命令。模拟模式无需 ADB、蓝牙或额外 Python 包。

```sh
python mvp/bridge-poc/hfp_ofono_bridge.py --dry-run
python mvp/bridge-poc/xiaomi_adb_bridge.py --simulate --delay 4
```

第一条只查健康状态和分流预览。第二条模拟振铃、接听、路由和挂断，结束后应出现一条未采集通话内容的桥接记录。可用 `--server http://127.0.0.1:18768` 指向同机其他端口。

## 小米 USB 实验

只用双方知情的测试线路。准备 Android Platform Tools，将 `adb` 加入 PATH 或通过 `--adb` 指定路径。仅在信任的电脑上临时授权 USB 调试。连接了多台设备时，用 `--serial` 明确选择测试机。

```sh
python mvp/bridge-poc/xiaomi_adb_bridge.py --check
python mvp/bridge-poc/xiaomi_adb_bridge.py --observe
```

`--check` 检查设备和服务，不操作通话。呼转指示状态只作参考，须另查运营商侧设置。`--observe` 只读通话状态，但会把系统可见的号码与事件发到本机工作台，产生本地记录。输出和日志可能包含个人信息，请勿公开。按 Ctrl+C 退出。

**仅限专用测试设备**　下面的命令会按分流结果自动接听或拒接真实电话，也允许工作台发送挂断和路由指令。该开关作用于测试期间设备收到的来电，请勿在日常使用的线路上运行。部分小米手机还需单独打开「USB 调试（安全设置）」。测试时准备随时从手机接手，结束后关闭额外调试授权。

```sh
python mvp/bridge-poc/xiaomi_adb_bridge.py --enable-control --delay 2.0
```

这条命令只测试控制，外部主叫听不到网页上的助手语音。可选的 `--hybrid-audio` 和 `--auto-speaker` 曾用于电脑麦克风、音箱与免提的声学实验。锁屏路由未成功，无法保证双向可听。手机通话界面和主叫实际听到的声音才是验收依据。

## Linux oFono 实验

`hfp_ofono_bridge.py` 可使用系统 D-Bus、GLib Python 绑定和 oFono 的 VoiceCallManager 监听兼容设备事件。优先使用 `--observe`。受控模式可能接听、拒接或挂断真实电话，限制同上。当前不含蓝牙 SCO 音频处理、耳机争用和路由释放验证。
