use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{path::Path, time::Duration};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub id: String,
    pub text: String,
    pub revision: i64,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Geometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub struct Database {
    connection: Connection,
    first_run: bool,
}

pub fn valid_pane(pane: &str) -> Result<(), String> {
    if ["todo", "inbox", "notes"].contains(&pane) {
        Ok(())
    } else {
        Err("알 수 없는 포스트잇입니다.".into())
    }
}

fn row_document(row: &rusqlite::Row<'_>) -> rusqlite::Result<Document> {
    Ok(Document {
        id: row.get(0)?,
        text: row.get(1)?,
        revision: row.get(2)?,
        updated_at: row.get(3)?,
    })
}

fn read(connection: &Connection, id: &str) -> Result<Document, String> {
    connection
        .query_row(
            "SELECT id, text, revision, updated_at FROM notes WHERE id=?1",
            [id],
            row_document,
        )
        .map_err(|error| error.to_string())
}

fn update(connection: &Connection, document: &Document, text: &str) -> Result<Document, String> {
    if document.text == text {
        return Ok(document.clone());
    }
    connection.execute("UPDATE notes SET text=?1, revision=revision+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?2", params![text, document.id]).map_err(|error| error.to_string())?;
    read(connection, &document.id)
}

fn task_body(raw: &str) -> &str {
    let mut marker = raw.trim_start_matches([' ', '\t']);
    let after_bullet = marker.strip_prefix(['-', '*', '+', '·', '•']);
    if let Some(tail) = after_bullet {
        if !tail.starts_with([' ', '\t']) {
            return raw;
        }
        marker = tail.trim_start_matches([' ', '\t']);
    }
    let bytes = marker.as_bytes();
    if bytes.first() != Some(&b'[') {
        return raw;
    }
    let end = if bytes.get(1) == Some(&b']') {
        2
    } else if bytes.len() >= 3 && b" xX".contains(&bytes[1]) && bytes[2] == b']' {
        3
    } else {
        return raw;
    };
    let following = &marker[end..];
    if after_bullet.is_none() && following.starts_with(['(', '[']) {
        return raw;
    }
    if following.starts_with([' ', '\t']) {
        &following[1..]
    } else {
        following
    }
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        let connection = Connection::open(path).map_err(|error| error.to_string())?;
        Self::initialize(connection)
    }

    fn initialize(connection: Connection) -> Result<Self, String> {
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        if version > 1 {
            return Err("더 최신 앱에서 저장한 데이터입니다. 최신 Suechup으로 열어주세요.".into());
        }
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(|error| error.to_string())?;
        connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
            CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, text TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS window_geometry (id TEXT PRIMARY KEY, x INTEGER NOT NULL, y INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS preferences (id TEXT PRIMARY KEY, pinned INTEGER NOT NULL DEFAULT 0, color TEXT);
            PRAGMA user_version=1;").map_err(|error| error.to_string())?;
        // Adding an optional preference keeps the store readable by earlier releases.
        if !connection
            .column_exists(None, "preferences", "color")
            .map_err(|error| error.to_string())?
        {
            connection
                .execute("ALTER TABLE preferences ADD COLUMN color TEXT", [])
                .map_err(|error| error.to_string())?;
        }
        Ok(Self {
            connection,
            first_run: version == 0,
        })
    }

    pub fn load(&self, id: &str, initial_text: &str) -> Result<Document, String> {
        valid_pane(id)?;
        let text = if self.first_run { initial_text } else { "" };
        self.connection
            .execute(
                "INSERT OR IGNORE INTO notes (id,text,revision,updated_at)
                 VALUES (?1,?2,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                params![id, text],
            )
            .map_err(|error| error.to_string())?;
        read(&self.connection, id)
    }

    pub fn save(
        &mut self,
        id: &str,
        text: &str,
        expected_revision: i64,
    ) -> Result<Document, String> {
        valid_pane(id)?;
        let transaction = self
            .connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let current = read(&transaction, id)?;
        if current.revision != expected_revision {
            return Err("다른 변경이 먼저 저장됐습니다. 기록을 덮어쓰지 않았어요.".into());
        }
        let updated = update(&transaction, &current, text)?;
        transaction.commit().map_err(|error| error.to_string())?;
        Ok(updated)
    }

    pub fn transfer(
        &mut self,
        source_id: &str,
        source_revision: i64,
        destination_revision: i64,
        line_from_utf16: usize,
    ) -> Result<Vec<Document>, String> {
        let destination_id = match source_id {
            "todo" => "inbox",
            "inbox" => "todo",
            _ => return Err("이 포스트잇에서는 항목을 옮길 수 없어요.".into()),
        };
        let transaction = self
            .connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let source = read(&transaction, source_id)?;
        let destination = read(&transaction, destination_id)?;
        if source.revision != source_revision || destination.revision != destination_revision {
            return Err("편집 내용이 바뀌어 이동을 취소했어요. 다시 눌러주세요.".into());
        }
        let from = utf16_to_byte(&source.text, line_from_utf16)?;
        if from > 0 && source.text.as_bytes()[from - 1] != b'\n' {
            return Err("항목 위치가 바뀌었어요. 다시 눌러주세요.".into());
        }
        let newline = source.text[from..].find('\n').map(|offset| from + offset);
        let to = newline.unwrap_or(source.text.len());
        let raw = &source.text[from..to];
        let body = task_body(raw);
        if body.trim().is_empty() {
            return Err("할 일을 먼저 적어주세요.".into());
        }
        let separator = if destination.text.is_empty() || destination.text.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        let destination_text = format!("{}{separator}- [ ] {body}", destination.text);
        let destination_updated = update(&transaction, &destination, &destination_text)?;
        let source_updated = if source_id == "inbox" {
            let range_from = if newline.is_none() && from > 0 {
                from - 1
            } else {
                from
            };
            let range_to = newline.map(|position| position + 1).unwrap_or(to);
            let mut text = source.text.clone();
            text.replace_range(range_from..range_to, "");
            update(&transaction, &source, &text)?
        } else {
            source
        };
        transaction.commit().map_err(|error| error.to_string())?;
        Ok(vec![source_updated, destination_updated])
    }

    pub fn geometry(&self, id: &str) -> Result<Option<Geometry>, String> {
        self.connection
            .query_row(
                "SELECT x,y,width,height FROM window_geometry WHERE id=?1",
                [id],
                |row| {
                    Ok(Geometry {
                        x: row.get(0)?,
                        y: row.get(1)?,
                        width: row.get(2)?,
                        height: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(|error| error.to_string())
    }
    pub fn save_geometry(&self, id: &str, geometry: &Geometry) -> Result<(), String> {
        self.connection.execute("INSERT INTO window_geometry(id,x,y,width,height) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET x=excluded.x,y=excluded.y,width=excluded.width,height=excluded.height",params![id,geometry.x,geometry.y,geometry.width,geometry.height]).map_err(|error|error.to_string())?;
        Ok(())
    }
    pub fn pinned(&self, id: &str) -> Result<bool, String> {
        self.connection
            .query_row("SELECT pinned FROM preferences WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map(|value| value.unwrap_or(false))
            .map_err(|error| error.to_string())
    }
    pub fn set_pinned(&self, id: &str, pinned: bool) -> Result<(), String> {
        self.connection.execute("INSERT INTO preferences(id,pinned) VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET pinned=excluded.pinned",params![id,pinned]).map_err(|error|error.to_string())?;
        Ok(())
    }

    pub fn color(&self, id: &str) -> Result<Option<String>, String> {
        valid_pane(id)?;
        self.connection
            .query_row("SELECT color FROM preferences WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map(|value| value.flatten())
            .map_err(|error| error.to_string())
    }

    pub fn set_color(&self, id: &str, color: &str) -> Result<(), String> {
        valid_pane(id)?;
        if color.len() != 7
            || !color.starts_with('#')
            || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("올바른 메모 색상을 선택해 주세요.".into());
        }
        self.connection
            .execute(
                "INSERT INTO preferences(id,color) VALUES (?1,?2)
                 ON CONFLICT(id) DO UPDATE SET color=excluded.color",
                params![id, color],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }
}

pub fn utf16_to_byte(text: &str, position: usize) -> Result<usize, String> {
    let mut units = 0;
    for (byte, character) in text.char_indices() {
        if units == position {
            return Ok(byte);
        }
        units += character.len_utf16();
        if units > position {
            return Err("잘못된 문자 위치입니다.".into());
        }
    }
    if units == position {
        Ok(text.len())
    } else {
        Err("항목 위치가 문서 범위를 벗어났어요.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn database() -> Database {
        Database::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }

    #[test]
    fn colors_upgrade_existing_preferences_and_leave_pins_and_notes_independent() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notes.db");
        let old = Connection::open(&path).unwrap();
        old.execute_batch(
            "CREATE TABLE preferences (id TEXT PRIMARY KEY, pinned INTEGER NOT NULL DEFAULT 0);
             INSERT INTO preferences VALUES ('notes', 1);
             PRAGMA user_version=1;",
        )
        .unwrap();
        drop(old);
        let mut db = Database::open(&path).unwrap();
        assert_eq!(db.color("notes").unwrap(), None);
        let note = db.load("notes", "첫 실행 안내").unwrap();
        assert_eq!(note.text, "");
        let saved = db.save("notes", "기존 메모", note.revision).unwrap();
        db.set_color("notes", "#6AFFF6").unwrap();
        assert!(db.pinned("notes").unwrap());
        db.set_color("inbox", "#000000").unwrap();
        db.set_pinned("inbox", true).unwrap();
        assert!(db.set_color("other", "#123456").is_err());
        for bad in ["#fff", "#12fg34", "abcdef0", "#12345600", "📝123"] {
            assert!(db.set_color("notes", bad).is_err());
        }
        drop(db);
        let db = Database::open(&path).unwrap();
        assert_eq!(db.color("notes").unwrap().as_deref(), Some("#6AFFF6"));
        assert_eq!(db.color("inbox").unwrap().as_deref(), Some("#000000"));
        assert_eq!(db.color("todo").unwrap(), None);
        assert!(db.pinned("inbox").unwrap());
        assert_eq!(db.load("notes", "").unwrap(), saved);
    }
    #[test]
    fn first_run_guides_do_not_return_after_clearing_all_panes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notes.db");
        let panes = ["inbox", "notes", "todo"];
        {
            let mut db = Database::open(&path).unwrap();
            for id in panes {
                let first = db.load(id, "처음 안내").unwrap();
                assert_eq!(first.text, "처음 안내");
                db.save(id, "", first.revision).unwrap();
                assert_eq!(db.load(id, "처음 안내").unwrap().text, "");
            }
        }
        let db = Database::open(&path).unwrap();
        for id in panes {
            assert_eq!(db.load(id, "다시 안내").unwrap().text, "");
        }
    }
    #[test]
    fn reopen_preserves_text_and_seed_does_not_overwrite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notes.db");
        {
            let mut db = Database::open(&path).unwrap();
            let first = db.load("notes", "초기 값").unwrap();
            db.save("notes", "직접 쓴 메모", first.revision).unwrap();
        }
        let db = Database::open(&path).unwrap();
        assert_eq!(db.load("notes", "새 기본값").unwrap().text, "직접 쓴 메모");
        assert_eq!(db.load("inbox", "첫 실행 안내").unwrap().text, "");
    }
    #[test]
    fn stale_save_cannot_overwrite_newer_text() {
        let mut db = database();
        let first = db.load("todo", "처음").unwrap();
        db.save("todo", "새 기록", first.revision).unwrap();
        assert!(db.save("todo", "오래된 입력", first.revision).is_err());
        assert_eq!(db.load("todo", "").unwrap().text, "새 기록");
    }
    #[test]
    fn copy_keeps_original_and_appends_an_unchecked_snapshot() {
        let mut db = database();
        let source = db.load("todo", "- [x] 한 일").unwrap();
        let target = db.load("inbox", "- [ ] 기존 항목").unwrap();
        let result = db
            .transfer("todo", source.revision, target.revision, 0)
            .unwrap();
        assert_eq!(result[0], source);
        assert_eq!(result[1].text, "- [ ] 기존 항목\n- [ ] 한 일");
    }

    #[test]
    fn shorthand_checkboxes_copy_and_move_with_formatting_intact() {
        for marker in [
            "[]", "[ ]", "[x]", "[X]", "- []", "* [ ]", "+ [x]", "· [ ]", "• [x]",
        ] {
            let mut db = database();
            let original = format!("{marker} **중요한 할 일**");
            let todo = db.load("todo", &original).unwrap();
            let inbox = db.load("inbox", "").unwrap();
            let copied = db
                .transfer("todo", todo.revision, inbox.revision, 0)
                .unwrap();
            assert_eq!(copied[0].text, original);
            assert_eq!(copied[1].text, "- [ ] **중요한 할 일**");
            let moved = db
                .transfer("inbox", copied[1].revision, copied[0].revision, 0)
                .unwrap();
            assert_eq!(moved[0].text, "");
            assert_eq!(moved[1].text, format!("{original}\n- [ ] **중요한 할 일**"));
        }
        assert_eq!(
            task_body("[x](https://example.com)"),
            "[x](https://example.com)"
        );
        assert_eq!(task_body("[x][reference]"), "[x][reference]");
    }
    #[test]
    fn move_removes_only_selected_duplicate_and_handles_utf16() {
        let mut db = database();
        let text = "😀 메모\n- [ ] 같은 일\n- [ ] 같은 일";
        let source = db.load("inbox", text).unwrap();
        let target = db.load("todo", "날짜").unwrap();
        let position = text[..text.rfind("- [ ]").unwrap()].encode_utf16().count();
        let result = db
            .transfer("inbox", source.revision, target.revision, position)
            .unwrap();
        assert_eq!(result[0].text, "😀 메모\n- [ ] 같은 일");
        assert_eq!(result[1].text, "날짜\n- [ ] 같은 일");
    }
    #[test]
    fn stale_destination_aborts_both_sides_of_a_move() {
        let mut db = database();
        let source = db.load("inbox", "- [ ] 옮길 일").unwrap();
        let target = db.load("todo", "기존").unwrap();
        db.save("todo", "더 최근 입력", target.revision).unwrap();
        assert!(db
            .transfer("inbox", source.revision, target.revision, 0)
            .is_err());
        assert_eq!(db.load("inbox", "").unwrap(), source);
        assert_eq!(db.load("todo", "").unwrap().text, "더 최근 입력");
    }
    #[test]
    fn rejects_split_surrogate_positions_and_unknown_panes() {
        assert_eq!(utf16_to_byte("😀한글", 2).unwrap(), 4);
        assert!(utf16_to_byte("😀한글", 1).is_err());
        assert!(database().load("other", "").is_err());
    }
    #[test]
    fn custom_checklist_markers_copy_as_plain_task_content() {
        assert_eq!(task_body("  *   [X] 할 일"), "할 일");
        assert_eq!(task_body("+\t[ ]\t내용"), "내용");
        assert_eq!(task_body("그냥 [ ] 문장"), "그냥 [ ] 문장");
    }
}
