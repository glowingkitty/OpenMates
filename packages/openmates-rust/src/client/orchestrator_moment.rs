//! The moment a sentence of the orchestrator conversation was said, as a shell knows it.
//!
//! A shell hands over one [`Moment`] and gets back what the server is asked ([`request`]) and,
//! with the answers, where the sentence goes ([`route`]). Both read the same bounded lists, so
//! `card-N` in an answer always means the card the question named.
use serde::{Deserialize, Serialize};

use super::orchestrator_route::{
    Change, Decision, Route, RouteCard, RouteContext, RoutePart, Split, Target, resolve,
    split_points,
};

const MAX_CARDS: usize = 8;
const MAX_PROJECTS: usize = 40;
const MAX_SENTENCE_CHARS: usize = 2000;
const MAX_TITLE_CHARS: usize = 200;
const MAX_LINE_CHARS: usize = 140;
/// Shorter words ("the", "for", "und") say nothing about which card is meant.
const TELLING_WORD_CHARS: usize = 4;

/// A card as the device shows it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct MomentCard {
    /// Chat id; it never leaves the device with a question.
    pub chat_id: String,
    /// Title of the chat.
    pub title: String,
    /// The card's short line.
    #[serde(default)]
    pub line: Option<String>,
    /// Project of the chat, when known.
    #[serde(default)]
    pub project_id: Option<String>,
}

/// A project the sentence may name.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct MomentProject {
    /// Project id; it never leaves the device with a question.
    pub id: String,
    /// Name of the project.
    pub name: String,
}

/// What the device knows when a sentence is said or typed.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Moment {
    /// The person's own words.
    pub message: String,
    /// The same words with personal data replaced, as a sent message carries them.
    pub safe_message: String,
    /// The card shown in Now, or the card whose chat is open.
    #[serde(default)]
    pub open_card: Option<MomentCard>,
    /// True while the chat of `open_card` is open on the whole screen.
    #[serde(default)]
    pub chat_open: bool,
    /// Other cards, best match first. Empty without the consent.
    #[serde(default)]
    pub cards: Vec<MomentCard>,
    /// Projects of the person.
    #[serde(default)]
    pub projects: Vec<MomentProject>,
    /// The project the person picked by hand.
    #[serde(default)]
    pub picked_project: Option<String>,
}

/// A card inside a [`Request`]: texts only, no ids.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RequestCard {
    title: String,
    line: String,
    project: Option<String>,
}

/// What the server is asked. It holds no ids and no message of any chat but the sentence itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Request {
    sentence: String,
    open_card: Option<RequestCard>,
    cards: Vec<RequestCard>,
    projects: Vec<String>,
    splits: Vec<Split>,
}

fn cut(text: &str, chars: usize) -> String {
    text.trim().chars().take(chars).collect()
}

impl Moment {
    /// The other cards a question may name, bounded and without the open card.
    fn others(&self) -> impl Iterator<Item = &MomentCard> {
        let open = self.open_card.as_ref().map(|card| card.chat_id.as_str());
        self.cards
            .iter()
            .filter(move |card| Some(card.chat_id.as_str()) != open)
            .take(MAX_CARDS)
    }

    fn asked_projects(&self) -> impl Iterator<Item = &MomentProject> {
        self.projects.iter().take(MAX_PROJECTS)
    }

    fn request_card(&self, card: &MomentCard) -> RequestCard {
        let project = self
            .projects
            .iter()
            .find(|project| Some(&project.id) == card.project_id.as_ref());
        RequestCard {
            title: cut(&card.title, MAX_TITLE_CHARS),
            line: cut(card.line.as_deref().unwrap_or_default(), MAX_LINE_CHARS),
            project: project.map(|project| cut(&project.name, MAX_TITLE_CHARS)),
        }
    }

    fn context(&self) -> RouteContext {
        let card = |card: &MomentCard| RouteCard {
            chat_id: card.chat_id.clone(),
            project_id: card.project_id.clone(),
        };
        RouteContext {
            message: self.message.clone(),
            open_card: self.open_card.as_ref().map(card),
            cards: self.others().map(card).collect(),
            projects: self
                .asked_projects()
                .map(|project| project.id.clone())
                .collect(),
            picked_project: self.picked_project.clone(),
        }
    }
}

/// The question for the server, or `None` when the sentence is empty or too long to ask about.
pub fn request(moment: &Moment) -> Option<Request> {
    let sentence = moment.safe_message.as_str();
    if sentence.trim().is_empty() || sentence.chars().count() > MAX_SENTENCE_CHARS {
        return None;
    }
    // Places are counted in the person's own words. Once personal data was replaced they would
    // cut elsewhere, so such a sentence stays in one piece.
    let splits = if sentence == moment.message {
        split_points(sentence)
    } else {
        Vec::new()
    };
    Some(Request {
        sentence: sentence.to_owned(),
        open_card: moment
            .open_card
            .as_ref()
            .map(|card| moment.request_card(card)),
        cards: moment
            .others()
            .map(|card| moment.request_card(card))
            .collect(),
        projects: moment
            .asked_projects()
            .map(|project| cut(&project.name, MAX_TITLE_CHARS))
            .collect(),
        splits,
    })
}

/// Where the sentence goes; `decision` is `None` when there is no answer.
///
/// With a chat open, only an answer that clearly names another existing card leads out of it.
pub fn route(moment: &Moment, decision: Option<&Decision>) -> Route {
    let route = resolve(&moment.context(), decision);
    let Some(open) = moment.open_card.as_ref().filter(|_| moment.chat_open) else {
        return route;
    };
    let leaves = matches!(&route, Route::Send { parts }
        if matches!(parts.as_slice(), [part] if part.target == Target::Card
            && part.card_id.as_deref() != Some(open.chat_id.as_str())));
    if leaves {
        return route;
    }
    Route::Send {
        parts: vec![RoutePart {
            text: moment.message.trim().to_owned(),
            target: Target::Card,
            card_id: Some(open.chat_id.clone()),
            project_id: open.project_id.clone(),
            change: Change::Stays,
        }],
    }
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() >= TELLING_WORD_CHARS)
        .map(str::to_lowercase)
        .collect()
}

/// True when the sentence holds every telling word of another card's title.
///
/// Cheap enough for every sentence said in an open chat, without asking the server. A match only
/// means that the decision is worth asking for; alone it never sends the sentence elsewhere.
pub fn names_another_card(message: &str, open_chat_id: &str, cards: &[MomentCard]) -> bool {
    let said = words(message);
    let open = cards
        .iter()
        .find(|card| card.chat_id == open_chat_id)
        .map(|card| words(&card.title))
        .unwrap_or_default();
    cards.iter().any(|card| {
        let title = words(&card.title);
        card.chat_id != open_chat_id
            && title.iter().any(|word| !open.contains(word))
            && title.iter().all(|word| said.contains(word))
    })
}

#[cfg(test)]
#[path = "orchestrator_moment_tests.rs"]
mod orchestrator_moment_tests;
