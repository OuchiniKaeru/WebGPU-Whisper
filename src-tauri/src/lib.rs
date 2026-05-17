use enigo::{
    Direction::{Click, Press, Release},
    Enigo, Key, Keyboard, Settings,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use futures_util::StreamExt;
use serde::Serialize;
use std::{
    fs::File,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    thread,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, RunEvent, WindowEvent,
};
use tokio::io::AsyncWriteExt;

struct ModelServerState {
    base_url: String,
}

#[derive(Serialize)]
struct ModelStoreInfo {
    model_dir: String,
    model_url: String,
    model_root_url: String,
}

#[derive(Serialize)]
struct ModelDownloadSummary {
    model_dir: String,
    model_url: String,
    model_root_url: String,
    downloaded: Vec<String>,
    skipped: Vec<String>,
}

#[tauri::command]
fn model_store_info(
    app: tauri::AppHandle,
    server: tauri::State<ModelServerState>,
    model_id: String,
) -> Result<ModelStoreInfo, String> {
    let model_dir = model_dir(&app, &model_id)?;
    Ok(ModelStoreInfo {
        model_dir: model_dir.to_string_lossy().to_string(),
        model_url: model_url(&server.base_url, &model_id),
        model_root_url: model_root_url(&server.base_url),
    })
}

#[tauri::command]
async fn ensure_model_files(
    app: tauri::AppHandle,
    server: tauri::State<'_, ModelServerState>,
    model_id: String,
    profile: String,
) -> Result<ModelDownloadSummary, String> {
    let model_dir = model_dir(&app, &model_id)?;
    tokio::fs::create_dir_all(&model_dir)
        .await
        .map_err(|error| error.to_string())?;

    let files = model_files(&profile);
    let client = reqwest::Client::new();
    let mut downloaded = Vec::new();
    let mut skipped = Vec::new();

    for file in files {
        let target = model_dir.join(file);
        if target.exists() {
            skipped.push(file.to_string());
            continue;
        }

        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|error| error.to_string())?;
        }

        let url = format!(
            "https://huggingface.co/{}/resolve/main/{}",
            model_id,
            file.replace('\\', "/")
        );
        download_file(&client, &url, &target).await?;
        downloaded.push(file.to_string());
    }

    Ok(ModelDownloadSummary {
        model_dir: model_dir.to_string_lossy().to_string(),
        model_url: model_url(&server.base_url, &model_id),
        model_root_url: model_root_url(&server.base_url),
        downloaded,
        skipped,
    })
}

#[tauri::command]
async fn paste_to_active_window(app: tauri::AppHandle, text: String) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("main window not found")?;

    let was_minimized = window.is_minimized().unwrap_or(false);
    let was_visible = window.is_visible().unwrap_or(true);

    if !was_minimized {
        window.minimize().map_err(|e| e.to_string())?;
    }
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;

    app.clipboard()
        .write_text(text)
        .map_err(|e| format!("failed to write clipboard: {e}"))?;

    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    enigo.key(Key::Control, Press).map_err(|e| e.to_string())?;
    enigo.key(Key::Unicode('v'), Click).map_err(|e| e.to_string())?;
    enigo.key(Key::Control, Release).map_err(|e| e.to_string())?;

    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    if !was_minimized {
        window.unminimize().map_err(|e| e.to_string())?;
    }
    if was_visible {
        window.set_focus().map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn model_dir(app: &tauri::AppHandle, model_id: &str) -> Result<PathBuf, String> {
    let app_data = app.path().app_data_dir().map_err(|error| error.to_string())?;
    Ok(app_data.join("models").join(model_id))
}

fn model_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app_data = app.path().app_data_dir().map_err(|error| error.to_string())?;
    Ok(app_data.join("models"))
}

fn model_url(base_url: &str, model_id: &str) -> String {
    format!("{}/models/{}/", base_url.trim_end_matches('/'), model_id)
}

fn model_root_url(base_url: &str) -> String {
    format!("{}/models/", base_url.trim_end_matches('/'))
}

fn model_files(profile: &str) -> Vec<&'static str> {
    let mut files = vec![
        "added_tokens.json",
        "config.json",
        "generation_config.json",
        "merges.txt",
        "normalizer.json",
        "preprocessor_config.json",
        "quantize_config.json",
        "special_tokens_map.json",
        "tokenizer.json",
        "tokenizer_config.json",
        "vocab.json",
    ];

    match profile {
        "webgpu" | "q4" => {
            files.extend([
                "onnx/encoder_model_q4.onnx",
                "onnx/decoder_model_merged_q4.onnx",
            ]);
        }
        "wasm" | "q8" => {
            files.extend([
                "onnx/encoder_model_quantized.onnx",
                "onnx/decoder_model_merged_quantized.onnx",
            ]);
        }
        _ => {
            files.extend([
                "onnx/encoder_model_q4.onnx",
                "onnx/decoder_model_merged_q4.onnx",
                "onnx/encoder_model_quantized.onnx",
                "onnx/decoder_model_merged_quantized.onnx",
            ]);
        }
    }

    files
}

async fn download_file(client: &reqwest::Client, url: &str, target: &Path) -> Result<(), String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("failed to request {url}: {error}"))?;

    if !response.status().is_success() {
        return Err(format!("failed to download {url}: {}", response.status()));
    }

    let temp = target.with_extension("download");
    let mut file = tokio::fs::File::create(&temp)
        .await
        .map_err(|error| error.to_string())?;
    let mut stream = response.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| error.to_string())?;
        file.write_all(&chunk)
            .await
            .map_err(|error| error.to_string())?;
    }

    file.flush().await.map_err(|error| error.to_string())?;
    drop(file);

    tokio::fs::rename(&temp, target)
        .await
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn start_model_server(root: PathBuf) -> Result<String, String> {
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
    let address = listener.local_addr().map_err(|error| error.to_string())?;
    let base_url = format!("http://{}", address);

    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let root = root.clone();
            thread::spawn(move || {
                let _ = handle_model_request(stream, &root);
            });
        }
    });

    Ok(base_url)
}

fn handle_model_request(mut stream: TcpStream, root: &Path) -> Result<(), String> {
    let mut buffer = [0; 8192];
    let read = stream.read(&mut buffer).map_err(|error| error.to_string())?;
    let request = String::from_utf8_lossy(&buffer[..read]);
    let Some(request_line) = request.lines().next() else {
        return Ok(());
    };
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let path = parts.next().unwrap_or_default();

    if method != "GET" && method != "HEAD" {
        write_response(&mut stream, "405 Method Not Allowed", "text/plain", b"method not allowed")?;
        return Ok(());
    }

    let Some(relative) = path.strip_prefix("/models/") else {
        write_response(&mut stream, "404 Not Found", "text/plain", b"not found")?;
        return Ok(());
    };

    let decoded = percent_decode(relative.split('?').next().unwrap_or(relative));
    let requested = Path::new(&decoded);
    if requested.components().any(|component| {
        matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        write_response(&mut stream, "403 Forbidden", "text/plain", b"forbidden")?;
        return Ok(());
    }

    let file_path = root.join(requested);
    if !file_path.is_file() {
        write_response(&mut stream, "404 Not Found", "text/plain", b"not found")?;
        return Ok(());
    }

    let metadata = std::fs::metadata(&file_path).map_err(|error| error.to_string())?;
    let content_type = content_type(&file_path);
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        metadata.len(),
        content_type
    )
    .map_err(|error| error.to_string())?;

    if method == "GET" {
        let mut file = File::open(&file_path).map_err(|error| error.to_string())?;
        std::io::copy(&mut file, &mut stream).map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    write!(
        stream,
        "HTTP/1.1 {}\r\nContent-Length: {}\r\nContent-Type: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        status,
        body.len(),
        content_type
    )
    .map_err(|error| error.to_string())?;
    stream.write_all(body).map_err(|error| error.to_string())?;
    Ok(())
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(hex) = u8::from_str_radix(&value[index + 1..index + 3], 16) {
                output.push(hex);
                index += 3;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }

    String::from_utf8_lossy(&output).to_string()
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("json") => "application/json",
        Some("onnx") => "application/octet-stream",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let quit_requested = std::sync::Arc::new(AtomicBool::new(false));
    let quit_requested_clone = quit_requested.clone();
    let quit_requested_setup = quit_requested.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(move |app| {
            let root = model_root(app.handle())?;
            let base_url = start_model_server(root)?;
            app.manage(ModelServerState { base_url });

            let show_item = MenuItem::with_id(app.handle(), "show", "表示", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app.handle(), "quit", "終了", true, None::<&str>)?;
            let menu = Menu::with_items(app.handle(), &[&show_item, &quit_item])?;

            let tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("WebGPU Whisper")
                .menu(&menu)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => {
                        quit_requested_setup.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click { .. } = event {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            if window.is_visible().unwrap_or(true) {
                                let _ = window.hide();
                            } else {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                    }
                })
                .build(app.handle())?;

            let _ = tray;

            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !quit_requested_clone.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            model_store_info,
            ensure_model_files,
            paste_to_active_window
        ])
        .build(tauri::generate_context!())
        .expect("error while building WebGPU Whisper")
        .run(move |_app_handle, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                if !quit_requested.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
        });
}
