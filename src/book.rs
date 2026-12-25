//! Index named continuations once. A game follows one path regardless of how
//! many opening variations are installed.
use crate::training::Opening;

#[derive(Default)]
struct Node {
    named: Option<usize>,
    count: usize,
    children: Vec<(String, usize)>,
}

pub struct Book {
    entries: Vec<Opening>,
    nodes: Vec<Node>,
}

impl Book {
    pub fn new(entries: Vec<Opening>) -> Self {
        let mut nodes = vec![Node::default()];
        for (entry, opening) in entries.iter().enumerate() {
            let mut at = 0;
            for uci in &opening.moves {
                at = match Self::child(&nodes[at], uci) {
                    Some(next) => next,
                    None => {
                        let index = nodes.len();
                        nodes[at].children.push((uci.clone(), index));
                        nodes.push(Node::default());
                        index
                    }
                };
                nodes[at].count += 1;
            }
            nodes[at].named = Some(entry);
        }
        Self { entries, nodes }
    }

    fn child(node: &Node, uci: &str) -> Option<usize> {
        node.children
            .iter()
            .find(|(m, _)| m == uci)
            .map(|(_, i)| *i)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    fn walk(&self, moves: &[String]) -> (Option<&Opening>, Option<&Node>) {
        let mut node = &self.nodes[0];
        let mut matched = None;
        for uci in moves {
            let Some(i) = Self::child(node, uci) else {
                return (matched, None);
            };
            node = &self.nodes[i];
            if let Some(index) = node.named {
                matched = Some(&self.entries[index]);
            }
        }
        (matched, Some(node))
    }

    pub fn contains_reply(&self, moves: &[String], reply: &str) -> bool {
        self.walk(moves)
            .1
            .and_then(|node| Self::child(node, reply))
            .is_some()
    }

    pub fn lookup(&self, moves: &[String]) -> (Option<&Opening>, Vec<(&str, usize)>) {
        let (matched, node) = self.walk(moves);
        let mut next: Vec<_> = node
            .into_iter()
            .flat_map(|n| &n.children)
            .map(|(uci, i)| (uci.as_str(), self.nodes[*i].count))
            .collect();
        next.sort_unstable_by_key(|&(uci, count)| (std::cmp::Reverse(count), uci));
        next.truncate(6);
        (matched, next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn longest_match_and_named_variation_counts_survive_branching() {
        let book = Book::new(
            [
                "e2e4",
                "e2e4 e7e5",
                "e2e4 e7e5 g1f3",
                "e2e4 c7c5",
                "e2e4 c7c6",
            ]
            .into_iter()
            .map(|s| Opening {
                eco: String::new(),
                name: s.into(),
                moves: s.split_whitespace().map(str::to_owned).collect(),
            })
            .collect(),
        );
        let mut prefix = vec!["e2e4".to_string()];
        assert_eq!(
            book.lookup(&prefix).1,
            vec![("e7e5", 2), ("c7c5", 1), ("c7c6", 1)]
        );
        assert!(book.contains_reply(&prefix, "c7c5"));
        prefix.extend(["e7e5".into(), "f1c4".into()]);
        let (name, next) = book.lookup(&prefix);
        assert_eq!(name.unwrap().name, "e2e4 e7e5");
        assert!(next.is_empty());
        assert!(!book.contains_reply(&prefix, "g1f3"));
    }
}
