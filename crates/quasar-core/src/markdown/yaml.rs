//! Reads the small YAML maps in frontmatter and card blocks.

use saphyr::{Yaml, YamlLoader};
use saphyr_parser::Parser;

/// More than any real card or frontmatter. Keeps hostile YAML cheap to refuse.
const LARGEST: usize = 64 * 1024;
const DEEPEST: usize = 16;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Value {
    Text(String),
    List(Vec<String>),
    Other,
}

/// The fields of a YAML map, in order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Fields(Vec<(String, Value)>);

impl Fields {
    pub(super) fn text(&self, name: &str) -> Option<&str> {
        match self.get(name)? {
            Value::Text(text) => Some(text.trim()).filter(|text| !text.is_empty()),
            _ => None,
        }
    }

    pub(super) fn without(mut self, name: &str) -> Self {
        self.0.retain(|(key, _)| key != name);
        self
    }

    pub(super) fn get(&self, name: &str) -> Option<&Value> {
        self.0
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    }
}

/// Returns nothing if the text isn't a YAML map.
pub(super) fn read(source: &str) -> Option<Fields> {
    if source.len() > LARGEST || too_deep(source) {
        return None;
    }
    let mut loader = YamlLoader::<Yaml>::default();
    // Keeps what was typed. Otherwise the answer `1.0` would become `1`, and `0x1F` would become `31`.
    loader.early_parse(false);
    loader.alias_limit(100);
    Parser::new_from_str(source).load(&mut loader, true).ok()?;
    if loader.error().is_some() {
        return None;
    }
    match loader.into_documents().into_iter().next() {
        None => Some(Fields::default()),
        Some(Yaml::Mapping(map)) => Some(Fields(
            map.into_iter()
                .filter_map(|(key, value)| Some((scalar(&key)?, value_of(&value))))
                .collect(),
        )),
        Some(document) if scalar(&document).is_some_and(|text| text.is_empty()) => {
            Some(Fields::default())
        }
        Some(_) => None,
    }
}

fn value_of(node: &Yaml) -> Value {
    match node {
        Yaml::Sequence(items) => items
            .iter()
            .map(scalar)
            .collect::<Option<_>>()
            .map_or(Value::Other, Value::List),
        _ => scalar(node).map_or(Value::Other, Value::Text),
    }
}

fn scalar(node: &Yaml) -> Option<String> {
    match node {
        Yaml::Representation(text, ..) => Some(text.clone().into_owned()),
        _ => None,
    }
}

/// Nested nodes are dropped one inside another, so extreme nesting would overflow the stack.
fn too_deep(source: &str) -> bool {
    let brackets = source.bytes().filter(|b| matches!(b, b'[' | b'{')).count();
    let nested = |line: &str| {
        let content = line.trim_start();
        let dashes = content
            .split(' ')
            .take_while(|part| matches!(*part, "-" | "?" | ":"))
            .count();
        dashes > DEEPEST || line.len() - content.len() > 256
    };
    brackets > 1000 || source.lines().any(nested)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_scalars_as_typed() {
        let fields =
            read("id: 0x1F\nq: yes\na: 1.0\nlong: |\n  one\n  two\nlist: [\"0\", 1, x]\nempty:\n")
                .unwrap();
        assert_eq!(fields.text("id"), Some("0x1F"));
        assert_eq!(fields.text("q"), Some("yes"));
        assert_eq!(fields.text("a"), Some("1.0"));
        assert_eq!(fields.text("long"), Some("one\ntwo"));
        assert_eq!(
            fields.get("list"),
            Some(&Value::List(vec!["0".into(), "1".into(), "x".into()]))
        );
        assert_eq!(fields.text("empty"), None);
        assert!(read("").is_some());
    }

    #[test]
    fn refuses_bad_yaml() {
        for source in [
            "just text",
            "- a\n- b",
            "q: \"open",
            "a: 1\na: 2",
            "a: [1, 2",
        ] {
            assert!(read(source).is_none(), "{source:?}");
        }
    }

    #[test]
    fn survives_hostile_yaml() {
        assert!(read(&"[".repeat(60_000)).is_none());
        assert!(
            read(&format!("a: {}{}", "[".repeat(900), "]".repeat(900)))
                .is_none_or(|f| f.get("a") == Some(&Value::Other))
        );
        assert!(read(&"- ".repeat(30_000)).is_none());
        assert!(read(&format!("a: {}", "x".repeat(70_000))).is_none());
        let mut bomb = String::from("a0: &a0 [x, x]\n");
        for n in 1..40 {
            bomb.push_str(&format!("a{n}: &a{n} [*a{}, *a{}]\n", n - 1, n - 1));
        }
        assert!(read(&bomb).is_none());
    }
}
