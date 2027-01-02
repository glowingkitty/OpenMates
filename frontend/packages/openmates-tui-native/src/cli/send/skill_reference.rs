//! Skill references in a printed answer. The answer text carries every used
//! skill as a fenced JSON block; a terminal user gets one readable line with the
//! command that opens the result instead. Works on the streamed text, so a
//! block that is still arriving is held back until it is complete. `--json`
//! output is not affected. Implements `specifications/surfaces/cli`.

const FENCE: &str = "```json";
const END: &str = "```";

/// Rewrites skill references while an answer streams to the terminal.
#[derive(Default)]
pub(super) struct SkillReferences {
    /// Text that may still turn out to be (the start of) a reference block.
    held: String,
}

impl SkillReferences {
    /// Takes the next piece of the answer and returns what can be printed now.
    pub(super) fn push(&mut self, piece: &str) -> String {
        self.held.push_str(piece);
        let mut ready = String::new();
        while let Some(start) = self.held.find(FENCE) {
            let body = start + FENCE.len();
            let Some(length) = self.held[body..].find(END) else {
                ready.push_str(&self.held[..start]);
                self.held.drain(..start);
                // Ordinary JSON the user asked for keeps streaming.
                if !may_be_reference(&self.held[FENCE.len()..]) {
                    ready.push_str(&std::mem::take(&mut self.held));
                }
                return ready;
            };
            let end = body + length + END.len();
            ready.push_str(&self.held[..start]);
            match readable(&self.held[body..body + length]) {
                Some(line) => ready.push_str(&line),
                None => ready.push_str(&self.held[start..end]),
            }
            self.held.drain(..end);
        }
        // The fence itself can arrive in pieces.
        let partial = (1..FENCE.len())
            .rev()
            .find(|length| self.held.ends_with(&FENCE[..*length]))
            .unwrap_or(0);
        let safe = self.held.len() - partial;
        ready.extend(self.held.drain(..safe));
        ready
    }

    /// The answer is complete: whatever is still held back is ordinary text.
    pub(super) fn finish(&mut self) -> String {
        std::mem::take(&mut self.held)
    }

    /// The answer is printed again from its start: drop the unfinished block.
    pub(super) fn restart(&mut self) {
        self.held.clear();
    }
}

/// A reference is one small object that starts with its type.
fn may_be_reference(body: &str) -> bool {
    const START: &str = "{\"type\":\"app_skill_use\"";
    let compact: String = body
        .chars()
        .filter(|c| !c.is_whitespace())
        .take(START.len())
        .collect();
    START.starts_with(&compact)
}

/// The line for one complete block, or `None` when it is not a skill reference
/// that can be opened.
fn readable(body: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
    if value["type"] != "app_skill_use" {
        return None;
    }
    let id = value["embed_id"].as_str()?;
    let name = [&value["app_id"], &value["skill_id"]]
        .into_iter()
        .filter_map(|part| part.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    Some(format!("[{name}: openmates embeds show {id}]"))
}
