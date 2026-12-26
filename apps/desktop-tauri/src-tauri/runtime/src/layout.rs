use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
pub struct Split {
    direction: String,
    first: String,
    second: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    grid_weights: Option<[usize; 2]>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Pane {
    pane_id: String,
    parent_id: Option<String>,
    split: Option<Split>,
    is_focused: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Layout {
    pub root_pane_id: String,
    panes: BTreeMap<String, Pane>,
}

impl Pane {
    fn leaf(id: String, parent_id: Option<String>, is_focused: bool) -> Self {
        Self {
            pane_id: id,
            parent_id,
            split: None,
            is_focused,
        }
    }
}

impl Default for Layout {
    fn default() -> Self {
        let root = Uuid::new_v4().to_string();
        let pane = Pane::leaf(root.clone(), None, true);
        Self {
            root_pane_id: root.clone(),
            panes: BTreeMap::from([(root, pane)]),
        }
    }
}

impl Layout {
    pub fn join_window(&mut self, mut other: Self) -> Result<(), String> {
        if other.panes.keys().any(|id| self.panes.contains_key(id)) {
            return Err("Window layout already attached".into());
        }
        let root = Uuid::new_v4().to_string();
        let first = self.root_pane_id.clone();
        let second = other.root_pane_id.clone();
        self.pane_mut(&first)?.parent_id = Some(root.clone());
        other.pane_mut(&second)?.parent_id = Some(root.clone());
        for p in other.panes.values_mut() {
            p.is_focused = false;
        }
        self.panes.append(&mut other.panes);
        let mut parent = Pane::leaf(root.clone(), None, false);
        parent.split = Some(Split {
            direction: "horizontal".into(),
            first,
            second,
            grid_weights: None,
        });
        self.panes.insert(root.clone(), parent);
        self.root_pane_id = root;
        Ok(())
    }

    pub fn leaf_ids(&self) -> impl Iterator<Item = &str> {
        self.panes
            .values()
            .filter(|p| p.split.is_none())
            .map(|p| p.pane_id.as_str())
    }

    pub fn panes(&self) -> impl Iterator<Item = &Pane> {
        self.panes.values()
    }

    fn pane(&self, id: &str) -> Result<&Pane, String> {
        self.panes.get(id).ok_or_else(|| "pane not found".into())
    }

    fn pane_mut(&mut self, id: &str) -> Result<&mut Pane, String> {
        self.panes
            .get_mut(id)
            .ok_or_else(|| "pane not found".into())
    }

    fn leaf(&self, id: &str) -> Result<&Pane, String> {
        let pane = self.pane(id)?;
        if pane.split.is_some() {
            return Err("expected a leaf pane".into());
        }
        Ok(pane)
    }

    pub fn split(&mut self, id: &str, direction: &str) -> Result<[String; 2], String> {
        if !matches!(direction, "horizontal" | "vertical") {
            return Err("invalid split direction".into());
        }
        self.leaf(id)?;
        let first = Uuid::new_v4().to_string();
        let second = Uuid::new_v4().to_string();
        let target = self.pane_mut(id)?;
        let focused = target.is_focused;
        target.is_focused = false;
        target.split = Some(Split {
            direction: direction.into(),
            first: first.clone(),
            second: second.clone(),
            grid_weights: None,
        });
        self.panes.insert(
            first.clone(),
            Pane::leaf(first.clone(), Some(id.into()), focused),
        );
        self.panes.insert(
            second.clone(),
            Pane::leaf(second.clone(), Some(id.into()), false),
        );
        Ok([first, second])
    }

    /// Insert a sibling without renaming the live leaf (its ID may be held by another window).
    pub fn append(&mut self, id: &str, direction: &str) -> Result<[String; 2], String> {
        if !matches!(direction, "horizontal" | "vertical") {
            return Err("invalid split direction".into());
        }
        let parent = self.leaf(id)?.parent_id.clone();
        let branch = Uuid::new_v4().to_string();
        let sibling = Uuid::new_v4().to_string();
        self.replace_child(parent.as_deref(), id, &branch)?;
        self.pane_mut(id)?.parent_id = Some(branch.clone());
        let mut node = Pane::leaf(branch.clone(), parent, false);
        node.split = Some(Split {
            direction: direction.into(),
            first: id.into(),
            second: sibling.clone(),
            grid_weights: None,
        });
        self.panes.insert(branch.clone(), node);
        self.panes.insert(
            sibling.clone(),
            Pane::leaf(sibling.clone(), Some(branch), false),
        );
        Ok([id.into(), sibling])
    }

    pub fn focus(&mut self, id: &str) -> Result<(), String> {
        self.pane(id)?;
        for pane in self.panes.values_mut() {
            pane.is_focused = pane.pane_id == id;
        }
        Ok(())
    }

    fn replace_child(&mut self, parent: Option<&str>, from: &str, to: &str) -> Result<(), String> {
        let Some(parent) = parent else {
            self.root_pane_id = to.into();
            return Ok(());
        };
        let split = self
            .pane_mut(parent)?
            .split
            .as_mut()
            .ok_or("invalid parent split state")?;
        if split.first == from {
            split.first = to.into();
        } else if split.second == from {
            split.second = to.into();
        } else {
            return Err("pane not linked from parent".into());
        }
        Ok(())
    }

    fn detach(&mut self, id: &str) -> Result<String, String> {
        let parent = self
            .leaf(id)?
            .parent_id
            .clone()
            .ok_or("cannot detach the last pane")?;
        let parent_pane = self.pane(&parent)?;
        let grandparent = parent_pane.parent_id.clone();
        let split = parent_pane
            .split
            .as_ref()
            .ok_or("invalid parent split state")?;
        let sibling = if split.first == id {
            split.second.clone()
        } else {
            split.first.clone()
        };
        self.replace_child(grandparent.as_deref(), &parent, &sibling)?;
        self.pane_mut(&sibling)?.parent_id = grandparent;
        self.pane_mut(id)?.parent_id = None;
        self.panes.remove(&parent);
        Ok(sibling)
    }

    pub fn close(&mut self, id: &str) -> Result<String, String> {
        let mut focus = self.detach(id)?;
        self.panes.remove(id);
        while let Some(split) = &self.pane(&focus)?.split {
            focus = split.first.clone();
        }
        self.focus(&focus)?;
        Ok(focus)
    }

    pub fn close_many(&mut self, ids: &HashSet<&str>) -> Result<String, String> {
        let mut surviving_focus = None;
        let mut leaves = 0;
        for pane in self.panes.values().filter(|pane| pane.split.is_none()) {
            leaves += 1;
            if pane.is_focused && !ids.contains(pane.pane_id.as_str()) {
                surviving_focus = Some(pane.pane_id.clone());
            }
        }
        for id in ids {
            self.leaf(id)?;
        }
        if ids.len() == leaves {
            *self = Self::default();
            return Ok(self.root_pane_id.clone());
        }
        let mut focus = self
            .panes
            .values()
            .find(|pane| pane.is_focused)
            .map(|pane| pane.pane_id.clone())
            .unwrap_or_else(|| self.root_pane_id.clone());
        // Use the saved pane order so fallback focus is deterministic.
        let targets: Vec<_> = self
            .panes
            .keys()
            .filter(|id| ids.contains(id.as_str()))
            .cloned()
            .collect();
        for id in targets {
            focus = self.close(&id)?;
        }
        if let Some(survivor) = surviving_focus {
            self.focus(&survivor)?;
            focus = survivor;
        }
        Ok(focus)
    }

    pub fn arrange(&mut self, rows: Vec<Vec<String>>) -> Result<(), String> {
        let mut targets = HashSet::new();
        for row in &rows {
            if row.is_empty() {
                return Err("empty pane row".into());
            }
            for id in row {
                self.leaf(id)?;
                if !targets.insert(id.as_str()) {
                    return Err("duplicate pane in layout".into());
                }
            }
        }
        if targets.len() < 2 {
            return Err("at least two panes are required".into());
        }
        let row_roots: Vec<_> = rows
            .iter()
            .map(|row| self.combine(row, "horizontal"))
            .collect();
        let mut replacement = Some(self.combine(&row_roots, "vertical"));
        let root = self.root_pane_id.clone();
        self.root_pane_id = self
            .replace_arranged(root, &targets, &mut replacement)
            .expect("validated panes belong to the layout");
        self.panes.get_mut(&self.root_pane_id).unwrap().parent_id = None;
        Ok(())
    }

    fn combine(&mut self, roots: &[String], direction: &str) -> String {
        if roots.len() == 1 {
            return roots[0].clone();
        }
        let middle = roots.len() / 2;
        let first = self.combine(&roots[..middle], direction);
        let second = self.combine(&roots[middle..], direction);
        let id = Uuid::new_v4().to_string();
        for child in [&first, &second] {
            self.panes.get_mut(child).unwrap().parent_id = Some(id.clone());
        }
        self.panes.insert(
            id.clone(),
            Pane {
                pane_id: id.clone(),
                parent_id: None,
                is_focused: false,
                split: Some(Split {
                    direction: direction.into(),
                    first,
                    second,
                    grid_weights: Some([middle, roots.len() - middle]),
                }),
            },
        );
        id
    }

    fn replace_arranged(
        &mut self,
        id: String,
        targets: &HashSet<&str>,
        replacement: &mut Option<String>,
    ) -> Option<String> {
        if targets.contains(id.as_str()) {
            return replacement.take();
        }
        let Some(split) = self.panes[&id].split.clone() else {
            return Some(id);
        };
        let first = self.replace_arranged(split.first, targets, replacement);
        let second = self.replace_arranged(split.second, targets, replacement);
        match (first, second) {
            (Some(first), Some(second)) => {
                for child in [&first, &second] {
                    self.panes.get_mut(child).unwrap().parent_id = Some(id.clone());
                }
                let split = self.panes.get_mut(&id).unwrap().split.as_mut().unwrap();
                if split.first != first || split.second != second {
                    split.grid_weights = None;
                }
                split.first = first;
                split.second = second;
                Some(id)
            }
            (first, second) => {
                self.panes.remove(&id);
                first.or(second)
            }
        }
    }

    pub fn move_pane(&mut self, source: &str, target: &str, placement: &str) -> Result<(), String> {
        if source == target {
            return Ok(());
        }
        self.leaf(target)?;
        let (direction, source_first) = match placement {
            "left" => ("horizontal", true),
            "right" => ("horizontal", false),
            "above" => ("vertical", true),
            "below" => ("vertical", false),
            _ => return Err("invalid placement".into()),
        };
        self.detach(source)?;
        let parent = self.pane(target)?.parent_id.clone();
        let new_id = Uuid::new_v4().to_string();
        self.replace_child(parent.as_deref(), target, &new_id)?;
        let (first, second) = if source_first {
            (source, target)
        } else {
            (target, source)
        };
        self.panes.insert(
            new_id.clone(),
            Pane {
                pane_id: new_id.clone(),
                parent_id: parent,
                is_focused: false,
                split: Some(Split {
                    direction: direction.into(),
                    first: first.into(),
                    second: second.into(),
                    grid_weights: None,
                }),
            },
        );
        self.pane_mut(source)?.parent_id = Some(new_id.clone());
        self.pane_mut(target)?.parent_id = Some(new_id);
        Ok(())
    }

    pub fn swap(&mut self, a: &str, b: &str) -> Result<(), String> {
        if a == b {
            return Ok(());
        }
        let pa = self
            .leaf(a)?
            .parent_id
            .clone()
            .ok_or("invalid root swap state")?;
        let pb = self
            .leaf(b)?
            .parent_id
            .clone()
            .ok_or("invalid root swap state")?;
        if pa == pb {
            let split = self
                .pane_mut(&pa)?
                .split
                .as_mut()
                .ok_or("invalid parent split state")?;
            std::mem::swap(&mut split.first, &mut split.second);
        } else {
            self.replace_child(Some(&pa), a, b)?;
            self.replace_child(Some(&pb), b, a)?;
            self.pane_mut(a)?.parent_id = Some(pb);
            self.pane_mut(b)?.parent_id = Some(pa);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn append_preserves_live_leaf_and_original_tree_on_close() {
        let mut layout = Layout::default();
        let id = layout.root_pane_id.clone();
        let saved = serde_json::to_value(&layout).unwrap();
        let [same, next] = layout.append(&id, "horizontal").unwrap();
        assert_eq!(same, id);
        let [_, third] = layout.append(&id, "vertical").unwrap();
        assert!(layout.leaf(&id).unwrap().is_focused);
        layout.close(&third).unwrap();
        layout.close(&next).unwrap();
        assert_eq!(saved, serde_json::to_value(&layout).unwrap());
    }

    #[test]
    fn split_swap_move_and_close_preserve_leaf_ids() {
        let mut layout = Layout::default();
        let root = layout.root_pane_id.clone();
        let [a, b] = layout.split(&root, "horizontal").unwrap();
        layout.swap(&a, &b).unwrap();
        assert_eq!(layout.panes[&root].split.as_ref().unwrap().first, b);
        layout.move_pane(&a, &b, "above").unwrap();
        let parent = layout.panes[&layout.root_pane_id].split.as_ref().unwrap();
        assert_eq!((&parent.direction, &parent.first), (&"vertical".into(), &a));
        assert_eq!(layout.close(&a).unwrap(), b);
        assert_eq!(layout.root_pane_id, b);
        assert!(layout.panes[&b].is_focused);
        assert!(layout.close(&b).is_err());
    }
}
