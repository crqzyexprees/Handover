//! Appearance (see GLOSSARY.md): the user's Theme and the Themes they
//! imported from other terminals' theme files. Kept in the app's settings,
//! never in (team-shared) Project Settings. The app parses theme files and
//! picks colors; this only checks the shape so a bad save can't break the
//! settings file.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Key under which Appearance lives in the app's settings.
pub const APPEARANCE_KEY: &str = "appearance";

/// More than anyone imports by hand; keeps the settings file small.
pub const MAX_IMPORTED_THEMES: usize = 200;
const MAX_TEXT_LEN: usize = 120;

/// The color slots a Theme may set (xterm.js theme names).
const COLOR_KEYS: [&str; 22] = [
    "background",
    "foreground",
    "cursor",
    "cursorAccent",
    "selectionBackground",
    "selectionForeground",
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "brightBlack",
    "brightRed",
    "brightGreen",
    "brightYellow",
    "brightBlue",
    "brightMagenta",
    "brightCyan",
    "brightWhite",
];

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct Appearance {
    /// Id of the chosen Theme; none means the app's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(default)]
    pub imported_themes: Vec<ImportedTheme>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ImportedTheme {
    pub id: String,
    pub name: String,
    /// Color slot → `#rrggbb`.
    pub colors: BTreeMap<String, String>,
}

impl Appearance {
    /// The saved Appearance; anything missing or unreadable is the default.
    pub fn from_app_config(app_config: &Value) -> Self {
        app_config
            .get(APPEARANCE_KEY)
            .and_then(|v| serde_json::from_value::<Self>(v.clone()).ok())
            .filter(|a| a.validate().is_ok())
            .unwrap_or_default()
    }

    /// Why this can't be saved, in words for the user.
    pub fn validate(&self) -> Result<(), String> {
        if let Some(id) = &self.theme {
            check_text("Theme id", id)?;
        }
        if self.imported_themes.len() > MAX_IMPORTED_THEMES {
            return Err(format!(
                "At most {MAX_IMPORTED_THEMES} imported themes can be kept"
            ));
        }
        let mut ids = std::collections::HashSet::new();
        for theme in &self.imported_themes {
            check_text("Theme id", &theme.id)?;
            check_text("Theme name", &theme.name)?;
            if !ids.insert(theme.id.as_str()) {
                return Err(format!("Two imported themes have the id {:?}", theme.id));
            }
            for slot in ["background", "foreground"] {
                if !theme.colors.contains_key(slot) {
                    return Err(format!("Theme {:?} has no {slot} color", theme.name));
                }
            }
            for (slot, color) in &theme.colors {
                if !COLOR_KEYS.contains(&slot.as_str()) {
                    return Err(format!("Theme {:?}: unknown color {slot:?}", theme.name));
                }
                if !is_hex_color(color) {
                    return Err(format!(
                        "Theme {:?}: {slot} must be a #rrggbb color, not {color:?}",
                        theme.name
                    ));
                }
            }
        }
        Ok(())
    }
}

fn check_text(what: &str, text: &str) -> Result<(), String> {
    if text.trim().is_empty() || text.chars().count() > MAX_TEXT_LEN {
        return Err(format!("{what} must be 1 to {MAX_TEXT_LEN} characters"));
    }
    if text.chars().any(char::is_control) {
        return Err(format!("{what} can't contain control characters"));
    }
    Ok(())
}

fn is_hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn theme(colors: Value) -> Value {
        json!({ "theme": "imported:x", "imported_themes": [
            { "id": "imported:x", "name": "X", "colors": colors }
        ]})
    }

    #[test]
    fn missing_or_broken_appearance_is_the_default() {
        assert_eq!(
            Appearance::from_app_config(&json!({})),
            Appearance::default()
        );
        let broken = json!({ APPEARANCE_KEY: { "theme": 7 } });
        assert_eq!(Appearance::from_app_config(&broken), Appearance::default());
    }

    #[test]
    fn saved_appearance_round_trips() {
        let saved = theme(json!({ "background": "#000000", "foreground": "#DDDDDD" }));
        let appearance: Appearance = serde_json::from_value(saved.clone()).unwrap();
        assert_eq!(appearance.validate(), Ok(()));
        let app_config = json!({ APPEARANCE_KEY: saved });
        assert_eq!(Appearance::from_app_config(&app_config), appearance);
    }

    #[test]
    fn bad_themes_are_refused() {
        for colors in [
            json!({ "background": "#000000" }),
            json!({ "background": "#000000", "foreground": "red" }),
            json!({ "background": "#000000", "foreground": "#fff" }),
            json!({ "background": "#000000", "foreground": "#ffffff", "tab": "#ffffff" }),
        ] {
            let a: Appearance = serde_json::from_value(theme(colors.clone())).unwrap();
            assert!(a.validate().is_err(), "{colors}");
        }
        let twice: Appearance = serde_json::from_value(json!({ "imported_themes": [
            { "id": "a", "name": "A", "colors": { "background": "#000000", "foreground": "#ffffff" } },
            { "id": "a", "name": "B", "colors": { "background": "#000000", "foreground": "#ffffff" } },
        ]}))
        .unwrap();
        assert!(twice.validate().is_err());
    }
}
