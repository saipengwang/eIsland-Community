# eIsland 数据持久化 / 加密 / 本地网络服务 / 外部进程 安全审计报告

- 审计对象：`d:\elsland\eIsland`（Tauri 2 + Rust，`src-tauri/src`）
- 审计范围：存储（JSON）、SQLite、SQLCipher、本地 HTTP（音频代理 / Agent hook）、子进程、邮件解析、下载与扩展安装、`net:fetch` 代理
- 审计方式：纯静态代码研读 + 依赖源码核对（`tiny_http-0.12.0`）。**未修改任何业务代码，未读取 `.env`/签名密钥，未连接真实邮箱或外部服务**
- 结论标记：`确定缺陷` / `疑似缺陷` / `建议改进` / `确定安全`
- 可利用性标记：`本机进程可利用` / `需要用户交互` / `理论风险`

---

## 0. 高危问题汇总（按严重度排序）

| # | 问题 | 位置 | 标记 | 可利用性 |
|---|------|------|------|----------|
| H1 | Agent hook 端点（`127.0.0.1:17861`）**无任何鉴权**，`/claude-code/hook` 路径不校验 Origin / Host / Content-Type，任意本机进程与网页可伪造 Agent 事件、触发 600 秒权限挂起、写满 `cli-details` | `features/agent/status.rs:301,687-799,847-968` | 确定缺陷 | 本机进程可利用；网页需用户交互（受浏览器 PNA 策略影响） |
| H2 | `HookPermit` 32 个连接槽可被 32 条伪造 `PermissionRequest` 占满 10 分钟，真实 Claude Code hook 全部投递失败 | `features/agent/status.rs:692-717,935-941` | 确定缺陷 | 本机进程可利用（DoS） |
| H3 | `agent:local-tool:execute` 对**所有**窗口开放 `cmd.exec` / `cmd.powershell` / `schedule.task.create` / `registry.write` / `net.hosts` 等高权限工具；叠加 `tauri.conf.json` 的 `csp: null` + `withGlobalTauri: true`，渲染层任意脚本即等价于本机任意代码执行 + 计划任务持久化 | `features/agent/mod.rs:56-70,140`、`features/agent/tools.rs:123-139,167-197`、`features/agent/system_tools.rs:176,212-216,397-417,222-226`、`tauri.conf.json:13-17` | 确定缺陷 | 链式利用（需渲染层脚本执行） |
| H4 | `download:start` 的 `savePath` 未经任何目录约束，渲染层可指定任意绝对路径写入（启动目录持久化）；且持久化的 `download-tasks` JSON 中的 `_parts[].path` 在 `download:resume` 时被直接信任用于 `create/append` | `features/downloads/mod.rs:306-316,426,482-488,63-76` | 确定缺陷 | 链式利用 / 篡改 store 后本机可利用 |
| H5 | 音频代理 256 位 secret **落盘在缓存目录名中**（`music-audio-{pid}-{secret}`），同用户任意进程可枚举；且 `tiny_http 0.12` 无 socket 读超时、每连接一线程无上限，可被连接耗尽 | `features/music/audio.rs:75,87-91`、`tiny_http-0.12.0/src/lib.rs:288-338`、`client.rs:206` | 确定缺陷 | 本机进程可利用 |
| H6 | IMAP 凭据以**明文 JSON**存于 `%APPDATA%\...\eIsland_store\mail-account-config.json`，且 `store:read` 与 `mail:inbox:list`（可传入任意账号对象）均对所有窗口开放；`imapSecure=false` 且服务器不支持 STARTTLS 时明文 `LOGIN` | `infrastructure/storage/store.rs`（无加密层）、`features/mail/mod.rs:484-495,441-452,231-233` | 确定缺陷 | 链式利用（凭据外泄） |
| H7 | `net:fetch` 无内网/回环地址过滤，渲染层可让 Rust 请求 `127.0.0.1:*`、`169.254.169.254`、路由器管理页等并取回响应体（16MiB 上限） | `features/music/network.rs:27-86` | 确定缺陷 | 链式利用（SSRF） |

> 说明：H3/H4/H6/H7 均以"渲染层可执行脚本"为前提。`tauri.conf.json:13-17` 设置 `withGlobalTauri: true` 且 `csp: null`，因此任何进入 WebView 的不受信任内容（如未净化的邮件 HTML、歌词、公告正文）都可能通过 `window.__TAURI__.core.invoke('desktop_ipc', …)` 触达上述全部通道。这是本次审计中风险放大的根因。

---

## 1. JSON 存储安全（`infrastructure/storage/store.rs`）

### 1.1 key 校验 —— 确定安全

```rust
// store.rs:45-56
fn path(&self, key: &str) -> Result<PathBuf, String> {
    if key.is_empty()
        || key.len() > 180
        || !key.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        || key.contains("..")
    { return Err("Invalid store key".into()); }
    Ok(self.directory.join(format!("{key}.json")))
}
```

- 字符集白名单 `[A-Za-z0-9\-_.]` 直接排除 `/`、`\`、`:`、空格与任何 Unicode，因此**绝对路径、UNC 路径（`\\server\share`）、盘符路径（`C:\`）、NTFS 备用数据流（`name:stream`）均无法构造**。
- `key.contains("..")` 拦截相对穿越；`len() > 180` + `.json` 后缀 < 255 字节，避开 Windows 文件名上限。
- 回归证据：`store.rs:164-167`（`""`、`../escape`、`a..b`、`x/y`、`x\\y`、`name:name`、181 字符全部 `is_err()`）、`state/mod.rs:103-110`。
- 残留（建议改进）：Windows 保留设备名未拦截（`CON`/`PRN`/`AUX`/`NUL`/`COM1`…）。key=`CON` 时临时文件名 `.CON-{uuid}.tmp` 合法，最终 `rename` 到 `CON.json` 会失败并返回 Err —— **不会 panic，也不会越权**，只是错误信息不友好。
- 残留（理论风险）：key=`.` 通过校验，文件名 `..json` 是合法普通文件名，不构成穿越。

### 1.2 写入原子性 —— 确定安全

```rust
// store.rs:111-131
let temporary = self.directory.join(format!(".{key}-{}.tmp", uuid::Uuid::new_v4()));
let result = (|| {
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary)?;
    file.write_all(&bytes)?; file.sync_all()?; drop(file);
    std::fs::rename(&temporary, &path)      // 同目录 rename = 原子替换
})();
if let Err(error) = result { let _ = std::fs::remove_file(&temporary); return Err(error.to_string()); }
```

- 同目录临时文件 + `create_new` + `fsync` + `rename`，无"先删后写"空窗；失败路径清理临时文件。
- 并发：进程内所有读写都经过 `Desktop.store: Mutex<Store>`（`state/mod.rs:31`、`commands/storage.rs:47,57`）串行化；应用由 `tauri_plugin_single_instance` 保证单实例（`app/mod.rs:43-50`）。回归：`store.rs:171-191`（200 次读并发 100 次写，未出现半截 JSON，未残留临时文件）。
- **跨进程无文件锁**（建议改进）：若外部进程/第二个构建实例同时写同一 key，仅依赖 rename 原子性，最后写入者胜出（不会损坏文件，但会丢失更新）。

### 1.3 读取损坏文件 —— 确定安全（不 panic）

```rust
// store.rs:83-84
let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
let value: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
```

- 解析失败返回 `Err(String)`，不 panic；`value()`（`store.rs:133-138`）吞掉错误返回 fallback。回归：`store.rs:157-159`（`malformed` → `is_err()`，且 `value()` 返回 fallback）。
- 缓存判据为 `(length, mtime)`（`store.rs:24-28,74-82`），缓存前二次校验 stamp 未变（`store.rs:85-89`），缓存有 128 键 / 8MiB / 单文件 512KiB 三重预算（`store.rs:86-96`），并有回归 `store.rs:201-231`。

### 1.4 `store:compare-and-swap` 原子性 —— 进程内确定安全，跨进程确定缺陷

```rust
// commands/storage.rs:48-62
"store:write" | "store:compare-and-swap" => {
    let key = text(a)?;
    let value = if channel == "store:write" { b } else { args.get(2).unwrap_or(&Value::Null) };
    {
        let state = app.state::<Desktop>();
        let store = state.store.lock().unwrap();          // 读+比+写在同一把锁内
        if channel == "store:compare-and-swap" && store.read(key)? != *b {
            return Ok(json!("conflict"));
        }
        store.write(key, value)?;
    }
    windows::broadcast(&app, &format!("store:{key}"), value.clone())?;
```

- 读、比较、写入在同一 `Mutex<Store>` 临界区内完成 → **进程内真正原子**；冲突时返回 `"conflict"` 且不写入，语义正确。
- 确定缺陷（跨进程）：无文件锁/版本号，外部进程可在 read 与 write 之间插入写入 → CAS 退化为"先读后写"。可利用性：理论风险（需同用户进程且命中毫秒级窗口）。
- 建议改进：CAS 可用 `revision` 单调计数（或 `rename` 前的 inode/mtime 复核）替代"值相等"判据，避免 ABA；冲突返回值附带当前值，便于前端重试。
- 另一处注意（建议改进）：`store.read` 会命中 `(length, mtime)` 缓存。外部进程在同长度且同 mtime 粒度（NTFS 100ns）内改写时可能命中旧值，实际概率极低。

### 1.5 存储目录位置与权限 —— 确定缺陷（无加密）

```rust
// infrastructure/storage/paths.rs:24-35
let current = app_data.join("eIsland_store");                     // %APPDATA%\com.pyisland.eisland\eIsland_store
let legacy  = config.join("eIsland").join("eIsland_store");       // %APPDATA%\eIsland\eIsland_store
```

- 目录为用户漫游配置目录，ACL 继承 `%APPDATA%`（当前用户 + SYSTEM + Administrators）→ **同用户任意进程可读写**。
- **全量明文 JSON，无加密层、无完整性校验**。当前落盘的敏感内容：
  - `mail-account-config`（IMAP 用户名/密码/主机）— 见 H6；
  - `download-tasks`（含 `savePath` 与 `_parts[].path` 绝对路径）— 见 H4；
  - `cli-details/<sha256(id)>.txt`（Agent hook 原始载荷，含用户提示词、工具输入、`tool_response`）— `status.rs:354-359,882-889`；
  - `claude-code-status` / `codex-status`（含 `transcriptPath`）— `status.rs:1280-1300` 会用该字段直接打开文件。
- `EISLAND_DATA_DIR` 覆盖仅在 `debug_assertions` 生效（`app/setup.rs:31-36`）→ **生产不受环境变量劫持**（确定安全）。

---

## 2. SQLite 并发与损坏（`features/agent/trae.rs`）

### 2.1 打开方式 —— 与已知结论一致

```rust
// trae.rs:403-415
/// Trae 正在运行时其 state.vscdb 处于 WAL 模式；只读 URI 连接会因 -shm 初始化
/// 无限等待写锁，因此用默认连接并置 query_only 保证只读语义（调研实证可行）。
fn open_session_db(path: &Path) -> Result<rusqlite::Connection> {
    let connection = rusqlite::Connection::open(path).map_err(|e| e.to_string())?;
    connection.busy_timeout(Duration::from_millis(500)).map_err(|e| e.to_string())?;
    connection.pragma_update(None, "query_only", true).map_err(|e| e.to_string())?;
    Ok(connection)
}
```

- `busy_timeout(500ms)` **存在** → 单库最坏阻塞 500ms，不会无限等待（确定安全）。
- `query_only=true` 保证不写入业务表（确定安全）。
- 查询为固定 SQL + 参数绑定（`trae.rs:418-426`）→ **无 SQL 注入**（确定安全）。

### 2.2 损坏库 / panic —— 确定安全

- `read_string_value` 全链路 `.ok()`（`trae.rs:418-426`）；`open_session_db` 失败即 `continue`（`trae.rs:470-472`）→ `SQLITE_NOTADB` / `malformed` / 文件被占用均表现为"跳过该工作区"，**无 panic**。
- 扫描运行在后台线程（`status.rs:270-299` 的 `std::thread::spawn`），**不阻塞 UI 线程**（确定安全）。

### 2.3 遗留风险

| 项 | 说明 | 标记 |
|---|---|---|
| 读写句柄 | `Connection::open` 是读写打开，WAL 模式下读事务需写 `-shm`；若 `-shm` 缺失会被创建，只读介质/只读 ACL 下会失败 | 建议改进（`OpenFlags::SQLITE_OPEN_READ_WRITE` 显式化或尝试 `immutable=1` 兜底） |
| 工作区数量无上限 | `fs::read_dir(workspaceStorage)` 全量遍历（`trae.rs:435-504`），每库最多 500ms 锁等待 + 2 次查询；数百工作区且全部被写锁占用时单轮扫描可达数十秒（后台线程，不卡 UI） | 建议改进（加数量/总时长预算） |
| 缓存判据不含 `-wal` | 仅比较 `state.vscdb` 的 mtime（`trae.rs:444-450`），WAL 未 checkpoint 时会话变化不刷新 | 建议改进（同时跟踪 `-wal` mtime） |
| 未设 `trusted_schema` / `sqlite3_limit` | 读取的是 VS Code 自有库，风险低 | 理论风险 |

---

## 3. SQLCipher 解密（`features/agent/trae_cipher.rs`、`features/music/decrypt.rs`）

### 3.1 密钥来源 —— 确定缺陷（设计性硬编码）

```rust
// trae_cipher.rs:42-43
/// Trae 内置共享 raw key（应用全局一致，非机器特定）
const KEY_HEX: &str = "<64 位十六进制常量，本报告按要求不粘贴>";
// trae_cipher.rs:491-495
fn cipher_key() -> Option<&'static [u8; 32]> {
    static KEY: OnceLock<Option<[u8; 32]>> = OnceLock::new();
    KEY.get_or_init(|| hex_decode(KEY_HEX)).as_ref()
}
```

- 密钥为**编译期硬编码常量**（`trae_cipher.rs:43`），非机器特定；进程内以 `&'static` 常驻内存。
- 风险：任何能读取该常量的人都能解密本机 Trae 数据库（社区已公开）；eIsland 二进制本身即携带该密钥，等价于"用明文密钥读自己的数据"。若后续 Trae 更换密钥，eIsland 会静默失效（`load_titles`/`load_recent_messages` 返回 `None`，`read_session_titles` 沿用上次缓存，`trae.rs:526-532` 注释已说明）。
- 标记：**确定缺陷（设计性）**。可利用性：本机进程可利用（需先获得二进制或常量）。建议：至少改为"按需从用户提供的位置读取 + 明确 UI 告知"，并在文档中声明该行为。

### 3.2 错误密钥 / 损坏数据 / 填充 —— 确定安全（不 panic）

```rust
// trae_cipher.rs:100-112
fn decrypt_page(raw: &[u8; PAGE_SIZE], key: &[u8; 32], page_no: u32) -> Option<Vec<u8>> {
    let iv: [u8; 16] = raw[IV_POS..IV_POS + 16].try_into().ok()?;
    let (start, len) = if page_no == 1 { (SALT_LEN, IV_POS - SALT_LEN) } else { (0, IV_POS) };
    let mut data = raw[start..start + len].to_vec();
    let mut dec = Aes256CbcDec::new(key.into(), (&iv).into());
    let plain = dec.decrypt_padded_mut::<NoPadding>(&mut data).ok()?;   // 无 PKCS#7 校验
    ...
}
```

- 使用 `NoPadding`：**不做填充校验**，错误密钥/损坏数据只会产出乱码，不会因填充错误 panic。
- 乱码由页 1 魔数校验兜底（`trae_cipher.rs:528-530`、`641-643` 的 `&page1[..16] != b"SQLite format 3\0"`），随后 B-tree 解析的每一处边界都返回 `None`。
- 结论：**错误密钥/损坏数据不 panic**（确定安全）。注意：不做填充校验也意味着"部分损坏"可能被当成有效页继续解析，但所有索引访问都有边界检查（见 3.4）。

### 3.3 WAL 帧解密边界 —— 确定安全

```rust
// trae_cipher.rs:255-282
if data.len() < 32 { return HashMap::new(); }
let (magic, page_size, salt1, salt2) = (be32(0), be32(8) as usize, be32(16), be32(20));
if magic & 0xffff_fffe != 0x377f_0682 || page_size != PAGE_SIZE { return HashMap::new(); }
let frame_size = 24 + PAGE_SIZE;
let mut offset = 32;
while offset + frame_size <= data.len() {          // 截断 WAL / 帧数不匹配自然终止
    let (page_no, fsalt1, fsalt2) = (be32(offset), be32(offset + 8), be32(offset + 12));
    if fsalt1 != salt1 || fsalt2 != salt2 { break; }   // 旧代次 WAL 帧停止
    let Ok(raw) = data[offset + 24..offset + frame_size].try_into() else { break };
    if let Some(plain) = decrypt_page(&raw, key, page_no) { wal.insert(page_no, plain); }
    offset += frame_size;
}
```

- 头部长度、magic、页大小、帧完整性、salt 一致性全部前置校验 → **帧数不匹配（截断）**、**帧头损坏**均安全终止。
- **页号越界**：WAL 帧头的 `page_no` 是任意 u32，`PageReader::page` 优先命中 WAL（`trae_cipher.rs:297-298`），因此恶意 WAL 可覆盖任意页的视图。攻击前提是已能写 Trae 的 `-wal` 文件（等价于已控制该用户数据）→ **理论风险**。
- `decrypt_page` 在定长 `[u8; 4096]` 上切片（`IV_POS = 4016`，`IV_POS + 16 = 4032 ≤ 4096`）→ 无越界。

### 3.4 手写 B-tree 解析越界 —— 基本确定安全，1 处 debug-only panic

逐点核对：

| 函数 | 边界处理 | 结论 |
|---|---|---|
| `varint`（122-137） | `data.get(*pos)`，越界即 `break` | 安全 |
| `parse_record`（189-210） | `header_len > payload.len()` → None；`body + len > payload.len()` → None | 安全 |
| `serial_value`（155-186） | `data.len() < n` / `< len` → None | 安全 |
| `leaf_cells`（342-367） | `header+5`、`slot+1`、`off >= page.len()`、`payload_len > 8MiB`、`pos >= page.len()` 全部校验 | 安全 |
| `cell_payload`（308-338） | `pos + k > page.len()`、`pos + k + 4 > page.len()`；overflow `take = min(..., USABLE-4)`，`overflow[4..4+take]` 恒在 4016 字节页内；`guard < MAX_PAGES` 防环 | 安全 |
| `collect_rightmost`（377-412） | `*page.get(header)?` 后**直接**索引 `page[header+8..header+12]`（第 387 行）无显式边界检查；因 `decrypt_page` 产出的页恒为 4016 字节、`header ∈ {0,100}`，实际不会越界 | 建议改进（补显式检查） |
| `walk`（415-465） | `slot+1 >= page.len()`、`off >= page.len()`、`off + 4 > page.len()` 校验；`page[header]` 在 `page()` 之后 | 安全 |
| `table_root`（469-478） | `columns[3].parse::<u32>()` → rootpage 可为 0 | 见下 |
| **`read_raw_page`（114-119）** | `(no as u64 - 1) * PAGE_SIZE as u64` | **见下** |

**确定缺陷（debug 构建 panic）**：

```rust
// trae_cipher.rs:114-119
fn read_raw_page(file: &mut File, no: u32) -> Option<[u8; PAGE_SIZE]> {
    file.seek(SeekFrom::Start((no as u64 - 1) * PAGE_SIZE as u64)).ok()?;   // no == 0 → 0u64 - 1 溢出
    ...
}
```

- `no == 0` 时 `0u64 - 1` 在 **debug 构建下 panic**（attempt to subtract with overflow），release 下回绕为巨大偏移 → `seek` 失败返回 `None`（无越界读写）。
- `no` 可由三处产生：内部页 child 指针（`trae_cipher.rs:404,455`）、overflow 链 `next`（第 327-332 行）、`table_root` 的 rootpage 字符串解析（第 473 行）。损坏库或被篡改的库可轻易置 0。
- 可利用性：**理论风险**（需损坏/恶意 DB + debug 构建）。建议改为 `no.checked_sub(1)?`。

### 3.5 遍历上限与内存 —— 确定安全

- `MAX_PAGES = 4096`（`trae_cipher.rs:55`）用于 `cache.len()`（第 378、416 行）与 overflow 链 guard（第 329 行）→ 单页 4016 字节，页缓存约 16MiB 上限。
- 消息读取另有 `rightmost_leaves(root, 20)`、`scanned >= 80`、`messages.len() >= limit`（第 661、670-672 行）。
- `load_titles` 的 `rows` 无条数上限（仅受页数约束），建议补条数/字节预算（建议改进）。

### 3.6 `features/music/decrypt.rs` —— 1 处疑似缺陷（多字节切片 panic）

```rust
// decrypt.rs:86-100
let key = if auth.bytes().all(|c| c.is_ascii_hexdigit()) { auth.to_owned() } else { spade(auth) };
if key.len() != 32 { return Err("QISHUI_AUDIO_KEY_INVALID".into()); }
let key = (0..16).map(|index| u8::from_str_radix(&key[index * 2..index * 2 + 2], 16)...)
```

- `spade()`（`decrypt.rs:46-85`）返回值来自 `String::from_utf8_lossy(...)`（第 83 行），可能含 U+FFFD（UTF-8 占 3 字节）。若 `key.len() == 32`（字节）且某个 U+FFFD 跨越 2 字节边界，`&key[i*2..i*2+2]` 会**切在字符中间 → panic**。
- 影响：panic 发生在 `audio.rs:450` 的 `decrypt::decrypt`，此时调用线程持有 `self.loading` 互斥锁（`audio.rs:343/349`）→ 该 Mutex 被毒化，后续所有音频请求在 `lock().unwrap()` 处连环 panic（仅音乐代理线程，进程不崩溃）。
- 可利用性：需上游 qishui API 返回恶意 `auth` 字段（或被劫持）→ **理论风险 / 需外部条件**。标记：**疑似缺陷**。建议按字节切片（`key.as_bytes()`）或用 `chars().collect::<Vec<_>>()` 校验。
- 其余边界：`find()` 逐 box 校验 `size ≥ 8` 与 `position + size ≤ end`（`decrypt.rs:32-45`）；`stsz`/`senc` 计数与长度一致性校验（第 113-135 行）；`total` 与 `mdat` 长度校验（第 132-134 行）；`output[write..write+size]` 与 `bytes[read..read+size]` 的长度关系由上述校验保证 → **无越界**（确定安全）。
- 加密算法为 AES-128-CTR（`decrypt.rs:24,167-169`），IV 由 `senc` 逐样本提供，无填充 → 无填充错误 panic。

---

## 4. tiny_http 本地音频代理（`features/music/audio.rs`）

### 4.1 监听地址 —— 仅回环（确定安全）

```rust
// audio.rs:74-95
let server = tiny_http::Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
let secret = format!("{:032x}{:032x}", rand::random::<u128>(), rand::random::<u128>());
let base = format!("http://{}/{secret}/", server.server_addr());
...
let directory = app.path().app_cache_dir()?.join(format!("music-audio-{}-{secret}", std::process::id()));
```

- **监听 `127.0.0.1:0`（回环 + 随机端口），不是 `0.0.0.0`** → 局域网不可达（确定安全）。端口由内核分配，`base` 用 `server_addr()` 回填。

### 4.2 路径鉴权 —— secret 强度足够，但 secret 落盘（确定缺陷）

- secret 为 2×u128 = **256 位随机**（`audio.rs:76-80`），前缀 `/{secret}/`（第 95 行），`serve` 用 `request.url().strip_prefix(&self.prefix)`（第 217 行）→ 无前缀一律 404。暴力猜测不可行。
- **确定缺陷**：secret 被写入缓存目录名 `music-audio-{pid}-{secret}`（`audio.rs:91`）位于 `app_cache_dir()`。同用户任意进程 `dir /s "%LOCALAPPDATA%\com.pyisland.eisland"` 即可读出 secret，进而访问音频代理（读取/下载用户正在播放的音频、消耗 128MiB/次的下载与内存）。可利用性：**本机进程可利用**。
- secret 亦通过 `base` 暴露给渲染进程与隐藏认证窗口（`audio.rs:187,205`）。
- 无 `Host` 头校验（建议改进）；但因 256 位 secret，DNS rebinding **不可利用**。
- 建议：目录名改用与 secret 无关的随机 ID，secret 仅驻留内存；或改用 `Authorization` 头 + 一次性 token。

### 4.3 路径穿越 —— 确定安全

- 静态资源走**文件名白名单**（`audio.rs:261-270`），随后才 `self.assets.join(path)`（第 271 行）→ 白名单名不可能穿越。
- `reply/{id}`：`id.len() <= 64` 且仅允许 hex 与 `-`（`audio.rs:221-224`）。
- `audio/{token}`：token 仅用作 `entries` HashMap 的键（`audio.rs:253-254,294-304`）；缓存文件名由内部生成的 32 位 hex token 决定（`audio.rs:175,476`）→ 即使传入 `../` 也只是查不到 key（404）。
- `tiny_http` 的 `Request::url()` 返回**原始请求目标**（不做百分号解码），因此 `%2e%2e` 不会变成 `..`；且白名单/键查找双重兜底。反斜杠同理不可达。
- 结论：**无路径穿越**。

### 4.4 Range 边界 —— 确定安全（实现完整）

```rust
// infrastructure/http.rs:150-185（节选）
if !unit.eq_ignore_ascii_case("bytes") || range.contains(',') || length == 0 { return Err(...) }
let (start, end) = if start.is_empty() {                       // bytes=-N 后缀
    let count = number(end)?; if count == 0 { return Err(...) }
    (length.saturating_sub(count), length - 1)
} else { (number(start)?, if end.is_empty() { length - 1 } else { number(end)?.min(length - 1) }) };
if start > end || start >= length { return Err("Unsatisfiable range".into()); }
```

- 覆盖：`bytes=1-3`、`bytes=-2`、`bytes=5-`、`bytes=9-`（越界 → 416）、`bytes=0-1,3-4`（多段 → 416）、`start > end`、`+`/`-` 前缀、非数字、`18446744073709551616-`（溢出）、`length == 0` 全部拒绝。
- 错误响应：`audio.rs:381-390` 返回 `416` + `Content-Range: bytes */{length}`。
- 回归：`http.rs:218-252`（含 `bytes=999999999-` 类越界、`bytes=-18446744073709551615` 后缀饱和）、`audio.rs:508-515`。
- 注意：`length - 1` 在 `length == 0` 时会下溢，但 `length == 0` 已在第 155 行提前 `Err` → 安全。
- 上游直通分支（`audio.rs:321-341`）会原样转发客户端 `Range`（第 311-313 行），仅在 `range.is_none() || 206 || HEAD` 时透传，语义正确。

### 4.5 内存上限与缓存淘汰 —— 有上限，峰值偏高（疑似缺陷）

- 常量：`AUDIO_LIMIT = 128MiB`（`audio.rs:41`）、`CACHE_LIMIT = 256MiB`（`audio.rs:42`）。
- 下载：`bounded_blocking`（`http.rs:127-146`）先看 `content-length` 再流式 `take(limit+1)` 双检 → 不会超量读入。
- 淘汰三条路径：`register` 时 `entries.len() >= 32` 淘汰最早过期项（`audio.rs:163-174`）；`cache()` 内按 `expires` 升序淘汰至 `total <= CACHE_LIMIT`（`audio.rs:456-475`）；`prune()` 每 250ms 清理过期并删文件（`audio.rs:112,144-155`）。
- **疑似缺陷（内存膨胀）**：单次 `cache()` 峰值 = 128MiB 密文缓冲 + `decrypt::decrypt` 的 `bytes.to_vec()` 副本（非 FLAC 路径，`decrypt.rs:154`）≈ **256MiB**；`cache()` 由 `self.loading` 串行化（`audio.rs:343,349`）所以不会叠加，但 `reply/` 端点每请求可读 8MiB（`audio.rs:229-237`）× 16 并发 = 128MiB。缺少全局字节预算，叠加渲染进程本身可能导致瞬时内存尖峰。
- 建议：解密改为就地（in-place）处理以省一份副本；为 `reply/` 与整体代理加全局内存信号量。

### 4.6 慢速连接 / 超时 —— 确定缺陷（连接耗尽）

- 已核对 `tiny_http-0.12.0` 源码：**全库无 `set_read_timeout`**（`client.rs:206` 的 408 分支仅在底层 socket 超时时触发，而代码从不设置超时）。
- `tiny_http` 的 accept 线程对**每个连接**从 `TaskPool` 派发一个线程并阻塞读请求头（`lib.rs:288-338`），**连接数无上限**。
- 应用层 `active` 计数（`audio.rs:110,115-119`）只限制"已进入 `serve` 的请求数"（≤16，超出返回 503），**不限制连接数**。
- 结论：本机进程（或受 PNA 策略允许的网页）可打开大量半开连接，每个占一个线程且永不释放 → 线程/内存 DoS。可利用性：**本机进程可利用**。建议：前置 `TcpListener` 自行 accept 并设置 `set_read_timeout` / 连接上限，再把 socket 交给处理逻辑；或升级到支持超时的版本。

### 4.7 方法校验与 CORS

- 方法：`reply/` 仅 POST（`audio.rs:225-228`）；`audio/` 仅 GET|HEAD（`audio.rs:284-287`）；静态资源仅 GET|HEAD（`audio.rs:257-260`）→ 正确（确定安全）。
- CORS：所有响应带 `Access-Control-Allow-Origin: *`（`audio.rs:69,331,402`）。已知 secret 的任意网页可读取音频、伪造 `reply` 结果（id 含 128 位随机，实际难猜）。建议改进：改为 `null` 或去掉该头（本地媒体播放不需要 CORS）。

---

## 5. hook 接收端点（`features/agent/status.rs`，`127.0.0.1:17861`）

### 5.1 鉴权 —— 确定缺陷（高危，H1）

```rust
// status.rs:300-307
let listener = match TcpListener::bind(("127.0.0.1", PORT)) {   // PORT = 17861 (status.rs:48)
    Ok(listener) => listener,
    Err(error) => { eprintln!("[Claude hook] {error}"); return; }
};
```

```rust
// status.rs:738-756
let codex = path == codex_hooks::ENDPOINT;
if method != "POST" || (!codex && path != "/claude-code/hook") || request.version != Some(1) {
    return Err("Invalid hook endpoint".into());
}
if codex && (request.headers.iter().any(|h| h.name.eq_ignore_ascii_case("Origin"))
    || !request.headers.iter().any(|h| h.name.eq_ignore_ascii_case("Content-Type")
        && h.value.eq_ignore_ascii_case(b"application/json")))
{
    return Err("Codex hook requests require native JSON input".into());
}
```

- **端点无任何共享密钥/令牌/来源校验**。`/codex/hook` 额外要求 `Content-Type: application/json` 且**拒绝 Origin 头**（抗 CSRF，正确）；但 **`/claude-code/hook` 不校验 Origin、Host、Content-Type** → 任意本机进程可用一条 `POST` 伪造 Agent 事件（`SessionStart`/`Stop`/`PermissionRequest` 等），写入 `cli-details`，并驱动 UI 状态机（`status.rs:847-968`）。
- 浏览器场景：`fetch('http://127.0.0.1:17861/claude-code/hook', {method:'POST', mode:'no-cors', body:'{...}'})` 属"简单请求"（无需预检），请求会真实发出。Chrome 的 Private Network Access 会要求 `Access-Control-Allow-Private-Network: true`（服务端未发送）从而拦截；Firefox/Safari 策略不同。→ **需要用户交互（访问恶意页面）+ 浏览器策略相关**。
- 无 `Host` 校验 → DNS rebinding 理论风险（端口不一致使其难以同源利用）。
- 建议：与 codex 端点一致地拒绝 Origin、强制 `Content-Type: application/json`，并加入进程内一次性令牌（hook 脚本通过环境变量/参数获取）；固定端口改为随机端口 + 令牌。

### 5.2 body / header / 行上限 —— 实现可靠（确定安全）

```rust
// status.rs:687-690
const HOOK_BODY_LIMIT: usize = 2 * 1024 * 1024;
const HOOK_HEADER_LIMIT: usize = 16384;
const HOOK_LINE_LIMIT: usize = 8192;
const HOOK_IO_TIMEOUT: Duration = Duration::from_secs(5);
```

- 请求行长度：解析后 `method.len() + path.len() + 12 > 8192` → 拒绝（`status.rs:732-737`）。
- 头部总量：`offset.saturating_sub(line_bytes) > 16384` → 拒绝（第 734 行）；Partial 分支另有 `wire.len() >= 8192 + 16384` 硬上限（第 782 行）→ 双重保护。
- `httparse` 头数组固定 4096 槽（第 723 行）→ 超量返回 Err。
- body：`Content-Length` 必须唯一、纯数字、≤2MiB（`status.rs:757-778`）；`Transfer-Encoding` 一律拒绝（第 759-761 行）→ 杜绝 chunked 走私。
- 读取：`read_hook_bytes` 每次 ≤16KiB 并按 `deadline` 设 `set_read_timeout`（`status.rs:800-820`），总超时 5s → 慢速 body 被兜住。
- 回归：`status.rs:1664-1690+`（方法/路径/HTTP 版本/重复 Content-Length/`+2`/`-1`/`1,2`/chunked 全部拒绝）。

### 5.3 HookPermit 连接槽 —— 确定缺陷（H2，可耗尽）

```rust
// status.rs:692-717
struct HookPermit;
impl HookPermit {
    fn acquire() -> Option<Self> {
        let mut current = HOOK_REQUESTS.load(Ordering::Acquire);
        loop {
            if current >= 32 { return None; }
            match HOOK_REQUESTS.compare_exchange_weak(current, current + 1, ...) {
                Ok(_) => return Some(Self), Err(actual) => current = actual,
            }
        }
    }
}
impl Drop for HookPermit { fn drop(&mut self) { HOOK_REQUESTS.fetch_sub(1, Ordering::AcqRel); } }
```

- 实现本身正确（CAS 原子获取、Drop 释放、满槽时直接丢弃连接不响应，`status.rs:322-324`）。
- **缺陷**：permit 在整个 `receive()` 期间持有，而 `receive_payload` 对 `PermissionRequest` 会 `receiver.recv_timeout(600s)` 等待用户决策（`status.rs:935-941`）。**32 条伪造的 `PermissionRequest`（不同 `session_id`）即可占满全部槽位 10 分钟**，期间真实 Claude Code hook（客户端 2s / PermissionRequest 605s 超时，`status.rs:1617-1621`）全部投递失败。
- 可利用性：**本机进程可利用**（DoS）。
- 缓解事实：`receive_payload` 在 `publish` 后已 `drop(guard)`（`status.rs:934`），不会用 `CLAUDE_EVENTS` 全局锁放大影响（好）。
- 建议：把"等待用户决策"移出 permit 作用域（先响应 200，再异步等待），或为等待中的权限请求单独设槽位上限。

### 5.4 其它副作用面

| 项 | 说明 | 标记 |
|---|---|---|
| `cli-details` 无清理 | 每个事件写 `cli-details/{sha256(id)}.txt`（`status.rs:882-889`），全仓仅 4 处引用 `details_path`、**无任何删除/淘汰** → 单文件可达 2MiB，本机进程或网页可填满磁盘 | 确定缺陷（磁盘 DoS） |
| 本地文件读（claude） | `enrich_claude_payload`（`status.rs:529-542`）把 `transcript_path` 规范化后限制在 `~/.claude/projects` 且扩展名必须 `.jsonl` → **无任意文件读** | 确定安全 |
| 本地文件读（codex） | `claude-code:event:details:get` 对 codex 事件直接用快照里的 `transcriptPath` 打开文件（`status.rs:1280-1300`，读 64KiB）→ 该字段来自持久化 JSON，篡改 `codex-status` JSON 即得任意文件读 | 疑似缺陷（需先能写 store） |
| `install()` 写 Claude 配置 | `'{exe}' --eisland-claude-hook '{event}' # MARKER`，exe 路径 `'` → `'"'"'` 转义（`status.rs:1020-1023`），`event` 来自固定 `HOOKS` 数组（`status.rs:50-64`），临时文件 + rename（第 1048-1054 行）→ 无注入 | 确定安全 |
| 端口占用 | 固定 17861 被占用时仅打印错误并放弃启动（`status.rs:303-306`），功能静默失效 | 建议改进 |

---

## 6. 子进程安全

### 6.1 命令注入 —— 传参方式确定安全

```rust
// infrastructure/child_process.rs:158-164
pub fn command(program: impl AsRef<std::ffi::OsStr>) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command.kill_on_drop(true);
    #[cfg(windows)] command.creation_flags(0x08000000);   // CREATE_NO_WINDOW
    command
}
// child_process.rs:325-344
pub fn powershell_command(script: &str) -> tokio::process::Command {
    let source = format!("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);{script}");
    let encoded = base64::STANDARD.encode(source.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>());
    let mut result = command("powershell.exe");
    result.args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", &encoded]);
    result
}
```

- 所有调用点均使用 `args([...])` **数组传参**（如 `system_tools.rs:195,206,207,337`、`video.rs:167-175`、`resources.rs` 间接），无 `format!` 拼接命令行 → **无命令注入**（确定安全）。
- PowerShell 走 `-EncodedCommand`（UTF-16LE + Base64），不经过 shell 解析。

### 6.2 `powershell_json` 的"固定源码 + 结构化 JSON 参数" —— 核实成立

```rust
// child_process.rs:346-364
pub async fn powershell_json(script: &str, args: &serde_json::Value, options: Options) -> Result<serde_json::Value> {
    let payload = base64::STANDARD.encode(serde_json::to_vec(args).map_err(|e| e.to_string())?);
    let source = format!("$ErrorActionPreference='Stop';$a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{payload}'))|ConvertFrom-Json;$result=& {{ {script} }};ConvertTo-Json -InputObject $result -Depth 20 -Compress");
    ...
}
```

- 参数序列化为 JSON → Base64 → PowerShell 内 `FromBase64String | ConvertFrom-Json` 还原为 `$a`，脚本只做 `$a.<field>` 引用 → **用户数据始终是数据，不是代码**。
- `script` 在所有调用点都是**编译期字面量**（`system_tools.rs:169,176,181,193,196-200,205,209-211,215,219-220,228,394,411,415`），无任何 `format!` 插入用户值。
- 回归：`system_tools.rs:438-450`（`"' ; throw 'injection' ; #"` 原样回显）、`child_process.rs:463-469`（含 `'; throw 'bad' ; #你好`）。
- 结论：**声明成立**（确定安全）。唯一残留：Base64 内不含 `'`（标准字母表），单引号包裹安全。

### 6.3 但高权限工具本身缺乏授权边界 —— 确定缺陷（H3）

`agent:local-tool:execute` 对 `windowing::LABELS` 内的**所有**窗口开放（`commands/desktop.rs:38-55`、`agent/mod.rs:56-70,140`），且 `tools::execute` 无"用户确认/来源校验"环节：

| 工具 | 位置 | 实际能力 |
|---|---|---|
| `cmd.exec` / `cmd.powershell` | `tools.rs:123-139,167-197` | `cmd.exe /d /s /c <任意串>` / 任意 PowerShell 源码（cwd 受 workspaces 约束，但命令内容不受限）→ **任意命令执行** |
| `schedule.task.create` | `system_tools.rs:212-216` | 把参数 `command` 做成 `-EncodedCommand` 注册为计划任务（触发器白名单 Once/Daily/Weekly/AtStartup/AtLogOn）→ **持久化任意代码** |
| `registry.write` / `registry.delete` | `system_tools.rs:397-417` | 写/删任意注册表项（`HKCU`/`HKLM`/`HKCR`/`HKU`/`HKCC`，`registry_path` 只校验 hive 前缀） |
| `net.hosts` | `system_tools.rs:222-226` | 追加 `System32/drivers/etc/hosts`（IP 经 `IpAddr::parse`、host 禁空白/控制字符/`#`）→ 可劫持域名解析 |
| `net.proxy` | `system_tools.rs:217-221` | 改写 HKCU 系统代理 → 流量劫持 |
| `power.shutdown` / `restart` / `sleep` | `system_tools.rs:206` | 关机/重启（5 秒倒计时） |
| `service.stop` / `restart`、`win.close` | `system_tools.rs:210`、`tools.rs:334-338` | 停服务、`taskkill /F` |
| `sys.launch` / `sys.open` | `system_tools.rs:174-178,166-172` | `Start-Process` 任意程序；`explorer.exe <path>` 可指向 UNC（`\\attacker\share` → SMB 认证泄漏） |
| `win.screenshot` / `clipboard.read` | `system_tools.rs:184-190` | 截屏、读剪贴板（`win.screenshot` 的 `savePath` 受 `checked_path` 工作区约束，`tools.rs:109-116`） |

- 标记：**确定缺陷（高危）**。可利用性：链式利用 —— 渲染层任意脚本（`csp: null` + `withGlobalTauri: true`，`tauri.conf.json:13-17`）即可调用。
- 建议：为高危工具（`cmd.*`、`schedule.*`、`registry.*`、`power.*`、`net.hosts`、`net.proxy`、`service.*`）增加原生确认弹窗或"仅在用户显式开启 Agent 时可用"的开关；至少对 `cmd.*` 与 `schedule.task.create` 增加二次确认。

### 6.4 ffmpeg / ffprobe

```rust
// infrastructure/resources.rs:28-61
fn media_binary(app: &AppHandle, tool: &str) -> Result<PathBuf> {
    let name = format!("{tool}{}", if cfg!(windows) { ".exe" } else { "" });
    if let Ok(resources) = app.path().resource_dir() {
        let file = resources.join("native/ffmpeg").join(&name);
        if file.is_file() { return Ok(file); }
    }
    #[cfg(debug_assertions)] { /* FFMPEG_BIN / FFPROBE_BIN / dev 路径 */ }
    Err(format!("Bundled {tool} missing; run npm run plugins:build"))
}
```

- **生产不回落 PATH**（仅 `debug_assertions` 才读环境变量/开发路径）→ 防 PATH 劫持（确定安全）。`ffmpeg()`（第 63-75 行）在缺失时返回一个不存在的路径，使后续执行失败而非静默使用系统 ffmpeg（合理）。
- 参数构造：`extraction.rs:29-77` 用 `Vec<String>` 独立参数；输入/输出路径各占一个参数位；**未使用 `--` 分隔**。由于 `-i` 后的值被 ffmpeg 视为文件名（即使以 `-` 开头），**不存在选项注入**；且输出路径来自原生保存对话框（`video.rs:332-341`），不接受 IPC 直接指定。
- 输入校验：`extract_with` 校验 `input.is_file()`（`extraction.rs:91-96`）、`kind ∈ {audio, video}`、`format` 白名单、输出目录存在、输出扩展名存在、输入≠输出（canonicalize 比较，`extraction.rs:122-129`）。
- 缺口（建议改进）：`wallpaper:video:cover` / `prepare` 分支未校验 `path.is_file()`（`video.rs:233-250,258-276`；只有 `probe` 在第 197 行校验）→ 建议统一校验，并加 `--` 或 `-f` 显式输入格式。
- 输出安全：临时文件 + 成功后 rename（`extraction.rs:138-158`），失败不留半成品、不覆盖既有目标。
- 解析：`parse_probe`（`video.rs:122-162`）对 ffprobe JSON 做 `serde_json::from_slice` 并 `map_err`；`frame_rate` 对 `0/0`、`NaN`、`inf`、`-1`、`10/0`、`x/2` 全部返回 `None`（`video.rs:104-121`，回归第 365-367 行）→ **无 panic**。

### 6.5 Job Object / 僵尸进程 / 管道阻塞 —— 确定安全

```rust
// child_process.rs:45-47
limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
// child_process.rs:207-260 supervise()
command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
let mut child = spawn(&mut command, options.managed)?;
let (stdout, stderr) = tokio::try_join!(read_limit(stdout, ...), read_stderr(stderr, ...))?;   // 并发读，避免互锁
...
let result = tokio::select! { r = timeout(options.timeout, operation) => ..., _ = canceled => Err("Process cancelled") };
if result.is_err() { let _ = child.kill().await; let _ = child.wait().await; }   // 收尸
```

- Job Object：单例 + `KILL_ON_JOB_CLOSE`，句柄保留至进程退出（含强制退出）；`spawn(managed=true)` 绑定失败即 kill（`child_process.rs:176-190`）。ffmpeg/ffprobe 均 `managed: true`（`video.rs:48,182`）。
- 管道：`try_join!` 并发消费 stdout/stderr（各有限额：ffmpeg 64KiB/256KiB，system_tools 8MiB/64KiB），**不会因未读而死锁**；stderr 行流式消费（`read_stderr`，`child_process.rs:261-299`）在超限后继续 drain（回归 `child_process.rs:377-404`）。
- 超时/取消后 `kill().await` + `wait().await` 收尸；`kill_on_drop(true)` 兜底。
- `external_command()`（`child_process.rs:166-174`）用于用户主动启动的程序，**不**入 Job（设计如此）。

### 6.6 超时矩阵

| 调用 | 超时 | 位置 |
|---|---|---|
| system_tools 统一 | 35s（stdout 8MiB） | `system_tools.rs:84-88` |
| ffmpeg | 600s | `video.rs:45` |
| ffprobe | 15s | `video.rs:179` |
| `cmd.exec` / `cmd.powershell` | 1–60s（默认 20s） | `tools.rs:137` |
| 默认 Options | 35s | `child_process.rs:100` |

---

## 7. 邮件解析（`features/mail/mod.rs`）

### 7.1 畸形 MIME / 嵌套 multipart —— 1 处疑似缺陷

```rust
// mail/mod.rs:151-197（递归）
fn body_parts(node: &BodyStructure<'_>, section: Vec<u32>) -> Vec<BodyPart> {
    ...
    BodyStructure::Multipart { bodies, .. } => {
        let parts = bodies.iter().enumerate()
            .flat_map(|(index, node)| { let mut path = section.clone(); path.push(index as u32 + 1); body_parts(node, path) })
            .collect();
        ...
    }
}
```

- **递归深度无上限**（只有 `parts.len() > 64` 的**结果数**上限，`mail/mod.rs:254`）→ 恶意/被劫持的 IMAP 服务器可返回极深 BODYSTRUCTURE，理论上导致栈溢出。
- 标记：**疑似缺陷**（需恶意 IMAP 服务器）。建议加显式深度上限（如 32 层）与 `section` 长度上限。
- `parse_record` 侧（`mailparse`）错误全部 `map_err`（`mail/mod.rs:215-218`）→ **无 panic**（确定安全）。

### 7.2 附件与体积 —— 确定安全

- 附件：`common.disposition.ty == "attachment"` 直接返回空（`mail/mod.rs:158-164`）；只对 `text/plain` / `text/html` 请求 `BODY.PEEK[section]`（`mail/mod.rs:166-174,270-275`）。回归断言不请求 `BODY[]` / `RFC822)`（`mail/mod.rs:726-728`）→ **"不拉附件"成立**。
- 体积：`BODY_LIMIT = 32MiB` 累计（`mail/mod.rs:39,286-289`）；单次请求 90s（`mail/mod.rs:260-262`）；整体 120s（`mail/mod.rs:556`）；并发信号量 8（`mail/mod.rs:41-42,520-523`）；缓存 8MiB / 256 条 LRU（`mail/mod.rs:40,454-479`）；头部长度 `take(2048)`（`mail/mod.rs:89,123`）。
- `uid` 必须全数字（`mail/mod.rs:502-504`）→ 无 IMAP 命令注入（确定安全）。

### 7.3 非 UTF-8 与编码 —— 确定安全

- `decoded_header`（`mail/mod.rs:79-91`）：`mailparse::parse_header` 失败回落 `String::from_utf8_lossy`，并 `take(2048)`。
- `addresses`（`mail/mod.rs:92-127`）：`mailbox`/`host` 均 `from_utf8_lossy`。
- `decode_body`（`mail/mod.rs:206-224`）：`parse_mail` + `get_body` 全部 `map_err`；缺失 MIME 头时回落 `Content-Type: text/plain; charset=utf-8`（`mail/mod.rs:277-282`）。
- 回归：`mail/mod.rs:638-641`（RFC2047 编码字 + base64 正文 + `plain_html` 转义）。

### 7.4 HTML 输出与 XSS 链 —— 疑似缺陷（需前端核实）

```rust
// mail/mod.rs:198-205, 219-223
fn plain_html(text: &str) -> String { format!("<pre>{}</pre>", text.replace('&',"&amp;").replace('<',"&lt;").replace('>',"&gt;")) }
Ok(if mime == "text/html" { text } else { plain_html(&text) })
```

- `text/plain` 做了转义；**`text/html` 原样返回给渲染层**。全仓 `dangerouslySetInnerHTML` 仅出现在公告（已用 DOMPurify）、计算器、公式渲染处，**未找到邮件正文的渲染实现** → 需主代理核实前端如何渲染 `item.body`。
- 若未净化 → 邮件 HTML 直接进入 WebView（`csp: null`）→ 脚本可 `invoke('desktop_ipc', …)` 触发 H3/H4/H6/H7。标记：**疑似缺陷（高影响链）**。

### 7.5 IMAP 凭据存储与传输 —— 确定缺陷（H6）

```rust
// mail/mod.rs:484-495
let raw = args.first().cloned().unwrap_or(Value::Null);
let raw = if raw.is_object() { raw } else {
    app.state::<Desktop>().store.lock().unwrap().value("mail-account-config", Value::Null)
};
let account = account(&raw)?;
```

- 凭据存于 `mail-account-config` JSON（明文，无加密），`store:read` 对所有窗口开放 → 渲染层脚本可直接读取并外传。
- `mail:inbox:list` / `mail:message:get` 允许**渲染层直接传入完整账号对象**（含 `imapHost`/`authUser`/`authSecret`）→ 可把凭据发往任意主机（凭据外泄 / 探测内网 IMAP 端口）。
- 明文登录：`imapSecure == false` 且服务器 `preauth_capabilities` 未通告 STARTTLS 时，直接 `read_session` → `session.login(...)`（`mail/mod.rs:441-452,231-233`）→ **凭据明文上网**。回归 `mail/mod.rs:576-619` 只验证"STARTTLS 被拒时不发送凭据"，**未覆盖"服务器不支持 STARTTLS 时也不发送"**。
- TLS：`native_tls::TlsConnector::builder().build()`（`mail/mod.rs:431-433`）→ 默认校验证书链与主机名（确定安全）。
- 建议：凭据改用 Windows DPAPI（`CryptProtectData`）或至少应用层加密；无 STARTTLS 时拒绝 `LOGIN`；`account` 只从 store 读取，不接受 IPC 传入。

---

## 8. 下载与扩展安装

### 8.1 文件名来源与 `../` —— 确定安全

```rust
// downloads/mod.rs:221-238
fn safe_name(name: &str) -> String {
    let value = name.chars().map(|c| if c < ' ' || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect::<String>();
    let value = value.trim_matches(['.', ' ']);
    if value.is_empty() { "download.bin".into() } else { value.to_owned() }
}
```

- `Content-Disposition` 经 `disposition_filename`（`http.rs:189-213`，MIME 语法 + RFC 2231/5987，重复 filename 拒绝、CRLF 注入拒绝）解析后**同样经过 `safe_name`**（`downloads/mod.rs:300-305`）→ `../`、`/`、`\`、`:` 全部被替换，首尾点/空格被裁剪。
- 回归：`downloads/mod.rs:589`（`safe_name("../file?.bin") == "_file_.bin"`）、`http.rs:253-285`（含 `attachment\r\nInjected: bad` → None）。
- 残留（建议改进）：Windows 保留设备名（`CON`/`NUL`/`COM1`…）未处理 → 目标名会创建失败（返回 Err，不越权）。

### 8.2 `savePath` 无约束 —— 确定缺陷（H4）

```rust
// downloads/mod.rs:306-318
let path = if let Some(path) = payload["savePath"].as_str().filter(|s| !s.is_empty()) {
    PathBuf::from(path)                                   // ← 渲染层任意绝对路径
} else {
    app.path().download_dir()?.join(&name)
};
if path.exists() { return Err("Download destination already exists".into()); }
fs::create_dir_all(path.parent().ok_or("Destination directory missing")?)?;
```

- 路径完全由渲染层决定，仅检查"目标不存在"→ 可写入任意目录（如 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\x.exe`）实现持久化。
- 安全对照：`download:pick-save-path` 走原生对话框（`downloads/mod.rs:138-142`，安全），但 `download:start` 不强制走对话框。
- 建议：强制 `savePath` 必须等于 `pick-save-path` 的返回值（例如原生侧缓存一次最近一次对话框结果并比对），或限制在 `download_dir()` 内。

### 8.3 分片下载路径与持久化信任 —— 疑似缺陷

- 分片路径由 `split()` 生成：`path.with_file_name(".{name}.eisland-{id}-{index}.part")`（`downloads/mod.rs:345-348`）→ 跟随 `savePath`（8.2 的放大面）。
- `download-tasks` JSON 落盘后，`Downloads::new` 原样恢复（`downloads/mod.rs:63-76`），`download:resume` → `download_part` 用 `part["path"]` 以 `create(true).write(true).append(ranged)` 打开（`downloads/mod.rs:426,482-488`）→ **篡改 store JSON 即可在任意路径创建/追加文件**。
- 标记：**疑似缺陷**（需先能写 store，同用户进程）。建议：resume 时重新校验 `_parts[].path` 必须位于 `savePath` 同目录且前缀匹配。

### 8.4 下载完整性 —— 确定缺陷

- 仅校验 HTTP 状态与 `Content-Range` 精确匹配（`downloads/mod.rs:465-481`）、`If-Range`/ETag（第 450-452 行）→ 防"服务器中途变更"，但**无哈希/签名校验**。
- 允许 `http://`（`downloads/mod.rs:258-260`）→ 明文下载可被中间人替换。
- 建议：强制 https（debug 例外），并在任务元数据中记录并校验 `sha256`（若上游提供）。

### 8.5 extensions 解包安装 —— 当前不可安装；解包实现确定安全

```rust
// extensions/mod.rs:45
const REGISTRY: &[Extension] = &[];        // 空 → registry(id) 恒 Err（97-102）
```

- **当前无法安装任何扩展**（`extension:install` 在 `registry(id)?` 处失败）→ 现阶段风险为零。
- **不执行 JavaScript 声明核实成立**：`extract()`（`extensions/mod.rs:188-202`）只调用 `archive::extract` 并要求存在 `extension.executable`；全仓无对扩展内容的 `eval`/`require`/`import`。回归 `extensions/mod.rs:380` 断言 `index.js` 不存在。
- **zip slip 防护完备**（`infrastructure/archive.rs`）：
  - `safe_relative`（`archive.rs:61-101`）：拒绝空名、`\`、`:`、`\0`、以 `/` 开头；`components()` 只允许 `Normal`/`CurDir`（`..`/`RootDir`/`Prefix` 全拒）；拒绝尾随点/空格、控制字符、保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）。
  - 大小写不敏感重名拒绝（`archive.rs:138`）；符号链接条目拒绝（`archive.rs:141-146`）；目标及其祖先 `no_symlinks`（`archive.rs:102-115,154,190,194`）。
  - 条目 ≤4096、字节 ≤512MiB（`archive.rs:129-152`）并在拷贝时二次 `take` 限制（`archive.rs:177-187`）。
  - staging 目录 + `create_new` + 校验后 `rename` 落地（`archive.rs:160-205`）。
  - 回归：`archive.rs:344-367`（`../escape`、`/absolute`、`C:/drive`、`x\..\escape`、`safe.txt:ads`、`.. /escape`、`NUL.txt`、大小写重名）、`archive.rs:402-447`（符号链接条目、损坏载荷、目标符号链接）。
- 签名：**无**。安装仅校验 `Content-Length ≤ 256MiB`（`extensions/mod.rs:226-229`）、`valid_version` 字符集（149-155）、可执行文件存在（198-200）；`base_url` 对 `tencent-cos`/`aliyun-oss` 接受**渲染层提供的任意 http(s) URL**（`extensions/mod.rs:120-129`）。
- 标记：**建议改进**（恢复扩展前必须加签名校验 + 固定来源白名单）。
- 卸载：`safe_remove`（`extensions/mod.rs:170-187`）父目录 + canonicalize 双重校验 → 防目录劫持（确定安全）。
- 旁证（updater）：`tauri.conf.json:43` 的 `pubkey` 为**空字符串**且 `requireSignedVersion: true`；自定义校验 CLI 依赖编译期 `option_env!("TAURI_UPDATER_PUBLIC_KEY")`（`updater/verification.rs:74-76`，为空即报错退出），`updater/sources.rs:25-42` 强制 https（仅 debug 允许 loopback http）。→ **需核实发布构建的公钥注入方式**（标记：需核实）。

---

## 9. `net:fetch` 代理（`features/music/network.rs`、`infrastructure/http.rs`）

### 9.1 协议白名单 —— 确定安全

```rust
// network.rs:28-35
let Some(url) = args.first().and_then(Value::as_str)
    .and_then(|raw| reqwest::Url::parse(raw).ok())
    .filter(|url| matches!(url.scheme(), "http" | "https"))
else { return json!({"ok":false,"status":400,"body":""}); };
```

- 仅 `http`/`https`；`file://`、`data:`、`ftp:`、`gopher://` 全部 400。回归：`network.rs:117-120`（`file:///private` → 400）。

### 9.2 SSRF —— 确定缺陷（H7）

- **无内网/回环/链路本地地址过滤**：渲染层可让 Rust 请求 `http://127.0.0.1:17861/`（探测本机服务）、`http://169.254.169.254/latest/meta-data/`（云元数据）、`http://192.168.x.x/`（路由器/内网管理页），并取回最多 16MiB 响应体（`network.rs:76-79`）。
- 请求头由渲染层完全控制（`network.rs:49-62`）→ 可向内网服务携带 `Authorization` / `Cookie`。
- 重定向：`Policy::limited(10)`（`http.rs:43`）→ 可被 30x 引导至内网地址（reqwest 只跟随 http/https，`file://` 不可达）。
- 可利用性：链式利用（渲染层脚本）。建议：解析主机后拒绝 `127.0.0.0/8`、`::1`、`10/8`、`172.16/12`、`192.168/16`、`169.254/16`、`fc00::/7`，或对解析出的 IP 做白名单；对 `localhost`/内网目标返回 400。

### 9.3 上限与日志 —— 确定安全

- 响应：`MAX_RESPONSE = 16MiB`（`network.rs:23`），`bounded` 双检（声明 `content-length` + 流式累计，`http.rs:104-125`）→ 超限返回 413（`network.rs:80-82`）。
- 超时：单请求 `clamp(≤300s)`（`network.rs:41-45`），客户端 30s / 连接 10s（`http.rs:41-42`）；超时返回 408（`network.rs:72,83`）。
- 方法：`reqwest::Method::from_bytes` 校验（`network.rs:38-40`）；仅非 GET/HEAD 才带 body（`network.rs:63-67`）。
- 日志：注释明确"绝不记录 header/body/query"（`network.rs:68`）→ 无凭据落日志（确定安全）。
- 回归：`network.rs:91-123`（UTF-8 保留、302 跟随、16MiB 超限、`file://` 拒绝）。

---

## 10. 可实际验证的检查项（供主代理执行）

> 均为**只读/无害**验证；建议在隔离环境（`EISLAND_DATA_DIR` 仅 debug 生效）或测试机上执行。

### 10.1 本地监听地址（音频代理 / hook）

```powershell
# 1) 启动应用并播放一首汽水音乐，然后确认音频代理只监听回环
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -gt 0 } |
  Select-Object LocalAddress,LocalPort,OwningProcess |
  Where-Object { $_.LocalAddress -in @('127.0.0.1','0.0.0.0','::') } | Format-Table -AutoSize
# 期望：音频代理的端口 LocalAddress == 127.0.0.1（不得出现 0.0.0.0）

# 2) 确认 hook 端点监听地址
Get-NetTCPConnection -State Listen -LocalPort 17861 | Select-Object LocalAddress,LocalPort,OwningProcess
# 期望：LocalAddress == 127.0.0.1

# 3) 从局域网另一台机器验证不可达（可选，需同网段）
#    Test-NetConnection <本机IP> -Port 17861  → 期望 TcpTestSucceeded = False
```

### 10.2 hook 端点无鉴权（H1/H2，实证）

```powershell
# A. 伪造一条普通事件（应返回 200 {"ok":true,...}）
curl.exe -s -X POST "http://127.0.0.1:17861/claude-code/hook" `
  -H "Content-Type: text/plain" `
  -d '{"hook_event_name":"SessionStart","session_id":"audit-probe-1","cwd":"C:\\Temp"}'

# B. 关键：带 Origin 头也应成功（证明无 CSRF 防护）
curl.exe -s -X POST "http://127.0.0.1:17861/claude-code/hook" `
  -H "Origin: https://evil.example" -H "Content-Type: text/plain" `
  -d '{"hook_event_name":"Stop","session_id":"audit-probe-2"}'

# C. 对照：codex 端点带 Origin 应被拒绝（400）
curl.exe -s -X POST "http://127.0.0.1:17861/codex/hook" `
  -H "Origin: https://evil.example" -H "Content-Type: application/json" -d '{}'
# 期望：{"ok":false,"error":"Codex hook requests require native JSON input"}

# D. 验证 PermissionRequest 占用连接槽（会挂起 600s；请在测试机执行）
#    开 32 个并发，观察第 33 个普通事件是否被丢弃（无响应/连接重置）
1..32 | ForEach-Object { Start-Process curl.exe -ArgumentList '-s','-m','5','-X','POST','http://127.0.0.1:17861/claude-code/hook','-H','Content-Type: text/plain','-d',"{`"hook_event_name`":`"PermissionRequest`",`"session_id`":`"audit-dos-$_`"}" -NoNewWindow }
curl.exe -s -m 5 -X POST "http://127.0.0.1:17861/claude-code/hook" -H "Content-Type: text/plain" -d '{"hook_event_name":"Stop","session_id":"audit-probe-3"}'
# 期望：第 33 个请求无响应（连接被直接关闭）→ 证明槽位可被耗尽
```

### 10.3 hook 限流边界（应全部被拒）

```powershell
# 超大 body（> 2MiB）
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "http://127.0.0.1:17861/claude-code/hook" `
  -H "Content-Type: text/plain" --data-binary "@2.5MB.bin"
# 期望：400

# chunked 编码
curl.exe -s -X POST "http://127.0.0.1:17861/claude-code/hook" -H "Transfer-Encoding: chunked" -d '{}'
# 期望：400（Hook requests require Content-Length）

# 重复 / 非法 Content-Length、错误方法、错误路径、HTTP/1.0
curl.exe -s -X POST "http://127.0.0.1:17861/claude-code/hook" -H "Content-Length: 2" -H "Content-Length: 2" -d '{}'
curl.exe -s "http://127.0.0.1:17861/claude-code/hook"
curl.exe -s -X POST "http://127.0.0.1:17861/wrong" -d '{}'
# 期望：全部 400

# 慢速 body（验证 5s 超时）：用 PowerShell 逐字节写入
$s = New-Object System.Net.Sockets.TcpClient('127.0.0.1',17861).GetStream()
$w = New-Object System.IO.StreamWriter($s)
$w.Write("POST /claude-code/hook HTTP/1.1`r`nHost: x`r`nContent-Length: 100`r`n`r`n"); $w.Flush()
Start-Sleep -Seconds 8
# 期望：服务端已关闭连接（无响应）
```

### 10.4 音频代理 secret 落盘（H5，实证）

```powershell
# 播放音乐后枚举缓存目录，目录名中含 64 位 hex secret
Get-ChildItem "$env:LOCALAPPDATA\com.pyisland.eisland" -Directory -Filter "music-audio-*" -Recurse |
  Select-Object -ExpandProperty Name
# 期望（缺陷）：出现 music-audio-<pid>-<64hex>，secret 可被同用户进程读取

# 用枚举到的 secret 直接请求（应 200/206，说明 secret 即唯一鉴权）
$secret = (Get-ChildItem "$env:LOCALAPPDATA\com.pyisland.eisland" -Directory -Filter "music-audio-*" -Recurse |
  Select-Object -First 1).Name -replace '^music-audio-\d+-',''
$port = (Get-NetTCPConnection -State Listen -OwningProcess (Get-Process eIsland).Id |
  Where-Object { $_.LocalAddress -eq '127.0.0.1' } | Select-Object -First 1).LocalPort
curl.exe -s -o NUL -w "%{http_code}`n" "http://127.0.0.1:$port/$secret/security_host.html"
curl.exe -s -o NUL -w "%{http_code}`n" "http://127.0.0.1:$port/$secret/audio/doesnotexist"
# 期望：前者 200（secret 正确即可访问），后者 404（token 不存在）→ 证明无 secret 时 404、有 secret 即可

# 无 secret 访问（应 404）
curl.exe -s -o NUL -w "%{http_code}`n" "http://127.0.0.1:$port/security_host.html"
```

### 10.5 音频代理 Range 边界（应全部符合预期）

```powershell
# 先通过应用拿到一个真实 audio token URL（从渲染进程日志或 qishui:song-url 返回值中取）
$u = "http://127.0.0.1:$port/$secret/audio/<token>"
foreach ($r in @('bytes=0-99','bytes=-100','bytes=100-','bytes=999999999-','bytes=0-1,3-4','bytes=5-2','bytes=-0','bytes=abc','items=0-1')) {
  $code = curl.exe -s -o NUL -w "%{http_code}" -H "Range: $r" $u
  "{0,-22} -> {1}" -f $r, $code
}
# 期望：206/206/206/416/416/416/416/416/416
# 另测：HEAD、POST（应 405）、%2e%2e 路径（应 404）
curl.exe -s -o NUL -w "HEAD %{http_code}`n" -I $u
curl.exe -s -o NUL -w "POST %{http_code}`n" -X POST $u
curl.exe -s -o NUL -w "traversal %{http_code}`n" "http://127.0.0.1:$port/$secret/..%2f..%2fWindows%2fwin.ini"
curl.exe -s -o NUL -w "backslash %{http_code}`n" "http://127.0.0.1:$port/$secret/..\..\Windows\win.ini"
# 期望：HEAD 206/200、POST 405、traversal 404、backslash 404
```

### 10.6 音频代理慢速连接（H5，实证；注意会占用资源，测试机执行）

```powershell
# 打开 200 个连接但只发送部分请求头，观察进程线程数/内存
1..200 | ForEach-Object {
  $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1',$port)
  $s = $c.GetStream(); $b = [Text.Encoding]::ASCII.GetBytes("GET /$secret/x HTTP/1.1`r`nHost: x`r`n")
  $s.Write($b,0,$b.Length)
}
(Get-Process eIsland).Threads.Count
(Get-Process eIsland).WorkingSet64 / 1MB
# 期望（缺陷）：线程数显著上升（每个连接一个线程），连接长期不释放
```

### 10.7 存储 key 校验与原子性（可运行现有测试）

```powershell
# 存储契约测试（key 校验 / 原子写 / 损坏读取 / 缓存预算）
cargo test --manifest-path src-tauri/Cargo.toml storage::store
# 关键断言：store.rs:164-167（非法 key 全部 Err）、store.rs:157-159（malformed → Err）、
#           store.rs:171-191（并发写不暴露半截 JSON、不留临时文件）

# 手工验证目录位置与明文
Get-ChildItem "$env:APPDATA\com.pyisland.eisland\eIsland_store" -ErrorAction SilentlyContinue | Select-Object Name,Length
Get-Content "$env:APPDATA\com.pyisland.eisland\eIsland_store\mail-account-config.json" -ErrorAction SilentlyContinue |
  Select-String -Pattern 'authSecret' -Quiet
# 期望（缺陷）：返回 True → 凭据明文落盘（请勿在报告中记录实际值）
```

### 10.8 SQLCipher / SQLite

```powershell
# 冒烟测试（需本机安装 Trae CN）
cargo test --manifest-path src-tauri/Cargo.toml trae_cipher -- --ignored --nocapture
# 单元测试（varint/record/建表解析/密钥长度校验）
cargo test --manifest-path src-tauri/Cargo.toml trae_cipher

# 验证 page_no == 0 在 debug 构建下是否 panic（可写一个临时 #[test]，不改业务代码）
# 构造一个 child 指针为 0 的内部页，调用 PageReader::page(0) → read_raw_page(0)

# 验证损坏库不 panic：把 state.vscdb 复制一份并写入垃圾数据，观察扫描是否继续
```

### 10.9 子进程 / 系统工具

```powershell
# 1) 注入回归（已有测试）
cargo test --manifest-path src-tauri/Cargo.toml child_process::execution_tests
cargo test --manifest-path src-tauri/Cargo.toml agent::system_tools

# 2) 确认生产不回落 PATH：把伪造 ffmpeg.exe 放到 PATH 前列，确认不会被使用
#    （仅 debug 构建会读 FFMPEG_BIN/FFPROBE_BIN）

# 3) 验证超时与收尸
cargo test --manifest-path src-tauri/Cargo.toml wallpaper   # 含真实 ffmpeg/ffprobe 契约
```

### 10.10 邮件 / 下载 / 扩展

```powershell
# 邮件解析（畸形 MIME / 超长控制响应 / 缓存预算 / 不拉附件）
cargo test --manifest-path src-tauri/Cargo.toml features::mail

# 解包安全（zip slip / 符号链接 / 体积与条目上限）
cargo test --manifest-path src-tauri/Cargo.toml infrastructure::archive
cargo test --manifest-path src-tauri/Cargo.toml features::extensions

# 下载文件名净化
cargo test --manifest-path src-tauri/Cargo.toml features::downloads

# HTTP 协议（Range / Content-Disposition / 限额 / 重定向策略）
cargo test --manifest-path src-tauri/Cargo.toml infrastructure::http
cargo test --manifest-path src-tauri/Cargo.toml features::music::network
```

### 10.11 前端相关（需主代理核实，本审计未覆盖前端渲染）

```powershell
# 1) 邮件正文是否经过净化（text/html 原样返回，见 mail/mod.rs:219-223）
Select-String -Path "src\renderer\**\*.tsx","src\renderer\**\*.ts" -Pattern "mail.*body|item\.body" -CaseSensitive:$false

# 2) CSP 现状（tauri.conf.json:16 为 null）
Select-String -Path "src-tauri\tauri.conf.json" -Pattern '"csp"'

# 3) withGlobalTauri 暴露面（tauri.conf.json:13）
Select-String -Path "src-tauri\tauri.conf.json" -Pattern 'withGlobalTauri'
```

---

## 11. 修复建议优先级

| 优先级 | 事项 | 位置 |
|---|---|---|
| P0 | hook 端点加鉴权（一次性令牌 + 拒绝 Origin + 强制 JSON Content-Type + 校验 Host） | `status.rs:719-799` |
| P0 | `HookPermit` 等待用户决策期间不占用连接槽；`cli-details` 加淘汰/配额 | `status.rs:692-717,935-941,882-889` |
| P0 | 高危系统工具加原生确认/开关（至少 `cmd.*`、`schedule.task.create`、`registry.*`、`power.*`、`net.hosts`、`net.proxy`） | `tools.rs:123-139`、`system_tools.rs:176-228,397-417` |
| P0 | `download:start` 的 `savePath` 强制来自原生对话框或限制在下载目录；`resume` 重新校验 `_parts[].path` | `downloads/mod.rs:306-318,426,482-488` |
| P0 | IMAP 凭据改用 DPAPI/应用层加密；无 STARTTLS 时拒绝登录；`account` 不接受 IPC 传入 | `mail/mod.rs:484-495,441-452` |
| P1 | 音频代理 secret 不写入目录名；为监听套接字加读超时与连接上限 | `audio.rs:87-91,75` |
| P1 | `net:fetch` 增加内网/回环/链路本地地址黑名单 | `network.rs:27-86` |
| P1 | 开启 CSP（`tauri.conf.json:16` 为 `null`）并评估 `withGlobalTauri` 是否必需 | `tauri.conf.json:13-17` |
| P1 | 邮件 `text/html` 正文在前端统一净化（核实渲染实现） | `mail/mod.rs:219-223` |
| P2 | `read_raw_page` 用 `checked_sub`；`body_parts` 加递归深度上限；`decrypt` 按字节切片 | `trae_cipher.rs:114-119`、`mail/mod.rs:151-197`、`decrypt.rs:95-100` |
| P2 | 扩展恢复前加签名校验与来源白名单；下载强制 https + 哈希校验 | `extensions/mod.rs:114-131,188-202`、`downloads/mod.rs:258-260` |
| P2 | 存储 CAS 增加版本号；`Store` 增加保留设备名拒绝；trae.rs 加工作区数量/时长预算与 `-wal` mtime | `commands/storage.rs:48-62`、`store.rs:45-56`、`trae.rs:435-504` |

---

## 附录 A：审计覆盖文件清单

`infrastructure/storage/{mod,paths,store}.rs`、`commands/{mod,desktop,input,services,storage}.rs`、`state/mod.rs`、`app/{mod,setup,services}.rs`、`features/agent/{mod,status,trae,trae_cipher,system_tools,tools,codex_hooks}.rs`、`features/music/{mod,audio,network,decrypt,window,business}.rs`、`infrastructure/{http,child_process,resources,archive}.rs`、`features/mail/mod.rs`、`features/downloads/mod.rs`、`features/extensions/mod.rs`、`features/wallpaper/{mod,video,extraction}.rs`、`features/settings/mod.rs`、`features/updater/{verification,sources}.rs`、`tauri.conf.json`、`Cargo.toml`、第三方 `tiny_http-0.12.0/src/{lib,client}.rs`。

## 附录 B：未覆盖 / 需主代理确认

1. 前端渲染层（React）如何渲染邮件 `text/html` 正文、歌词、公告 —— 本审计仅覆盖 Rust 侧。
2. 发布构建中 `TAURI_UPDATER_PUBLIC_KEY` 的注入方式（`tauri.conf.json:43` 的 `pubkey` 为空字符串）。
3. `store:read` / `store:write` 是否应按窗口标签限制（当前所有 `LABELS` 窗口均可读写任意 key）。
4. `features/agent/chat.rs`、`usage.rs`、`dsh.rs`、`im_notify`、`smtc` 等未在本次委托范围内，未审计。
