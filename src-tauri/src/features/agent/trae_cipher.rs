/*
 * eIsland - A sleek, Apple Dynamic Island inspired floating widget for Windows, built with Electron.
 * https://github.com/JNTMTMTM/eIsland
 *
 * Copyright (C) 2026 JNTMTMTM
 * Copyright (C) 2026 pyisland.com
 *
 * Original author: JNTMTMTM[](https://github.com/JNTMTMTM)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 */

/**
 * @file trae_cipher.rs
 * @description 解密读取 Trae CN 本地 AI 数据库（SQLCipher 加密 SQLite）。提供两类能力：
 *              1) chat_session 表的官方会话标题；2) history_v2 表的最近对话消息（用户提问与
 *              Agent 回复正文，含 WAL 增量，保证接近实时）。密钥为 Trae 应用内置的共享
 *              SQLCipher raw key（社区公开且官方确认加密仅为防呆机制，读取自己的本地数据无碍）。
 * @author 鸡哥
 */

use aes::Aes256;
use cbc::cipher::{block_padding::NoPadding, BlockDecryptMut, KeyIvInit};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

/// Trae 内置共享 raw key（应用全局一致，非机器特定）
const KEY_HEX: &str = "3605f6691095a993f03d5009c918352ef5be31ae31e8f000212b81ff058da773";
type Aes256CbcDec = cbc::Decryptor<Aes256>;
const PAGE_SIZE: usize = 4096;
const RESERVED: usize = 80;
const USABLE: usize = PAGE_SIZE - RESERVED;
const IV_POS: usize = PAGE_SIZE - RESERVED;
const SALT_LEN: usize = 16;
/// chat_session 列索引（建表实测）：session_id / deleted_at / title
const COL_SESSION_ID: usize = 1;
const COL_DELETED_AT: usize = 5;
const COL_TITLE: usize = 8;
/// 单次最多遍历的 B-tree 页数，防异常结构导致超长循环
const MAX_PAGES: usize = 4096;
/// B-tree 递归深度上限：正常树深远低于此，超过即视为损坏库
const MAX_DEPTH: u32 = 64;
/// 标题读取节流：官方标题变化低频
const TITLE_TTL: Duration = Duration::from_secs(60);
/// 消息读取节流：对话进行中需接近实时，但完整 WAL+页解密不宜每 5 秒一次
const MESSAGE_TTL: Duration = Duration::from_secs(15);
/// 单条消息文本截断长度
pub(super) const MESSAGE_TEXT_LIMIT: usize = 140;

type TitlesCache = Option<(Instant, HashMap<String, String>)>;
type MessageCache = Option<(Instant, String, Vec<CipherMessage>)>;

static TITLES_CACHE: OnceLock<Mutex<TitlesCache>> = OnceLock::new();
static MESSAGE_CACHE: OnceLock<Mutex<MessageCache>> = OnceLock::new();

fn titles_cache() -> &'static Mutex<TitlesCache> {
    TITLES_CACHE.get_or_init(Default::default)
}

fn message_cache() -> &'static Mutex<MessageCache> {
    MESSAGE_CACHE.get_or_init(Default::default)
}

/// 定向失效消息缓存：会话数据写入事件到达时调用，让下一次读取立即重读数据库。
///
/// 只清消息缓存，标题缓存保留（官方标题变化低频，仍由 TITLE_TTL 自然过期）。
pub(super) fn invalidate_message_cache() {
    if let Ok(mut guard) = message_cache().lock() {
        *guard = None;
    }
}

/// 从加密库读出的单条对话消息
#[derive(Debug, Clone)]
pub(super) struct CipherMessage {
    pub message_id: String,
    pub role: String,
    pub text: String,
    /// 消息内工具调用的函数名（AskUserQuestion 等，用于识别等待用户输入）。
    pub tool_calls: Vec<String>,
    /// 行级交互等待态："user"（Agent 提问等回答）、"permission"（工具等批准）、None（无等待）。
    pub awaiting: Option<String>,
    /// 秒级时间戳
    pub created_at: i64,
}

fn hex_decode(text: &str) -> Option<[u8; 32]> {
    let bytes = text.as_bytes();
    if bytes.len() != 64 {
        return None;
    }
    let mut key = [0u8; 32];
    for (index, pair) in bytes.chunks_exact(2).enumerate() {
        key[index] = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
    }
    Some(key)
}

/// 解密 SQLCipher 页：页 1 前 16 字节为 salt（明文），每页 IV 位于 [4016..4032]
fn decrypt_page(raw: &[u8; PAGE_SIZE], key: &[u8; 32], page_no: u32) -> Option<Vec<u8>> {
    let iv: [u8; 16] = raw[IV_POS..IV_POS + 16].try_into().ok()?;
    let (start, len) = if page_no == 1 { (SALT_LEN, IV_POS - SALT_LEN) } else { (0, IV_POS) };
    let mut data = raw[start..start + len].to_vec();
    let dec = Aes256CbcDec::new(key.into(), (&iv).into());
    let plain = dec.decrypt_padded_mut::<NoPadding>(&mut data).ok()?;
    let mut page = Vec::with_capacity(PAGE_SIZE);
    if page_no == 1 {
        page.extend_from_slice(b"SQLite format 3\0");
    }
    page.extend_from_slice(plain);
    Some(page)
}

fn read_raw_page(file: &mut File, no: u32) -> Option<[u8; PAGE_SIZE]> {
    // 页号从 1 开始；损坏库中的 0 页指针会导致减法下溢。
    let offset = (no.checked_sub(1)? as u64).checked_mul(PAGE_SIZE as u64)?;
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut buf = [0u8; PAGE_SIZE];
    file.read_exact(&mut buf).ok()?;
    Some(buf)
}

/// SQLite 9 字节 varint；数据越界时返回已积累值（调用方有长度校验兜底）
fn varint(data: &[u8], pos: &mut usize) -> u64 {
    let mut result: u64 = 0;
    for index in 0..9 {
        let Some(&byte) = data.get(*pos) else { break };
        *pos += 1;
        if index == 8 {
            result = (result << 8) | byte as u64;
        } else {
            result = (result << 7) | (byte & 0x7F) as u64;
            if byte & 0x80 == 0 {
                break;
            }
        }
    }
    result
}

fn serial_len(serial: u64) -> usize {
    match serial {
        0 => 0,
        1 => 1,
        2 => 2,
        3 => 3,
        4 => 4,
        5 => 6,
        6 | 7 => 8,
        8 | 9 => 0,
        n if n >= 12 => ((n - 12) / 2) as usize,
        _ => 0,
    }
}

/// 按 serial type 解出文本值（blob/数值也以字符串表示，标题与消息解析只关心 text/int 列）
fn serial_value(data: &[u8], serial: u64) -> Option<String> {
    match serial {
        0 => Some(String::new()),
        8 => Some("0".into()),
        9 => Some("1".into()),
        1..=6 => {
            let sizes = [1usize, 2, 3, 4, 6, 8];
            let n = sizes[(serial - 1) as usize];
            if data.len() < n {
                return None;
            }
            let mut value = if data[0] & 0x80 != 0 { -1i64 } else { 0i64 };
            for byte in &data[..n] {
                value = (value << 8) | *byte as i64;
            }
            Some(value.to_string())
        }
        7 => Some("0".into()),
        n if n >= 12 => {
            let len = ((n - 12) / 2) as usize;
            if data.len() < len {
                return None;
            }
            if n % 2 == 0 {
                Some(format!("blob({len})"))
            } else {
                Some(String::from_utf8_lossy(&data[..len]).into_owned())
            }
        }
        _ => None,
    }
}

/// 解析一条 SQLite 记录（record header + serial body）为字符串列
fn parse_record(payload: &[u8]) -> Option<Vec<String>> {
    let mut pos = 0usize;
    let header_len = varint(payload, &mut pos) as usize;
    if header_len > payload.len() {
        return None;
    }
    let mut serials = Vec::new();
    while pos < header_len {
        serials.push(varint(payload, &mut pos));
    }
    let mut body = header_len;
    let mut columns = Vec::with_capacity(serials.len());
    for serial in serials {
        let len = serial_len(serial);
        if body + len > payload.len() {
            return None;
        }
        columns.push(serial_value(&payload[body..body + len], serial)?);
        body += len;
    }
    Some(columns)
}

/// 解析 CREATE TABLE 语句的列名顺序，用于稳健定位目标列
fn create_table_columns(sql: &str) -> Option<Vec<String>> {
    let open = sql.find('(')?;
    let close = sql.rfind(')')?;
    let body = &sql[open + 1..close];
    let mut columns = Vec::new();
    let mut quoted = false;
    let mut depth = 0usize;
    let mut current = String::new();
    for ch in body.chars() {
        match ch {
            '"' | '\'' | '`' => {
                quoted = !quoted;
                current.push(ch);
            }
            '(' if !quoted => {
                depth += 1;
                current.push(ch);
            }
            ')' if !quoted => {
                depth = depth.saturating_sub(1);
                current.push(ch);
            }
            ',' if !quoted && depth == 0 => {
                columns.push(current.clone());
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    columns.push(current);
    columns
        .into_iter()
        .map(|piece| {
            let name = piece.trim().trim_matches(|c| c == '"' || c == '`' || c == '\'');
            let first = name.split_whitespace().next()?;
            (!first.is_empty()).then(|| first.trim_matches(|c| c == '"' || c == '`').to_lowercase())
        })
        .collect::<Option<Vec<String>>>()
}

/// 解析 SQLCipher 加密 WAL：帧页数据与主库同 key 解密，同页取 salt 匹配的最新帧。
/// 最新写入通常尚未 checkpoint 进主文件，读 WAL 才能拿到刚发生的消息。
fn load_wal(path: &PathBuf, key: &[u8; 32]) -> HashMap<u32, Vec<u8>> {
    let Ok(data) = std::fs::read(path) else {
        return HashMap::new();
    };
    if data.len() < 32 {
        return HashMap::new();
    }
    let be32 = |off: usize| u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]);
    let (magic, page_size, salt1, salt2) = (be32(0), be32(8) as usize, be32(16), be32(20));
    if magic & 0xffff_fffe != 0x377f_0682 || page_size != PAGE_SIZE {
        return HashMap::new();
    }
    let frame_size = 24 + PAGE_SIZE;
    let mut wal = HashMap::new();
    let mut offset = 32;
    while offset + frame_size <= data.len() {
        let (page_no, fsalt1, fsalt2) = (be32(offset), be32(offset + 8), be32(offset + 12));
        if fsalt1 != salt1 || fsalt2 != salt2 {
            break;
        }
        let Ok(raw) = data[offset + 24..offset + frame_size].try_into() else { break };
        if let Some(plain) = decrypt_page(&raw, key, page_no) {
            wal.insert(page_no, plain);
        }
        offset += frame_size;
    }
    wal
}

struct PageReader<'a> {
    file: File,
    key: &'a [u8; 32],
    cache: HashMap<u32, Vec<u8>>,
    /// WAL 中各页的最新解密视图（比主文件新，优先命中）
    wal: HashMap<u32, Vec<u8>>,
}

impl<'a> PageReader<'a> {
    fn page(&mut self, no: u32) -> Option<Vec<u8>> {
        if let Some(page) = self.cache.get(&no) {
            return Some(page.clone());
        }
        let plain = if let Some(wal_page) = self.wal.get(&no) {
            wal_page.clone()
        } else {
            let raw = read_raw_page(&mut self.file, no)?;
            decrypt_page(&raw, self.key, no)?
        };
        self.cache.insert(no, plain.clone());
        Some(plain)
    }

    /// cell payload：超长行沿 overflow 页链拼接
    fn cell_payload(&mut self, page: &[u8], pos: usize, payload_len: usize) -> Option<Vec<u8>> {
        let x = USABLE - 35;
        let m = ((USABLE - 12) * 32 / 255) - 23;
        let k = if payload_len <= x {
            payload_len
        } else {
            let candidate = m + ((payload_len - m) % (USABLE - 4));
            if candidate <= x { candidate } else { m }
        };
        if pos + k > page.len() {
            return None;
        }
        let mut payload = page[pos..pos + k].to_vec();
        if k >= payload_len {
            return Some(payload);
        }
        if pos + k + 4 > page.len() {
            return None;
        }
        let mut next = u32::from_be_bytes([page[pos + k], page[pos + k + 1], page[pos + k + 2], page[pos + k + 3]]);
        let mut guard = 0usize;
        while next != 0 && payload.len() < payload_len && guard < MAX_PAGES {
            guard += 1;
            let overflow = self.page(next)?;
            next = u32::from_be_bytes([overflow[0], overflow[1], overflow[2], overflow[3]]);
            let take = (payload_len - payload.len()).min(USABLE - 4);
            payload.extend_from_slice(&overflow[4..4 + take]);
        }
        payload.truncate(payload_len);
        Some(payload)
    }

    /// 读取叶页内 cell 概要（rowid + payload 长度 + payload 起始偏移）
    /// hdr：页 1 为 100（DB header 之后），其余叶页为 0
    fn leaf_cells(&self, page: &[u8], header: usize) -> Option<Vec<(u64, usize, usize)>> {
        if header + 5 > page.len() {
            return None;
        }
        let cell_count = u16::from_be_bytes([page[header + 3], page[header + 4]]) as usize;
        let base = header + 8;
        let mut out = Vec::new();
        for index in 0..cell_count {
            let slot = base + index * 2;
            if slot + 1 >= page.len() {
                return None;
            }
            let off = u16::from_be_bytes([page[slot], page[slot + 1]]) as usize;
            if off >= page.len() {
                return None;
            }
            let mut pos = off;
            let payload_len = varint(page, &mut pos) as usize;
            if payload_len > 8 * 1024 * 1024 || pos >= page.len() {
                return None;
            }
            let rowid = varint(page, &mut pos);
            out.push((rowid, payload_len, pos));
        }
        Some(out)
    }

    /// 右起收集最多 count 个叶页（行序从新到旧）。大行一页只能容纳一两个 cell，
    /// 单页不足以覆盖最近若干条消息，需要向左扩展。
    fn rightmost_leaves(&mut self, root: u32, count: usize) -> Option<Vec<(u32, Vec<u8>)>> {
        let mut out = Vec::new();
        self.collect_rightmost(root, count, &mut out)?;
        Some(out)
    }

    fn collect_rightmost(&mut self, root: u32, count: usize, out: &mut Vec<(u32, Vec<u8>)>) -> Option<()> {
        let mut visited = HashSet::new();
        self.collect_rightmost_inner(root, count, out, &mut visited, 0)
    }

    /// `visited` 记录已访问页号：缓存命中时 `MAX_PAGES` 不再增长，环形页指针
    /// （损坏库 A→B→A）会绕过页数保护导致无限递归栈溢出，必须显式防环。
    fn collect_rightmost_inner(
        &mut self,
        root: u32,
        count: usize,
        out: &mut Vec<(u32, Vec<u8>)>,
        visited: &mut HashSet<u32>,
        depth: u32,
    ) -> Option<()> {
        if depth > MAX_DEPTH || !visited.insert(root) || self.cache.len() > MAX_PAGES {
            return None;
        }
        let page = self.page(root)?;
        let header = if root == 1 { 100 } else { 0 };
        match *page.get(header)? {
            0x0D => out.push((root, page)),
            0x05 => {
                // 先最右子树，再从最后一个 cell 向左补充
                let right = u32::from_be_bytes([page[header + 8], page[header + 9], page[header + 10], page[header + 11]]);
                self.collect_rightmost_inner(right, count, out, visited, depth + 1)?;
                if out.len() < count {
                    let cell_count = u16::from_be_bytes([page[header + 3], page[header + 4]]) as usize;
                    let base = header + 12;
                    for index in (0..cell_count).rev() {
                        if out.len() >= count {
                            break;
                        }
                        let slot = base + index * 2;
                        if slot + 1 >= page.len() {
                            break;
                        }
                        let off = u16::from_be_bytes([page[slot], page[slot + 1]]) as usize;
                        if off + 4 > page.len() {
                            break;
                        }
                        let child = u32::from_be_bytes([page[off], page[off + 1], page[off + 2], page[off + 3]]);
                        self.collect_rightmost_inner(child, count, out, visited, depth + 1)?;
                    }
                }
            }
            _ => return None,
        }
        Some(())
    }

    /// 遍历表 B-tree，收集叶页记录 payload（不含溢出的短行；master/chat_session 行均很小）
    fn walk(&mut self, root: u32, rows: &mut Vec<Vec<u8>>) -> Option<()> {
        let mut visited = HashSet::new();
        self.walk_inner(root, rows, &mut visited, 0)
    }

    /// 与 `collect_rightmost_inner` 相同的防环与深度保护。
    fn walk_inner(
        &mut self,
        root: u32,
        rows: &mut Vec<Vec<u8>>,
        visited: &mut HashSet<u32>,
        depth: u32,
    ) -> Option<()> {
        if depth > MAX_DEPTH || !visited.insert(root) || self.cache.len() > MAX_PAGES {
            return None;
        }
        let page = self.page(root)?;
        let header = if root == 1 { 100 } else { 0 };
        let cell_count = u16::from_be_bytes([page[header + 3], page[header + 4]]) as usize;
        match page[header] {
            0x0D => {
                let base = header + 8;
                for index in 0..cell_count {
                    let slot = base + index * 2;
                    if slot + 1 >= page.len() {
                        return None;
                    }
                    let off = u16::from_be_bytes([page[slot], page[slot + 1]]) as usize;
                    if off >= page.len() {
                        return None;
                    }
                    let mut pos = off;
                    let payload_len = varint(&page, &mut pos) as usize;
                    let _rowid = varint(&page, &mut pos);
                    if payload_len <= USABLE - 35 && pos + payload_len <= page.len() {
                        rows.push(page[pos..pos + payload_len].to_vec());
                    }
                }
                Some(())
            }
            0x05 => {
                let base = header + 12;
                let mut children = Vec::new();
                for index in 0..cell_count {
                    let slot = base + index * 2;
                    if slot + 1 >= page.len() {
                        return None;
                    }
                    let off = u16::from_be_bytes([page[slot], page[slot + 1]]) as usize;
                    if off + 4 > page.len() {
                        return None;
                    }
                    children.push(u32::from_be_bytes([page[off], page[off + 1], page[off + 2], page[off + 3]]));
                }
                children.push(u32::from_be_bytes([page[header + 8], page[header + 9], page[header + 10], page[header + 11]]));
                for child in children {
                    self.walk_inner(child, rows, visited, depth + 1)?;
                }
                Some(())
            }
            _ => None,
        }
    }
}

/// 从解密后的 sqlite_master 行中定位表 rootpage 与建表语句
fn table_root(master_rows: &[Vec<u8>], table: &str) -> Option<(u32, String)> {
    for row in master_rows {
        let Some(columns) = parse_record(row) else { continue };
        if columns.len() >= 5 && columns[0] == "table" && columns[1] == table {
            let root = columns[3].parse::<u32>().ok()?;
            return Some((root, columns[4].clone()));
        }
    }
    None
}

fn database_path() -> Option<PathBuf> {
    super::trae::data_root().map(|root| root.join("ModularData").join("ai-agent").join("database.db"))
}

fn wal_path() -> Option<PathBuf> {
    let mut path = database_path()?;
    let extension = path.extension()?.to_str()?.to_owned();
    path.set_extension(format!("{extension}-wal"));
    Some(path)
}

/// 进程内缓存的解密密钥
fn cipher_key() -> Option<&'static [u8; 32]> {
    static KEY: OnceLock<Option<[u8; 32]>> = OnceLock::new();
    KEY.get_or_init(|| hex_decode(KEY_HEX)).as_ref()
}

/// 打开数据库并构建带 WAL 视图的页读取器
fn open_reader() -> Option<PageReader<'static>> {
    let path = database_path()?;
    if !path.is_file() {
        return None;
    }
    let key = cipher_key()?;
    let file = File::open(&path).ok()?;
    let wal = wal_path().map(|path| load_wal(&path, key)).unwrap_or_default();
    Some(PageReader { file, key, cache: HashMap::new(), wal })
}

/// 读取会话官方标题（session_id → title）。60 秒节流，失败沿用上次结果。
pub(super) fn read_session_titles() -> HashMap<String, String> {
    if let Ok(guard) = titles_cache().lock() {
        if let Some((at, map)) = guard.as_ref() {
            if at.elapsed() < TITLE_TTL {
                return map.clone();
            }
        }
    }
    let map = load_titles().unwrap_or_default();
    if let Ok(mut guard) = titles_cache().lock() {
        *guard = Some((Instant::now(), map.clone()));
    }
    map
}

fn load_titles() -> Option<HashMap<String, String>> {
    let mut reader = open_reader()?;
    let page1 = reader.page(1)?;
    if &page1[..16] != b"SQLite format 3\0" {
        return None;
    }
    let mut master_rows = Vec::new();
    reader.walk(1, &mut master_rows)?;
    let (root, create_sql) = table_root(&master_rows, "chat_session")?;
    let columns = create_table_columns(&create_sql);
    let index_of = |name: &str| -> usize {
        columns
            .as_ref()
            .and_then(|list| list.iter().position(|item| item == name))
            .unwrap_or(match name {
                "session_id" => COL_SESSION_ID,
                "deleted_at" => COL_DELETED_AT,
                "title" => COL_TITLE,
                _ => 0,
            })
    };
    let (session_idx, title_idx, deleted_idx) = (index_of("session_id"), index_of("title"), index_of("deleted_at"));

    let mut rows = Vec::new();
    reader.walk(root, &mut rows)?;
    let mut titles = HashMap::new();
    for row in rows {
        let Some(record) = parse_record(&row) else { continue };
        if record.len() <= title_idx.max(deleted_idx).max(session_idx) {
            continue;
        }
        let deleted = &record[deleted_idx];
        if deleted != "0" && !deleted.is_empty() && deleted != "NULL" {
            continue;
        }
        let title = record[title_idx].trim();
        let session = record[session_idx].trim();
        if !title.is_empty() && !session.is_empty() {
            titles.insert(session.to_owned(), title.to_owned());
        }
    }
    Some(titles)
}

/// 从 history_v2.messages 的 JSON 中提取第一条可展示正文（user/assistant）。
/// tool 角色与纯工具调用（content 为空但有 tool_calls）不作为对话正文。
fn extract_message_text(raw: &str) -> Option<(String, String)> {
    let value: Value = serde_json::from_str(raw).ok()?;
    for item in value.get("raw_messages")?.as_array()? {
        let role = item.get("role")?.as_str()?.to_owned();
        if role != "user" && role != "assistant" {
            continue;
        }
        let text = item
            .get("content")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|piece| piece.get("text").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        if !text.trim().is_empty() {
            return Some((role, text));
        }
    }
    None
}

/// 单行化并截断消息文本
fn compact_text(text: &str) -> String {
    let flat = text.split(['\n', '\r']).map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>().join(" ⏎ ");
    flat.chars().take(MESSAGE_TEXT_LIMIT).collect()
}

/// 读取指定会话最近的消息（按时间升序）。15 秒节流，失败沿用上次结果。
/// 与 `read_latest_messages` 对称的会话级查询接口，暂无调用方（L-01）。
#[allow(dead_code)]
pub(super) fn read_recent_messages(session_id: &str, limit: usize) -> Vec<CipherMessage> {
    if let Ok(guard) = message_cache().lock() {
        if let Some((at, cached_session, messages)) = guard.as_ref() {
            if cached_session == session_id && at.elapsed() < MESSAGE_TTL {
                return messages.clone();
            }
        }
    }
    let messages = load_recent_messages(Some(session_id), limit)
        .map(|(_, messages)| messages)
        .unwrap_or_default();
    if let Ok(mut guard) = message_cache().lock() {
        *guard = Some((Instant::now(), session_id.to_owned(), messages.clone()));
    }
    messages
}

/// 读取加密库中最右叶（即最新活跃会话）的消息，返回 (session_id, 消息列表)。
/// 最右叶按 rowid 降序即最新写入，天然对应当前正在进行的会话。
pub(super) fn read_latest_messages(limit: usize) -> Option<(String, Vec<CipherMessage>)> {
    if let Ok(guard) = message_cache().lock() {
        if let Some((at, cached_session, messages)) = guard.as_ref() {
            if at.elapsed() < MESSAGE_TTL {
                return Some((cached_session.clone(), messages.clone()));
            }
        }
    }
    let (session, messages) = load_recent_messages(None, limit)?;
    if let Ok(mut guard) = message_cache().lock() {
        *guard = Some((Instant::now(), session.clone(), messages.clone()));
    }
    Some((session, messages))
}

/// session 为 None 时不过滤会话（取最右叶全部行，主会话为最新行的 session_id）
fn load_recent_messages(session_id: Option<&str>, limit: usize) -> Option<(String, Vec<CipherMessage>)> {
    let mut reader = open_reader()?;
    let page1 = reader.page(1)?;
    if &page1[..16] != b"SQLite format 3\0" {
        return None;
    }
    let mut master_rows = Vec::new();
    reader.walk(1, &mut master_rows)?;
    let (root, create_sql) = table_root(&master_rows, "history_v2")?;
    let columns = create_table_columns(&create_sql);
    let index_of = |name: &str, fallback: usize| -> usize {
        columns
            .as_ref()
            .and_then(|list| list.iter().position(|item| item == name))
            .unwrap_or(fallback)
    };
    let (session_idx, message_idx, messages_idx, created_idx) = (
        index_of("session_id", 2),
        index_of("message_id", 3),
        index_of("messages", 4),
        index_of("created_at", 8),
    );

    let leaves = reader.rightmost_leaves(root, 20)?;
    let mut latest_session: Option<String> = None;
    let mut messages = Vec::new();
    let mut scanned = 0usize;
    'leaves: for (leaf_no, leaf) in &leaves {
        let Some(cells) = reader.leaf_cells(leaf, if *leaf_no == 1 { 100 } else { 0 }) else { continue };
        #[cfg(test)]
        println!("[diag] 叶页 {} cells={}", leaf_no, cells.len());
        for (_, payload_len, pos) in cells.iter().rev() {
            if messages.len() >= limit || scanned >= 80 {
                break 'leaves;
            }
            scanned += 1;
            let Some(payload) = reader.cell_payload(leaf, *pos, *payload_len) else { continue };
            let Some(record) = parse_record(&payload) else { continue };
            if record.len() <= messages_idx.max(created_idx).max(session_idx) {
                continue;
            }
            let row_session = record[session_idx].trim().to_owned();
            // 目标会话：指定则严格过滤；未指定时以最新行为基准（最新行 = 当前活跃会话），
            // 紧邻的旧会话尾部行跳过
            let target = match session_id.or(latest_session.as_deref()) {
                Some(target) => target.to_owned(),
                None => {
                    latest_session = Some(row_session.clone());
                    row_session.clone()
                }
            };
            if row_session != target {
                continue;
            }
            let Some((role, text)) = extract_message_text(&record[messages_idx]) else { continue };
            let raw_value: Option<Value> = serde_json::from_str(&record[messages_idx]).ok();
            messages.push(CipherMessage {
                message_id: record[message_idx].trim().to_owned(),
                role,
                text: compact_text(&text),
                tool_calls: raw_value
                    .as_ref()
                    .map(extract_tool_call_names)
                    .unwrap_or_default(),
                awaiting: raw_value.as_ref().and_then(interaction_awaiting).map(str::to_owned),
                created_at: record[created_idx].trim().parse::<i64>().unwrap_or(0),
            });
        }
    }
    let session = match session_id {
        Some(target) => target.to_owned(),
        None => latest_session?,
    };
    messages.reverse();
    Some((session, messages))
}

/// 提取消息内全部工具调用的函数名（AskUserQuestion、Edit 等）。
fn extract_tool_call_names(value: &Value) -> Vec<String> {
    let Some(items) = value.get("raw_messages").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter(|item| item.get("role").and_then(Value::as_str) == Some("assistant"))
        .filter_map(|item| item.get("tool_calls").and_then(Value::as_array))
        .flatten()
        .filter_map(|call| {
            call.get("function_call")
                .or_else(|| call.get("function"))
                .and_then(|function| function.get("name"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .collect()
}

/// 判定单行消息组的交互等待态。
/// 行结构（raw_messages 数组，按时间序）：user → assistant(+tool_calls) → tool(结果) → ...。
/// 末尾停在"assistant 带工具调用"且之后无工具结果/用户回应，说明该调用在等用户：
/// 提问类工具（AskUserQuestion）→ "user"；其余工具 → "permission"（等批准）。
fn interaction_awaiting(value: &Value) -> Option<&'static str> {
    let items = value.get("raw_messages")?.as_array()?;
    let last = items.last()?;
    if last.get("role").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    let calls = last.get("tool_calls")?.as_array()?;
    if calls.is_empty() {
        return None;
    }
    let names = extract_tool_call_names(value);
    let asking = names
        .iter()
        .any(|name| name.to_ascii_lowercase().contains("askuser"));
    Some(if asking { "user" } else { "permission" })
}

/// 真实数据库冒烟验证（#[ignore]，需本机安装 Trae CN）
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "需要本机安装 Trae CN；用 `cargo test trae_cipher -- --ignored --nocapture` 验证真实数据"]
    fn real_database_smoke() {
        let titles = load_titles().expect("标题读取失败");
        println!("[smoke] 官方标题条数: {}", titles.len());
        assert!(!titles.is_empty(), "应至少解析出一个会话标题");
        let Some((session, messages)) = read_latest_messages(5) else {
            panic!("应能读取最新会话消息");
        };
        println!("[smoke] 最新会话 {} 消息 {} 条", &session[..session.len().min(10)], messages.len());
        for message in &messages {
            println!("[smoke] {:?} {} awaiting={:?} tools={:?}", message.role, message.text.chars().take(60).collect::<String>(), message.awaiting, message.tool_calls);
        }
        assert!(!messages.is_empty(), "最新会话应有消息");
    }

    #[test]
    fn varint_and_record_roundtrip() {
        let mut data = Vec::new();
        // header: len=3, serials [15(text 1 字节), 1(int8)] => body "A" + 0x07
        data.extend_from_slice(&[3u8, 15, 1]);
        data.push(b'A');
        data.push(7);
        let columns = parse_record(&data).unwrap();
        assert_eq!(columns, vec!["A", "7"]);
    }

    #[test]
    fn create_table_columns_parses_quoted_names() {
        let sql = r#"CREATE TABLE "chat_session" ( "id" integer NOT NULL, "session_id" text NOT NULL, "title" text, "extra" text DEFAULT (strftime('%s', 'now')) )"#;
        let columns = create_table_columns(sql).unwrap();
        assert_eq!(columns[0], "id");
        assert_eq!(columns[1], "session_id");
        assert_eq!(columns[2], "title");
        assert_eq!(columns[3], "extra");
    }

    #[test]
    fn hex_decode_rejects_short_key() {
        assert!(hex_decode("abcd").is_none());
        assert!(hex_decode(KEY_HEX).is_some());
    }

    #[test]
    fn extract_message_text_picks_user_and_assistant_prose() {
        let raw = r#"{"raw_messages":[
            {"role":"assistant","content":[{"type":"text","text":""}],"tool_calls":[{"function_call":{"name":"Edit"}}]},
            {"role":"tool","content":[{"type":"text","text":"Edit applied"}]},
            {"role":"assistant","content":[{"type":"text","text":"已完成修改"}]}
        ]}"#;
        let (role, text) = extract_message_text(raw).unwrap();
        assert_eq!(role, "assistant");
        assert_eq!(text, "已完成修改");

        let user = r#"{"raw_messages":[{"role":"user","content":[{"type":"text","text":"你好"},{"type":"image_url"}]}]}"#;
        let (role, text) = extract_message_text(user).unwrap();
        assert_eq!(role, "user");
        assert_eq!(text, "你好");
    }

    #[test]
    fn extract_message_text_rejects_invalid_json() {
        assert!(extract_message_text("not json").is_none());
        assert!(extract_message_text(r#"{"raw_messages":[{"role":"tool","content":[]}]}"#).is_none());
    }

    #[test]
    fn interaction_awaiting_detects_question_and_pending_call() {
        // 末尾停在 AskUserQuestion 工具调用：等待用户回答
        let question = r#"{"raw_messages":[
            {"role":"user","content":[{"type":"text","text":"继续吗"}]},
            {"role":"assistant","content":[{"type":"text","text":"请选择方案"}],"tool_calls":[{"function_call":{"name":"AskUserQuestion"}}]}
        ]}"#;
        let value: Value = serde_json::from_str(question).unwrap();
        assert_eq!(interaction_awaiting(&value), Some("user"));

        // 末尾停在普通工具调用且无 tool 结果：等待权限批准
        let pending = r#"{"raw_messages":[
            {"role":"assistant","content":[{"type":"text","text":"开始修改"}],"tool_calls":[{"function_call":{"name":"Shell"}}]}
        ]}"#;
        let value: Value = serde_json::from_str(pending).unwrap();
        assert_eq!(interaction_awaiting(&value), Some("permission"));

        // 工具结果已回写：无等待
        let resolved = r#"{"raw_messages":[
            {"role":"assistant","tool_calls":[{"function_call":{"name":"Shell"}}]},
            {"role":"tool","content":[{"type":"text","text":"exit 0"}]},
            {"role":"assistant","content":[{"type":"text","text":"完成"}]}
        ]}"#;
        let value: Value = serde_json::from_str(resolved).unwrap();
        assert_eq!(interaction_awaiting(&value), None);

        // 末尾是用户消息（用户已回应）：无等待
        let answered = r#"{"raw_messages":[
            {"role":"assistant","tool_calls":[{"function_call":{"name":"AskUserQuestion"}}]},
            {"role":"user","content":[{"type":"text","text":"选方案A"}]}
        ]}"#;
        let value: Value = serde_json::from_str(answered).unwrap();
        assert_eq!(interaction_awaiting(&value), None);
    }

    #[test]
    fn extract_tool_call_names_collects_function_names() {
        let raw = r#"{"raw_messages":[
            {"role":"assistant","tool_calls":[{"function_call":{"name":"Edit"}},{"function":{"name":"Grep"}}]},
            {"role":"tool"}
        ]}"#;
        let value: Value = serde_json::from_str(raw).unwrap();
        assert_eq!(extract_tool_call_names(&value), vec!["Edit".to_owned(), "Grep".to_owned()]);
        assert!(extract_tool_call_names(&Value::Null).is_empty());
    }

    #[test]
    fn invalidate_message_cache_keeps_titles_cache() {
        {
            let mut titles = titles_cache().lock().unwrap();
            *titles = Some((Instant::now(), HashMap::from([("session".to_owned(), "标题".to_owned())])));
        }
        {
            let mut messages = message_cache().lock().unwrap();
            *messages = Some((Instant::now(), "session".to_owned(), Vec::new()));
        }
        invalidate_message_cache();
        assert!(message_cache().lock().unwrap().is_none(), "消息缓存应被清空");
        let titles = titles_cache().lock().unwrap();
        assert!(titles.is_some(), "标题缓存应保留");
        assert_eq!(titles.as_ref().unwrap().1.get("session").map(String::as_str), Some("标题"));
        drop(titles);
        // 清场，避免污染同进程内的其它用例
        *titles_cache().lock().unwrap() = None;
    }

    #[test]
    fn compact_text_flattens_and_truncates() {
        let text = compact_text("第一行\n\n第二行\r\n第三行");
        assert_eq!(text, "第一行 ⏎ 第二行 ⏎ 第三行");
        let long = compact_text(&"x".repeat(300));
        assert_eq!(long.chars().count(), MESSAGE_TEXT_LIMIT);
    }
}
