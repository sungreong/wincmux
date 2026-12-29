//! Save location shared by local, SSH and Docker file downloads.
use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Asks where to save `name`. `None` means the user cancelled.
///
/// Blocks until the dialogs close, so never call it on the main or an async runtime thread.
pub(crate) fn choose(
    app: &AppHandle,
    name: &str,
    english: bool,
) -> Result<Option<PathBuf>, String> {
    choose_with(
        name,
        |directory, suggested| {
            let mut dialog = app.dialog().file().set_file_name(suggested);
            if let Some(directory) = directory {
                dialog = dialog.set_directory(directory);
            }
            dialog
                .blocking_save_file()
                .map(|path| path.into_path().map_err(|error| error.to_string()))
                .transpose()
        },
        |path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            let (message, title, ok, cancel) = if english {
                (
                    format!("A file named '{name}' already exists. Overwrite it?"),
                    "Overwrite file",
                    "Overwrite",
                    "Cancel",
                )
            } else {
                (
                    format!("'{name}' 파일이 이미 있습니다. 이 파일을 덮어쓸까요?"),
                    "파일 덮어쓰기",
                    "덮어쓰기",
                    "취소",
                )
            };
            app.dialog()
                .message(message)
                .title(title)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    ok.into(),
                    cancel.into(),
                ))
                .blocking_show()
        },
    )
}

/// The save dialog only confirms overwriting the exact path it returns. When restoring the
/// extension changes that path, an existing file there needs its own confirmation; declining
/// goes back to the save dialog, as the system prompt does.
fn choose_with(
    name: &str,
    mut pick: impl FnMut(Option<&Path>, &str) -> Result<Option<PathBuf>, String>,
    mut confirm_overwrite: impl FnMut(&Path) -> bool,
) -> Result<Option<PathBuf>, String> {
    let mut directory: Option<PathBuf> = None;
    let mut suggested = name.to_owned();
    loop {
        let Some(picked) = pick(directory.as_deref(), &suggested)? else {
            return Ok(None);
        };
        let destination = keep_extension(name, &picked);
        // An unreadable target counts as existing so it is never replaced silently.
        if destination == picked
            || !destination.try_exists().unwrap_or(true)
            || confirm_overwrite(&destination)
        {
            return Ok(Some(destination));
        }
        directory = destination.parent().map(Path::to_path_buf);
        if let Some(value) = destination.file_name().and_then(OsStr::to_str) {
            suggested = value.to_owned();
        }
    }
}

/// Restores the extension of `original` when `picked` has none, and keeps any extension the
/// user typed.
fn keep_extension(original: &str, picked: &Path) -> PathBuf {
    let (Some(suffix), Some(name)) = (
        original_suffix(original),
        picked.file_name().and_then(OsStr::to_str),
    ) else {
        return picked.to_path_buf();
    };
    let original_lower = original.to_lowercase();
    let lower = name.to_lowercase();
    if lower.ends_with(&suffix.to_lowercase()) {
        return picked.to_path_buf();
    }
    // Windows can drop just the last extension from the suggested name when known extensions
    // are hidden. The rest may still contain dots, such as "report v1.2" or "backup.tar".
    let last = &suffix[suffix.rfind('.').unwrap_or(0)..];
    let restored = if original_lower.strip_suffix(&last.to_lowercase()) == Some(lower.as_str()) {
        last
    } else if typed_extension(name) {
        return picked.to_path_buf();
    } else {
        suffix
    };
    let mut renamed = OsString::from(name.trim_end_matches('.'));
    renamed.push(restored);
    picked.with_file_name(renamed)
}

/// Extension of the source including its dot; ".tar.gz" style pairs stay together.
fn original_suffix(name: &str) -> Option<&str> {
    let (stem, extension) = split_extension(name)?;
    let start = match split_extension(stem) {
        Some((base, inner)) if inner.eq_ignore_ascii_case("tar") => base.len(),
        _ => stem.len(),
    };
    plausible_extension(extension).then(|| &name[start..])
}

/// Whether the text after the last dot reads as an extension the user chose. Digits alone are
/// dates or versions ("보고서 2026.12.29").
fn typed_extension(name: &str) -> bool {
    split_extension(name).is_some_and(|(_, extension)| {
        plausible_extension(extension) && !extension.bytes().all(|byte| byte.is_ascii_digit())
    })
}

/// Splits at the last dot; dotfiles such as ".gitignore" have no extension.
fn split_extension(name: &str) -> Option<(&str, &str)> {
    name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty())
}

/// Sentence fragments such as "1. 소개" are not extensions.
fn plausible_extension(extension: &str) -> bool {
    !extension.is_empty()
        && !extension
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn kept(original: &str, picked: &str) -> String {
        let path = keep_extension(original, &Path::new("folder.d").join(picked));
        assert_eq!(path.parent(), Some(Path::new("folder.d")));
        path.file_name().unwrap().to_str().unwrap().to_owned()
    }

    #[test]
    fn restores_a_missing_extension() {
        for (original, picked, expected) in [
            ("notes.txt", "notes", "notes.txt"),
            ("notes.txt", "renamed", "renamed.txt"),
            ("notes.txt", "renamed.", "renamed.txt"),
            ("PHOTO.JPG", "photo", "photo.JPG"),
            ("보고서.pdf", "최종 보고서", "최종 보고서.pdf"),
            ("보고서.pdf", "1. 소개", "1. 소개.pdf"),
            ("보고서.pdf", "보고서 2026.12.29", "보고서 2026.12.29.pdf"),
            ("report v1.2.pdf", "report v1.2", "report v1.2.pdf"),
            ("app.config.json", "app.config", "app.config.json"),
            ("disk.001", "other", "other.001"),
        ] {
            assert_eq!(kept(original, picked), expected, "{original} -> {picked}");
        }
    }

    #[test]
    fn keeps_tar_pairs_together() {
        for (picked, expected) in [
            ("백업.tar.gz", "백업.tar.gz"),
            ("백업.tar", "백업.tar.gz"),
            ("백업", "백업.tar.gz"),
            ("other", "other.tar.gz"),
            ("other.TAR.GZ", "other.TAR.GZ"),
            ("other.tgz", "other.tgz"),
        ] {
            assert_eq!(kept("백업.tar.gz", picked), expected, "{picked}");
        }
    }

    #[test]
    fn respects_the_extension_the_user_typed() {
        for picked in [
            "notes.txt",
            "notes.TXT",
            "notes.md",
            "메모.custom",
            "문서.한글",
            "a.7z",
        ] {
            assert_eq!(kept("notes.txt", picked), picked);
        }
    }

    #[test]
    fn leaves_names_alone_when_the_source_has_no_extension() {
        for original in ["Makefile", "라이선스", ".gitignore", "1. 소개", "name."] {
            for picked in ["copy", "copy.txt", original] {
                assert_eq!(kept(original, picked), picked, "{original} -> {picked}");
            }
        }
    }

    #[test]
    fn cancelling_never_asks_to_overwrite() {
        let result = choose_with("a.txt", |_, _| Ok(None), |_| panic!("no confirmation"));
        assert_eq!(result, Ok(None));
    }

    #[test]
    fn unchanged_path_is_not_confirmed_twice() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        fs::write(&path, "old").unwrap();
        let result = choose_with(
            "a.txt",
            |_, _| Ok(Some(path.clone())),
            |_| panic!("the save dialog already confirmed this path"),
        );
        assert_eq!(result, Ok(Some(path.clone())));
    }

    #[test]
    fn new_restored_path_needs_no_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let result = choose_with(
            "a.txt",
            |_, _| Ok(Some(dir.path().join("b"))),
            |_| panic!("nothing to overwrite"),
        );
        assert_eq!(result, Ok(Some(dir.path().join("b.txt"))));
    }

    #[test]
    fn existing_restored_path_is_confirmed() {
        let dir = tempfile::tempdir().unwrap();
        let existing = dir.path().join("b.txt");
        fs::write(&existing, "old").unwrap();
        let mut asked = Vec::new();
        let result = choose_with(
            "a.txt",
            |_, _| Ok(Some(dir.path().join("b"))),
            |path| {
                asked.push(path.to_path_buf());
                true
            },
        );
        assert_eq!(result, Ok(Some(existing.clone())));
        assert_eq!(asked, [existing]);
    }

    #[test]
    fn declining_returns_to_the_save_dialog_and_can_cancel() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("b.txt"), "old").unwrap();
        let mut opened = Vec::new();
        let result = choose_with(
            "a.txt",
            |directory, name| {
                opened.push((directory.map(Path::to_path_buf), name.to_owned()));
                Ok((opened.len() == 1).then(|| dir.path().join("b")))
            },
            |_| false,
        );
        assert_eq!(result, Ok(None));
        assert_eq!(
            opened,
            [
                (None, "a.txt".to_owned()),
                (Some(dir.path().to_path_buf()), "b.txt".to_owned()),
            ]
        );
        assert_eq!(fs::read(dir.path().join("b.txt")).unwrap(), b"old");
    }
}
