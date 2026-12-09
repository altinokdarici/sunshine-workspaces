//! Helpers for reading untyped JSON the way the TypeScript service did.

use std::cmp::Ordering;

use serde_json::{Map, Value};

/// A finite number, else `None`.
pub fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// A non-empty string, else `None`.
pub fn str(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// An object, else `None`.
pub fn obj(v: Option<&Value>) -> Option<&Map<String, Value>> {
    v.and_then(Value::as_object)
}

fn class(c: char) -> u8 {
    if c.is_whitespace() {
        0
    } else if c.is_alphabetic() {
        3
    } else if c.is_numeric() {
        2
    } else {
        1
    }
}

/// Approximates `String.prototype.localeCompare` (ICU root collation):
/// whitespace < punctuation < digits < letters, letters compared
/// case-insensitively first, then lowercase before uppercase.
pub fn locale_cmp(a: &str, b: &str) -> Ordering {
    let key = |s: &str| -> Vec<(u8, String)> {
        s.chars()
            .map(|c| (class(c), c.to_lowercase().collect::<String>()))
            .collect()
    };
    key(a).cmp(&key(b)).then_with(|| {
        for (x, y) in a.chars().zip(b.chars()) {
            if x != y {
                let (xl, yl) = (x.is_lowercase(), y.is_lowercase());
                if xl != yl {
                    return if xl {
                        Ordering::Less
                    } else {
                        Ordering::Greater
                    };
                }
                return x.cmp(&y);
            }
        }
        a.len().cmp(&b.len())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locale_compare_like_icu() {
        let mut v = vec!["b", "B", "a", "_x", "1", "A", "ab"];
        v.sort_by(|a, b| locale_cmp(a, b));
        assert_eq!(v, vec!["_x", "1", "a", "A", "ab", "b", "B"]);
    }
}
