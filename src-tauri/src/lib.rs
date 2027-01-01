pub mod applog;
mod covers;
mod export;
pub(crate) mod import;
mod import_clean;
mod media;
pub mod sources;
mod sync;
mod tts;

use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_sql::{Migration, MigrationKind};

/// Open the folder holding the app's SQLite database (all library data and
/// downloaded chapter content lives there) in the OS file manager.
#[cfg(not(target_os = "android"))]
#[tauri::command]
fn open_data_folder(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer").arg(&dir).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&dir).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&dir).spawn();

    result.map(|_| ()).map_err(|e| e.to_string())
}

/// Android has no user-visible file manager path to reveal; the frontend
/// hides the button, this is just a guard if the command is invoked anyway.
#[cfg(target_os = "android")]
#[tauri::command]
fn open_data_folder(_app: tauri::AppHandle) -> Result<(), String> {
    Err("not supported on this platform".into())
}

/// msedge-tts verifies TLS certificates through Android's trust store via
/// rustls-platform-verifier, which panics unless it is handed the app's JNI
/// context before the first TTS network call. MainActivity.onCreate
/// (gen/android) calls this right after `super.onCreate()` has loaded the
/// Rust library; Tauri itself never exposes the JNI context to app code,
/// so a direct JNI export is the race-free way in. Two semver-distinct
/// copies of the verifier live in the dependency graph (0.7 for the
/// synthesis websocket, 0.6 via ureq for voice listing), each with its own
/// global and jni crate; initialize both from the one env Kotlin gives us.
/// The matching Kotlin component ships as an AAR wired up in
/// gen/android/app/build.gradle.kts.
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_stefan_desktop_1novel_MainActivity_initTlsVerifier(
    mut env: jni021::JNIEnv,
    _this: jni021::objects::JObject,
    context: jni021::objects::JObject,
) {
    let raw_env = env.get_raw();
    let raw_ctx = context.as_raw();

    if let Err(e) = rustls_platform_verifier_06::android::init_with_env(&mut env, context) {
        eprintln!("rustls-platform-verifier 0.6 init failed (voice-list TLS broken): {e}");
    }

    let mut env22 = unsafe { jni022::EnvUnowned::from_raw(raw_env.cast()) };
    let outcome = env22.with_env(|env| {
        let ctx22 = unsafe { jni022::objects::JObject::from_raw(env, raw_ctx.cast()) };
        rustls_platform_verifier_07::android::init_with_env(env, ctx22)
    });
    match outcome.into_outcome() {
        jni022::Outcome::Ok(()) => {}
        jni022::Outcome::Err(e) => {
            eprintln!("rustls-platform-verifier 0.7 init failed (synthesis TLS broken): {e}")
        }
        jni022::Outcome::Panic(_) => {
            eprintln!("rustls-platform-verifier 0.7 init panicked (synthesis TLS broken)")
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Both of rustls's crypto backends are feature-enabled through
    // dependency unification (ring via reqwest's rustls-tls, aws-lc-rs via
    // msedge-tts), and rustls refuses to auto-pick when both are present;
    // the TTS websocket would panic at its first connect. Pin ring; an Err
    // only means a provider is already installed, which is fine.
    let _ = rustls::crypto::ring::default_provider().install_default();

    let migrations = vec![
        Migration {
            version: 1,
            description: "initial schema",
            sql: include_str!("../migrations/001_init.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "track last read time for the recents list",
            sql: "ALTER TABLE novels ADD COLUMN last_read_at TEXT;",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "track newly-discovered chapters for the library badge",
            sql: "ALTER TABLE novels ADD COLUMN new_chapters_count INTEGER NOT NULL DEFAULT 0;",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "collections for organizing the library",
            sql: "CREATE TABLE IF NOT EXISTS collections (
                      id INTEGER PRIMARY KEY AUTOINCREMENT,
                      name TEXT NOT NULL UNIQUE
                  );
                  CREATE TABLE IF NOT EXISTS novel_collections (
                      novel_id INTEGER NOT NULL REFERENCES novels (id) ON DELETE CASCADE,
                      collection_id INTEGER NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
                      PRIMARY KEY (novel_id, collection_id)
                  );",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            // Sync clock, set only when a real position is saved. last_read_at
            // can't be the clock: touchLastRead bumps it on merely opening a
            // reader, which would let a stale position win the sync merge.
            description: "position timestamp for device sync",
            sql: "ALTER TABLE novels ADD COLUMN position_updated_at TEXT;",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 6,
            // Which chapters have Edge audio pre-cached for offline, at which
            // voice/rate/pitch. Device-local, never synced.
            description: "offline audio-download manifest",
            sql: "CREATE TABLE IF NOT EXISTS audio_downloads (
                      chapter_id INTEGER PRIMARY KEY REFERENCES chapters (id) ON DELETE CASCADE,
                      novel_id INTEGER NOT NULL REFERENCES novels (id) ON DELETE CASCADE,
                      voice TEXT NOT NULL,
                      rate INTEGER NOT NULL,
                      pitch INTEGER NOT NULL,
                      bytes INTEGER NOT NULL,
                      segments INTEGER NOT NULL,
                      created_at TEXT NOT NULL DEFAULT (datetime('now'))
                  );
                  CREATE INDEX IF NOT EXISTS idx_audio_downloads_novel
                      ON audio_downloads (novel_id);",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 7,
            // Removal tombstones. Without them a sync doc can only say which
            // novels a device has, so any other device still listing a novel
            // adds it straight back after you remove it.
            description: "deletion tombstones for device sync",
            sql: "CREATE TABLE IF NOT EXISTS deletions (
                      source_id TEXT NOT NULL,
                      novel_url TEXT NOT NULL,
                      deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
                      PRIMARY KEY (source_id, novel_url)
                  );",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 8,
            // chapter_idx rather than a chapter id, so backups can restore them.
            description: "reader bookmarks",
            sql: "CREATE TABLE IF NOT EXISTS bookmarks (
                      id INTEGER PRIMARY KEY AUTOINCREMENT,
                      novel_id INTEGER NOT NULL REFERENCES novels (id) ON DELETE CASCADE,
                      chapter_idx INTEGER NOT NULL,
                      segment INTEGER NOT NULL,
                      excerpt TEXT NOT NULL DEFAULT '',
                      created_at TEXT NOT NULL DEFAULT (datetime('now')),
                      UNIQUE (novel_id, chapter_idx, segment)
                  );",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 9,
            description: "original file for books downloaded from book sources",
            sql: "ALTER TABLE novels ADD COLUMN book_file TEXT;",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 10,
            // Per-book look on the shelf view; NULL = automatic.
            description: "shelf view appearance",
            sql: "ALTER TABLE novels ADD COLUMN shelf_cover TEXT;
                  ALTER TABLE novels ADD COLUMN shelf_mode TEXT;
                  ALTER TABLE novels ADD COLUMN shelf_color TEXT;",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 11,
            // Images for custom spines, decorations and shelf themes.
            description: "shelf images",
            sql: "ALTER TABLE novels ADD COLUMN shelf_spine TEXT;
                  CREATE TABLE IF NOT EXISTS shelf_assets (
                      id TEXT PRIMARY KEY,
                      kind TEXT NOT NULL,
                      name TEXT NOT NULL DEFAULT '',
                      data TEXT NOT NULL,
                      created_at TEXT NOT NULL DEFAULT (datetime('now'))
                  );",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 12,
            // Word counts for totals/time left; hidden paragraphs are skipped
            // in the reader and by TTS (chapter_idx NULL = whole book).
            description: "word counts and hidden paragraphs",
            sql: "ALTER TABLE chapters ADD COLUMN word_count INTEGER;
                  CREATE TABLE IF NOT EXISTS hidden_paragraphs (
                      id INTEGER PRIMARY KEY AUTOINCREMENT,
                      novel_id INTEGER NOT NULL REFERENCES novels (id) ON DELETE CASCADE,
                      chapter_idx INTEGER,
                      text TEXT NOT NULL,
                      created_at TEXT NOT NULL DEFAULT (datetime('now'))
                  );
                  CREATE INDEX IF NOT EXISTS idx_hidden_novel ON hidden_paragraphs (novel_id);",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 13,
            description: "reading status and rating",
            sql: "ALTER TABLE novels ADD COLUMN read_status TEXT;
                  ALTER TABLE novels ADD COLUMN rating INTEGER;",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 14,
            // Downloads made before this have one voice, hence the ''.
            description: "second voice for dialogue",
            sql: "ALTER TABLE novels ADD COLUMN tts_dialogue_voice TEXT;
                  ALTER TABLE audio_downloads ADD COLUMN dialogue_voice TEXT NOT NULL DEFAULT '';",
            kind: MigrationKind::Up,
        },
    ];

    tauri::Builder::default()
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:novel.db", migrations)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(sources::SourceRegistry::new())
        .manage(media::MediaState(Mutex::new(None)))
        .setup(|app| {
            if let Ok(dir) = app.path().app_data_dir() {
                applog::init(dir.join("logs"));
            }
            applog::write("info", "app", concat!("started v", env!("CARGO_PKG_VERSION")));
            let handle = app.handle().clone();
            std::thread::spawn(move || tts::adopt_legacy_downloads(&handle));
            // Media keys are a nice-to-have; never block startup on them
            // (WebKitGTK/MPRIS quirks on Linux, see implementation.md §1).
            if let Err(e) = media::init(app.handle()) {
                applog::error("media", &format!("media session init failed: {e}"));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sources::list_sources,
            sources::search_novels,
            sources::get_novel_details,
            sources::get_chapter_content,
            sources::get_chapter_content_inline,
            sources::add_book,
            sources::read_book_file,
            tts::list_voices,
            tts::synthesize,
            tts::cache_segments,
            tts::clear_tts_cache,
            tts::test_edge_tts,
            media::media_update,
            open_data_folder,
            import::import_local_novel,
            export::export_novel,
            sync::sync_get,
            sync::sync_put,
            covers::search_covers,
            covers::fetch_image,
            applog::log_write,
            applog::log_read,
            applog::log_clear,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
