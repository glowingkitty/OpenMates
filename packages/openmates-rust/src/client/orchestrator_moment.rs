//! The moment a sentence of the orchestrator conversation was said, as a shell knows it.
//!
//! A shell hands over one [`Moment`] and gets back what the server is asked ([`request`]) and,
//! with the answers, where the sentence goes ([`route`]). Both read the same bounded lists, so
//! `card-N` in an answer always means the card the question named.
use serde::{Deserialize, Serialize};

use super::orchestrator_hidden::{Hidden, StandIns};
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
    /// Other cards, best match first.
    #[serde(default)]
    pub cards: Vec<MomentCard>,
    /// Projects of the person.
    #[serde(default)]
    pub projects: Vec<MomentProject>,
    /// The project the person picked by hand.
    #[serde(default)]
    pub picked_project: Option<String>,
    /// What the check replaced in the sentence, the titles and the project names.
    #[serde(default)]
    pub hidden: Vec<Hidden>,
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

    fn request_card(
        &self,
        card: &MomentCard,
        asked: impl Fn(&str, usize) -> String,
    ) -> RequestCard {
        let project = self
            .projects
            .iter()
            .find(|project| Some(&project.id) == card.project_id.as_ref());
        RequestCard {
            title: asked(&card.title, MAX_TITLE_CHARS),
            line: asked(card.line.as_deref().unwrap_or_default(), MAX_LINE_CHARS),
            project: project.map(|project| asked(&project.name, MAX_TITLE_CHARS)),
        }
    }

    /// The sentence names hidden details, but none that the card in Now has.
    fn names_others(&self) -> bool {
        let stand_ins = StandIns::new(&self.hidden);
        let said = stand_ins.named_in(&self.message);
        let open = self.open_card.as_ref().map(|card| {
            let line = card.line.as_deref().unwrap_or_default();
            stand_ins.named_in(&format!("{} {line}", card.title))
        });
        !said.is_empty() && open.is_some_and(|open| open.is_disjoint(&said))
    }

    fn context(&self) -> RouteContext {
        let said = words(&self.message);
        let card = |card: &MomentCard| RouteCard {
            chat_id: card.chat_id.clone(),
            project_id: card.project_id.clone(),
            named: words(&card.title).iter().any(|word| said.contains(word)),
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
            names_others: self.names_others(),
        }
    }
}

/// The question for the server, or `None` when the sentence is empty or too long to ask about.
pub fn request(moment: &Moment) -> Option<Request> {
    let stand_ins = StandIns::new(&moment.hidden);
    let asked = |text: &str, chars: usize| cut(&stand_ins.hide(text), chars);
    let sentence = stand_ins.hide(&moment.safe_message);
    if sentence.trim().is_empty() || sentence.chars().count() > MAX_SENTENCE_CHARS {
        return None;
    }
    // Places are counted in the person's own words. Once personal data was replaced they would
    // cut elsewhere, so such a sentence stays in one piece.
    let splits = if sentence == moment.message {
        split_points(&sentence)
    } else {
        Vec::new()
    };
    Some(Request {
        sentence,
        open_card: moment
            .open_card
            .as_ref()
            .map(|card| moment.request_card(card, asked)),
        cards: moment
            .others()
            .map(|card| moment.request_card(card, asked))
            .collect(),
        projects: moment
            .asked_projects()
            .map(|project| asked(&project.name, MAX_TITLE_CHARS))
            .collect(),
        splits,
    })
}

/// Asks instead of choosing between two cards that name the same hidden person.
///
/// The decision sees only stand-ins, and two people may share a name. So a card is taken on a
/// hidden name alone only when no other card fits the sentence's names as well.
fn ask_which_person(moment: &Moment, route: Route) -> Route {
    let chosen = match &route {
        Route::Send { parts } => match parts.as_slice() {
            [part] => part.card_id.as_deref(),
            _ => None,
        },
        Route::Ask { .. } => None,
    };
    let cards = || moment.open_card.iter().chain(moment.others());
    let Some(chosen) = cards().find(|card| Some(card.chat_id.as_str()) == chosen) else {
        return route;
    };
    let stand_ins = StandIns::new(&moment.hidden);
    let said = stand_ins.named_in(&moment.message);
    let shared = |card: &MomentCard| stand_ins.named_in(&card.title).intersection(&said).count();
    let names: Vec<String> = moment
        .hidden
        .iter()
        .flat_map(|one| words(&one.original))
        .collect();
    let said_words = words(&moment.message);
    let telling = |card: &MomentCard| {
        let mut title = words(&card.title);
        title.retain(|word| said_words.contains(word) && !names.contains(word));
        title
    };
    let is_open = |card: &MomentCard| {
        moment.open_card.as_ref().map(|open| &open.chat_id) == Some(&card.chat_id)
    };
    // Going on with the card in Now is the usual case: only a better fit elsewhere is a doubt.
    let enough = shared(chosen) + usize::from(is_open(chosen));
    let rival = cards()
        .filter(|card| card.chat_id != chosen.chat_id && shared(card) > 0)
        .filter(|card| shared(card) >= enough)
        .find(|card| {
            let rivals = telling(card);
            !telling(chosen).iter().any(|word| !rivals.contains(word))
        });
    match rival {
        Some(rival) => Route::Ask {
            candidates: vec![chosen.chat_id.clone(), rival.chat_id.clone()],
        },
        None => route,
    }
}

/// Where the sentence goes; `decision` is `None` when there is no answer.
///
/// With a chat open, only an answer that clearly names another existing card leads out of it.
pub fn route(moment: &Moment, decision: Option<&Decision>) -> Route {
    let route = ask_which_person(moment, resolve(&moment.context(), decision));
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
