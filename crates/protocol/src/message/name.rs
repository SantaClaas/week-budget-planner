//! A name a person gave, an activity's or a device's: trimmed, and 1 to 60 characters, counted as
//! code points, the way the app and the database's `length()` count them.

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// The most characters (code points) a name can have.
const MAX_CHARACTERS: usize = 60;

/// Whether JavaScript's `trim()` removes the character: its white space and line terminators,
/// which aren't quite Rust's (`U+FEFF` is one, `U+0085` isn't).
fn is_trimmed_by_javascript(character: char) -> bool {
    matches!(
        character,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Name(Box<str>);

/// Why a value isn't a `Name`: the rule it broke.
#[derive(Debug, Error)]
#[error("not a name, trimmed and 1 to 60 characters")]
pub(crate) struct InvalidName;

impl TryFrom<String> for Name {
    type Error = InvalidName;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let is_trimmed = text.trim_matches(is_trimmed_by_javascript) == text;
        let characters = text.chars().count();
        if !is_trimmed || !(1..=MAX_CHARACTERS).contains(&characters) {
            return Err(InvalidName);
        }

        Ok(Self(text.into()))
    }
}

impl From<Name> for String {
    fn from(name: Name) -> Self {
        name.0.into()
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn keeps_a_trimmed_name_of_1_to_60_characters() {
        for name in ["Gym", "a", &"🦊".repeat(60), "Work\u{85}"] {
            assert!(Name::try_from(name.to_owned()).is_ok(), "{name:?}");
        }

        for name in ["", " Gym", "Gym\n", "\u{feff}Gym", &"🦊".repeat(61)] {
            assert!(Name::try_from(name.to_owned()).is_err(), "{name:?}");
        }
    }
}
