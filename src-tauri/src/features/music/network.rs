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

use serde_json::{json, Value};
use std::time::Duration;
const MAX_RESPONSE: usize = 16 * 1024 * 1024;

use crate::infrastructure::http::bounded;

/// 判断主机是否属于禁止访问的目标（SSRF 防护，S-07）：拒绝回环、内网、
/// 链路本地（含云元数据 169.254.169.254）、组播与未指定地址。
/// 注意：仅拦截字面量主机名/IP，DNS 解析后地址的二次校验见 TODO 清单。
fn blocked_host(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']);
    if host.eq_ignore_ascii_case("localhost") || host.ends_with(".localhost") {
        return true;
    }
    if let Ok(addr) = host.parse::<std::net::IpAddr>() {
        return match addr {
            std::net::IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_broadcast()
                    || v4.is_unspecified()
                    || v4.is_multicast()
            }
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || (v6.segments()[0] & 0xffc0) == 0xfe80
                    || v6
                        .to_ipv4_mapped()
                        .is_some_and(|v4| v4.is_loopback() || v4.is_private() || v4.is_link_local())
            }
        };
    }
    false
}

pub(crate) async fn fetch(client: &reqwest::Client, args: &[Value]) -> Value {
    let Some(url) = args
        .first()
        .and_then(Value::as_str)
        .and_then(|raw| reqwest::Url::parse(raw).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https"))
    else {
        return json!({"ok":false,"status":400,"body":""});
    };
    if blocked_host(url.host_str().unwrap_or_default()) {
        return json!({"ok":false,"status":400,"body":""});
    }
    fetch_url(client, &url, args.get(1).unwrap_or(&Value::Null)).await
}

async fn fetch_url(client: &reqwest::Client, url: &reqwest::Url, options: &Value) -> Value {
    let method = options["method"].as_str().unwrap_or("GET");
    let Ok(method) = reqwest::Method::from_bytes(method.as_bytes()) else {
        return json!({"ok":false,"status":400,"body":""});
    };
    let timeout = options["timeoutMs"]
        .as_f64()
        .filter(|v| v.is_finite() && *v > 0.)
        .unwrap_or(10000.)
        .min(300000.);
    let mut request = client
        .request(method.clone(), url.clone())
        .timeout(Duration::from_millis(timeout as u64));
    if let Some(headers) = options["headers"].as_object() {
        for (name, value) in headers {
            let value = super::text(value)
                .chars()
                .filter(|c| (*c as u32) <= 255)
                .collect::<String>();
            if let (Ok(name), Ok(value)) = (
                reqwest::header::HeaderName::from_bytes(name.trim().as_bytes()),
                reqwest::header::HeaderValue::from_bytes(value.as_bytes()),
            ) {
                request = request.header(name, value);
            }
        }
    }
    if method != reqwest::Method::GET && method != reqwest::Method::HEAD {
        if let Some(body) = options["body"].as_str() {
            request = request.body(body.to_owned());
        }
    }
    // Never log headers, bodies or query strings: those may contain provider credentials.
    let mut response = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            return json!({"ok":false,"status":if error.is_timeout(){408}else{0},"body":if error.is_timeout(){"timeout"}else{""}})
        }
    };
    let status = response.status().as_u16();
    match bounded(&mut response, MAX_RESPONSE).await {
        Ok(body) => {
            json!({"ok":(200..300).contains(&status),"status":status,"body":String::from_utf8_lossy(&body)})
        }
        Err(error) if error == "response too large" => {
            json!({"ok":false,"status":413,"body":"response too large"})
        }
        Err(error) if error == "timeout" => json!({"ok":false,"status":408,"body":"timeout"}),
        Err(_) => json!({"ok":false,"status":0,"body":""}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_internal_and_unsafe_hosts() {
        for host in [
            "127.0.0.1",
            "127.1.2.3",
            "localhost",
            "sub.localhost",
            "[::1]",
            "169.254.169.254",
            "10.0.0.8",
            "172.16.4.4",
            "192.168.1.1",
            "[fe80::1]",
            "[::ffff:127.0.0.1]",
            "0.0.0.0",
            "224.0.0.1",
        ] {
            assert!(blocked_host(host), "{host} should be blocked");
        }
        for host in ["example.com", "8.8.8.8", "[2606:4700::1111]", "1.1.1.1"] {
            assert!(!blocked_host(host), "{host} should be allowed");
        }
    }

    #[test]
    fn native_network_rejects_internal_targets_and_schemes() {
        tauri::async_runtime::block_on(async {
            let client = crate::infrastructure::http::client().clone();
            assert_eq!(fetch(&client, &[json!("file:///private")]).await["status"], 400);
            assert_eq!(
                fetch(&client, &[json!("http://169.254.169.254/latest/meta-data/")]).await["status"],
                400
            );
            assert_eq!(
                fetch(&client, &[json!("http://127.0.0.1:9224/json")]).await["status"],
                400
            );
            assert_eq!(fetch(&client, &[json!("http://localhost:1/")]).await["status"], 400);
        });
    }

    #[test]
    fn native_network_preserves_utf8_redirect_limits_and_scheme_validation() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let thread = std::thread::spawn(move || {
            for _ in 0..3 {
                let request = server.recv().unwrap();
                let response = match request.url() {
                    "/redirect" => tiny_http::Response::from_string("")
                        .with_status_code(302)
                        .with_header(tiny_http::Header::from_bytes("Location", "/lyrics").unwrap()),
                    "/large" => tiny_http::Response::from_string("x".repeat(MAX_RESPONSE + 1)),
                    _ => tiny_http::Response::from_string("[00:01.00]测试歌词"),
                };
                let _ = request.respond(response);
            }
        });
        tauri::async_runtime::block_on(async {
            let client = crate::infrastructure::http::client().clone();
            // 请求执行逻辑通过 fetch_url 验证（本地服务器被 SSRF 层拦截，绕过以测行为）。
            let url = reqwest::Url::parse(&format!("{base}/redirect")).unwrap();
            let response = fetch_url(&client, &url, &Value::Null).await;
            assert_eq!(response["body"], "[00:01.00]测试歌词");
            assert_eq!(response["ok"], true);
            let url = reqwest::Url::parse(&format!("{base}/large")).unwrap();
            assert_eq!(fetch_url(&client, &url, &Value::Null).await["status"], 413);
        });
        thread.join().unwrap();
    }
}
