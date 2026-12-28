//! SQLite persistence for the todo app. TSX owns the UI and business flow;
//! this crate only turns todo operations into durable rows.

use std::{
    collections::HashMap,
    fmt::Display,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use nsh_core::prelude::*;
use nsh_core::storage::Storage;
use sqlx::{
    FromRow, SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};

const DATABASE_FILE: &str = "todos.sqlite3";
const TEST_DATABASE_KEY: &str = "todo-native.test-database";
const TEST_DATABASE_DIR: &str = "todo-nsh-bdd";
const MAX_PRIORITY: i64 = 7;
const SCHEMA: &str = include_str!("../migrations/0001_init.sql");

static POOLS: OnceLock<Mutex<HashMap<PathBuf, SqlitePool>>> = OnceLock::new();

/// A todo item stored in SQLite.
#[derive(Debug, Clone, PartialEq, FromRow, JsObject)]
pub struct Todo {
    /// The database id.
    pub id: i64,
    /// The short title shown in lists.
    pub title: String,
    /// The Markdown body shown in the detail panel.
    pub body: String,
    /// Priority from 0 (lowest) to 7 (highest).
    pub priority: i64,
    /// `todo` or `done`.
    pub status: String,
    /// Creation time in Unix milliseconds.
    pub created_at: i64,
    /// Last edit time in Unix milliseconds.
    pub updated_at: i64,
    /// Completion time in Unix milliseconds, or `null` for an active todo.
    pub completed_at: Option<i64>,
}

/// Persistent todo operations exposed to TSX.
#[module]
pub struct Todos;

#[module]
impl Todos {
    /// Lists active todos, highest priority first.
    pub async fn list_todos() -> Result<Vec<Todo>, String> {
        let pool = app_pool().await?;
        list_active(&pool).await
    }

    /// Lists completed todos, most recently completed first.
    pub async fn list_done() -> Result<Vec<Todo>, String> {
        let pool = app_pool().await?;
        list_completed(&pool).await
    }

    /// Finds one todo by id, or `null` when it does not exist.
    pub async fn get_todo(id: i64) -> Result<Option<Todo>, String> {
        let pool = app_pool().await?;
        find(&pool, id).await
    }

    /// Creates an active todo and returns the stored row.
    pub async fn create_todo(title: String, body: String, priority: i64) -> Result<Todo, String> {
        let pool = app_pool().await?;
        create(&pool, &title, &body, priority).await
    }

    /// Updates an active todo and returns the stored row.
    pub async fn update_todo(
        id: i64,
        title: String,
        body: String,
        priority: i64,
    ) -> Result<Todo, String> {
        let pool = app_pool().await?;
        update(&pool, id, &title, &body, priority).await
    }

    /// Marks an active todo as completed and returns it.
    pub async fn complete_todo(id: i64) -> Result<Todo, String> {
        let pool = app_pool().await?;
        complete(&pool, id).await
    }

    /// Copies a completed todo into a new active todo, keeping the original.
    pub async fn redo_todo(id: i64) -> Result<Todo, String> {
        let pool = app_pool().await?;
        redo(&pool, id).await
    }

    /// Deletes a todo; `false` means it was already gone.
    pub async fn delete_todo(id: i64) -> Result<bool, String> {
        let pool = app_pool().await?;
        delete(&pool, id).await
    }
}

#[native_module("todo-native")]
fn native(registry: &mut Registry) {
    registry.module::<Todos>();
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

fn message(error: impl Display) -> String {
    error.to_string()
}

fn normalize_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("待办标题不能为空".to_owned());
    }
    Ok(title.to_owned())
}

fn normalize_priority(priority: i64) -> i64 {
    priority.clamp(0, MAX_PRIORITY)
}

fn database_path() -> Result<PathBuf, String> {
    if let Some(directory) = nsh_core::data_dir() {
        fs::create_dir_all(&directory).map_err(message)?;
        return Ok(directory.join(DATABASE_FILE));
    }

    // Headless `nsh test` engines intentionally have no data directory. The
    // test storage names a file so every BDD scenario gets its own real
    // SQLite database; production always takes the branch above.
    if let Some(name) = Storage::get_item(TEST_DATABASE_KEY) {
        let path = Path::new(&name);
        if path.components().count() != 1 {
            return Err("测试数据库文件名不合法".to_owned());
        }
        let directory = std::env::temp_dir().join(TEST_DATABASE_DIR);
        fs::create_dir_all(&directory).map_err(message)?;
        return Ok(directory.join(path));
    }

    Err("NSH 数据目录不可用".to_owned())
}

async fn connect(path: &Path) -> Result<SqlitePool, String> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(message)?;
    migrate(&pool).await?;
    Ok(pool)
}

async fn migrate(pool: &SqlitePool) -> Result<(), String> {
    sqlx::raw_sql(SCHEMA).execute(pool).await.map_err(message)?;
    Ok(())
}

async fn app_pool() -> Result<SqlitePool, String> {
    let path = database_path()?;
    let existing = {
        let pools = pools().lock().map_err(message)?;
        pools.get(&path).cloned()
    };
    if let Some(pool) = existing {
        return Ok(pool);
    }

    let pool = connect(&path).await?;
    let mut pools = pools().lock().map_err(message)?;
    if let Some(existing) = pools.get(&path) {
        return Ok(existing.clone());
    }
    pools.insert(path, pool.clone());
    Ok(pool)
}

fn pools() -> &'static Mutex<HashMap<PathBuf, SqlitePool>> {
    POOLS.get_or_init(|| Mutex::new(HashMap::new()))
}

const TODO_COLUMNS: &str =
    "id, title, body, priority, status, created_at, updated_at, completed_at";

async fn list_active(pool: &SqlitePool) -> Result<Vec<Todo>, String> {
    sqlx::query_as::<_, Todo>(&format!(
        "SELECT {TODO_COLUMNS}
         FROM todos
         WHERE status = 'todo'
         ORDER BY priority DESC, created_at DESC, id DESC"
    ))
    .fetch_all(pool)
    .await
    .map_err(message)
}

async fn list_completed(pool: &SqlitePool) -> Result<Vec<Todo>, String> {
    sqlx::query_as::<_, Todo>(&format!(
        "SELECT {TODO_COLUMNS}
         FROM todos
         WHERE status = 'done'
         ORDER BY completed_at DESC, id DESC"
    ))
    .fetch_all(pool)
    .await
    .map_err(message)
}

async fn find(pool: &SqlitePool, id: i64) -> Result<Option<Todo>, String> {
    sqlx::query_as::<_, Todo>(&format!("SELECT {TODO_COLUMNS} FROM todos WHERE id = ?"))
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(message)
}

async fn require(pool: &SqlitePool, id: i64) -> Result<Todo, String> {
    find(pool, id).await?.ok_or_else(|| "待办不存在".to_owned())
}

async fn create(pool: &SqlitePool, title: &str, body: &str, priority: i64) -> Result<Todo, String> {
    let title = normalize_title(title)?;
    let priority = normalize_priority(priority);
    let now = now_ms();
    let result = sqlx::query(
        "INSERT INTO todos (title, body, priority, status, created_at, updated_at)
         VALUES (?, ?, ?, 'todo', ?, ?)",
    )
    .bind(title)
    .bind(body)
    .bind(priority)
    .bind(now)
    .bind(now)
    .execute(pool)
    .await
    .map_err(message)?;
    require(pool, result.last_insert_rowid()).await
}

async fn update(
    pool: &SqlitePool,
    id: i64,
    title: &str,
    body: &str,
    priority: i64,
) -> Result<Todo, String> {
    let title = normalize_title(title)?;
    let priority = normalize_priority(priority);
    let now = now_ms();
    let result = sqlx::query(
        "UPDATE todos
         SET title = ?, body = ?, priority = ?, updated_at = ?
         WHERE id = ? AND status = 'todo'",
    )
    .bind(title)
    .bind(body)
    .bind(priority)
    .bind(now)
    .bind(id)
    .execute(pool)
    .await
    .map_err(message)?;
    if result.rows_affected() == 0 {
        return Err("待办不存在或已完成".to_owned());
    }
    require(pool, id).await
}

async fn complete(pool: &SqlitePool, id: i64) -> Result<Todo, String> {
    let now = now_ms();
    let result = sqlx::query(
        "UPDATE todos
         SET status = 'done', completed_at = ?, updated_at = ?
         WHERE id = ? AND status = 'todo'",
    )
    .bind(now)
    .bind(now)
    .bind(id)
    .execute(pool)
    .await
    .map_err(message)?;
    if result.rows_affected() == 0 {
        return Err("待办不存在或已完成".to_owned());
    }
    require(pool, id).await
}

async fn redo(pool: &SqlitePool, id: i64) -> Result<Todo, String> {
    let source = require(pool, id).await?;
    if source.status != "done" {
        return Err("只能重做已完成的待办".to_owned());
    }
    let now = now_ms();
    let mut transaction = pool.begin().await.map_err(message)?;
    let result = sqlx::query(
        "INSERT INTO todos (title, body, priority, status, created_at, updated_at)
         VALUES (?, ?, ?, 'todo', ?, ?)",
    )
    .bind(&source.title)
    .bind(&source.body)
    .bind(source.priority)
    .bind(now)
    .bind(now)
    .execute(&mut *transaction)
    .await
    .map_err(message)?;
    transaction.commit().await.map_err(message)?;
    require(pool, result.last_insert_rowid()).await
}

async fn delete(pool: &SqlitePool, id: i64) -> Result<bool, String> {
    let result = sqlx::query("DELETE FROM todos WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(message)?;
    Ok(result.rows_affected() > 0)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    static NEXT_DATABASE: AtomicU64 = AtomicU64::new(1);

    async fn memory_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        migrate(&pool).await.unwrap();
        pool
    }

    fn temp_database() -> PathBuf {
        let id = NEXT_DATABASE.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "todo-nsh-{}-{}-{}.sqlite3",
            std::process::id(),
            now_ms(),
            id
        ))
    }

    #[tokio::test]
    async fn creates_reads_updates_and_deletes_a_todo() {
        let pool = memory_pool().await;
        let created = create(&pool, "  买牛奶  ", "两盒", 3).await.unwrap();
        assert_eq!(created.title, "买牛奶");
        assert_eq!(created.body, "两盒");
        assert_eq!(created.priority, 3);
        assert_eq!(created.status, "todo");

        let updated = update(&pool, created.id, "买酸奶", "无糖", 5)
            .await
            .unwrap();
        assert_eq!(updated.title, "买酸奶");
        assert_eq!(updated.priority, 5);
        assert_eq!(find(&pool, created.id).await.unwrap(), Some(updated));

        assert!(delete(&pool, created.id).await.unwrap());
        assert_eq!(find(&pool, created.id).await.unwrap(), None);
        assert!(!delete(&pool, created.id).await.unwrap());
    }

    #[test]
    fn blank_titles_are_rejected() {
        let error = normalize_title(" \t\n ").unwrap_err();
        assert!(error.contains("不能为空"));
    }

    #[tokio::test]
    async fn priority_orders_active_todos() {
        let pool = memory_pool().await;
        create(&pool, "低优先级", "", 1).await.unwrap();
        create(&pool, "高优先级", "", 6).await.unwrap();
        create(&pool, "普通", "", 3).await.unwrap();

        let titles: Vec<_> = list_active(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|todo| todo.title)
            .collect();
        assert_eq!(titles, ["高优先级", "普通", "低优先级"]);
    }

    #[tokio::test]
    async fn completing_and_redoing_keeps_the_original_done_item() {
        let pool = memory_pool().await;
        let created = create(&pool, "写周报", "周五前", 2).await.unwrap();
        let done = complete(&pool, created.id).await.unwrap();
        assert_eq!(done.status, "done");
        assert!(done.completed_at.is_some());
        assert!(list_active(&pool).await.unwrap().is_empty());
        assert_eq!(list_completed(&pool).await.unwrap(), [done.clone()]);

        let redone = redo(&pool, created.id).await.unwrap();
        assert_ne!(redone.id, created.id);
        assert_eq!(redone.title, done.title);
        assert_eq!(redone.body, done.body);
        assert_eq!(redone.priority, done.priority);
        assert_eq!(redone.status, "todo");
        assert_eq!(list_active(&pool).await.unwrap(), [redone]);
        assert_eq!(list_completed(&pool).await.unwrap(), [done]);
    }

    #[tokio::test]
    async fn sqlite_data_survives_reopening_the_database() {
        let path = temp_database();
        {
            let pool = connect(&path).await.unwrap();
            create(&pool, "重启后仍存在", "持久化", 4).await.unwrap();
            pool.close().await;
        }
        {
            let pool = connect(&path).await.unwrap();
            let todos = list_active(&pool).await.unwrap();
            assert_eq!(todos.len(), 1);
            assert_eq!(todos[0].title, "重启后仍存在");
            assert_eq!(todos[0].priority, 4);
            pool.close().await;
        }
        let _ = fs::remove_file(path);
    }
}
