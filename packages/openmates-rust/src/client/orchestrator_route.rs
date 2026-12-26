//! Decides which card a sentence of the orchestrator conversation belongs to.
//!
//! The server asks its small decision model a fixed set of questions about the sentence and
//! hands the raw answers ([`Decision`]) to the device. This module turns them into a [`Route`]:
//! which words go to which card, in which project, or whether one short question is needed.
//! It only ever returns the person's own words, so neither the server nor the model can change
//! what is written into a card. Pure and deterministic; shells perform the result. Wire
//! contract: `docs/plans/timeline-interface/wire-contract.md` section 3; spec
//! `specifications/features/chat-orchestration`.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Most places at which a sentence may be split; more would only cost decision time.
pub const MAX_SPLITS: usize = 3;
/// Below this confidence a choice of an existing card counts as a guess.
const SURE_CARD: f64 = 0.5;
/// A sentence stays in the card in Now only from here on. With hidden names a different subject
/// can look a little like a follow-up; a needless new card is easier to correct.
const SURE_STAYS: f64 = 0.7;
/// Changing a card other than the open one needs more: asking once costs a second, a change in
/// the wrong card costs trust. Measured with sentences that fit two cards equally well.
const SURE_CHANGE_ELSEWHERE: f64 = 0.7;
/// The model leans towards a new card when a sentence comes back to an earlier subject. Asked
/// which card the sentence names, it is reliable; from here on that name decides.
const SURE_NAMED: f64 = 0.6;
/// The same for a sentence that changes the named card. Below it one question is asked.
const SURE_NAMED_CHANGE: f64 = 0.8;
/// A sentence is only split when the model is this sure that it holds two subjects.
const SURE_SPLIT: f64 = 0.6;
/// A project is a harmless choice (it can be changed later), so a weaker answer is enough.
const SURE_PROJECT: f64 = 0.3;
const CHANGES_WORK: f64 = 0.6;
/// High, because a correction takes the previous sentence out of its card.
const IS_CORRECTION: f64 = 0.7;
/// A changed request stays with the request it changes. Below this it is judged like any sentence.
const AMENDS_LAST: f64 = 0.6;
/// Most cards one short question names ("The logo or the website?").
const MAX_CANDIDATES: usize = 2;
/// A card the model finds less likely than this is not worth naming in a question.
const WORTH_ASKING: f64 = 0.1;
/// A follow-up refers back early ("When was he born?"). Later in a sentence the same word
/// often refers to something named in the sentence itself ("Who was Newton, when did he ...").
const REFERENCE_WITHIN_WORDS: usize = 4;
/// Words that point back to a person or thing. "it", "es" and "sie" are left out: they also
/// open sentences that refer to nothing ("Is it better to run in the morning?").
const REFERENCES: [&str; 19] = [
    "he", "she", "him", "his", "her", "they", "them", "their", "er", "ihn", "ihm", "ihnen", "sein",
    "seine", "seinen", "seiner", "deren", "dessen", "davon",
];

/// A place between two requests of one sentence, in characters (Unicode scalar values).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Split {
    /// End of the first request, exclusive.
    pub first_end: usize,
    /// Start of the second request.
    pub second_start: usize,
}

/// One answer of the decision model to a question with fixed options.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Choice {
    /// Key of the chosen option, for example `current`, `card-2` or `new`.
    pub choice: String,
    /// How sure the model is, 0 to 1.
    pub confidence: f64,
    /// How likely each option is; used only to name the cards of a question.
    #[serde(default)]
    pub probabilities: BTreeMap<String, f64>,
}

/// How strongly the model says yes to a question, 0 to 1.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Noul {
    /// The strength.
    pub noul: f64,
}

/// The decision model's raw answers for one sentence, by question. A missing or misshapen
/// answer fails the whole parse; the caller then resolves without a decision. `card-N` and
/// `project-N` count from 1 in the order of [`RouteContext::cards`] and
/// [`RouteContext::projects`].
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Decision {
    /// Where the sentence belongs.
    pub target: Choice,
    /// Which of the other cards the sentence names: the right one of a correction, or the
    /// earlier subject it comes back to.
    pub correct_target: Choice,
    /// Project of new work: `project-N`, `none`, or `general` for a question of general
    /// knowledge, which is never filed in a project.
    pub project: Choice,
    /// How strongly the sentence asks to change something that exists.
    pub changes_work: Noul,
    /// How strongly the sentence says that the previous one went to the wrong card.
    pub correction: Noul,
    /// How strongly the sentence changes the request made just before it ("no, for four people").
    /// Absent when no card was open, or from a server that does not ask it.
    #[serde(default)]
    pub amends: Option<Noul>,
    /// `one` or `split-N`; absent when the sentence has no place to split.
    #[serde(default)]
    pub split: Option<Choice>,
    /// `first-split-N` and `second-split-N`: where each half belongs on its own.
    #[serde(flatten)]
    pub halves: BTreeMap<String, Choice>,
}

/// A card the sentence may go to.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct RouteCard {
    /// Chat id.
    pub chat_id: String,
    /// Project of the chat, when known.
    #[serde(default)]
    pub project_id: Option<String>,
    /// True when the sentence says a telling word of the card's title. Judged on the device with
    /// the real words: the model may see only stand-ins, which look alike for two people.
    #[serde(default)]
    pub named: bool,
}

/// What the device knows about the moment the sentence was said.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct RouteContext {
    /// The person's sentence.
    pub message: String,
    /// The card shown in Now.
    #[serde(default)]
    pub open_card: Option<RouteCard>,
    /// The other cards, in the order the questions named them.
    #[serde(default)]
    pub cards: Vec<RouteCard>,
    /// Project ids, in the order the questions named them.
    #[serde(default)]
    pub projects: Vec<String>,
    /// The project the person picked by hand; the default for new work.
    #[serde(default)]
    pub picked_project: Option<String>,
    /// True when the sentence names hidden people or places and none of them belongs to the card
    /// in Now. Only the device can tell: to the model one stand-in looks much like another.
    #[serde(default)]
    pub names_others: bool,
}

/// Kind of place a part goes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Target {
    /// An existing card.
    Card,
    /// A new card.
    New,
    /// The conversation answers itself (thanks, questions about the cards).
    Conversation,
}

/// What the person sees happen to the card in Now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    /// The card in Now stays there.
    Stays,
    /// Another existing card comes to Now.
    Moves,
    /// A new card comes to Now.
    Started,
    /// The previous sentence is moved to this card.
    Corrected,
}

/// One request and where it goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RoutePart {
    /// The person's own words, unchanged.
    pub text: String,
    /// Kind of place.
    pub target: Target,
    /// Chat id for [`Target::Card`]; the shell creates the id of a new card.
    pub card_id: Option<String>,
    /// Project of the card, or the project a new card is filed in.
    pub project_id: Option<String>,
    /// What happens in Now.
    pub change: Change,
}

/// The outcome for one sentence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Route {
    /// Send each part to its place; one or two parts.
    Send {
        /// The parts in the order they were said.
        parts: Vec<RoutePart>,
    },
    /// Ask one short question: a wrong choice would change existing work.
    Ask {
        /// Chat ids of the cards that may be meant, the likelier one first; empty when none stands out.
        candidates: Vec<String>,
    },
}

/// Where one request belongs, before project and wording are added.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place<'a> {
    Open(&'a RouteCard),
    Other(&'a RouteCard),
    New,
    Conversation,
    Unsure,
}

fn numbered<'a, T>(key: &str, prefix: &str, list: &'a [T]) -> Option<&'a T> {
    let number: usize = key.strip_prefix(prefix)?.parse().ok()?;
    list.get(number.checked_sub(1)?)
}

/// Reads one answer. An option that does not exist counts as unsure, never as some card.
fn place<'a>(choice: &Choice, context: &'a RouteContext, changes_work: bool) -> Place<'a> {
    let sure = choice.confidence >= SURE_CARD;
    let stays = choice.confidence >= SURE_STAYS;
    match choice.choice.as_str() {
        "new" => Place::New,
        "conversation" => Place::Conversation,
        "current" => match &context.open_card {
            Some(card) if stays && !context.names_others => Place::Open(card),
            Some(_) if changes_work => Place::Unsure,
            _ => Place::New,
        },
        key => match numbered(key, "card-", &context.cards) {
            Some(card) if sure && (!changes_work || choice.confidence >= SURE_CHANGE_ELSEWHERE) => {
                Place::Other(card)
            }
            // A guess never writes into another existing card.
            _ if changes_work => Place::Unsure,
            _ => Place::New,
        },
    }
}

/// Where the whole sentence belongs. An earlier card that the sentence names wins over a new one.
fn sentence_place<'a>(
    decision: &Decision,
    context: &'a RouteContext,
    changes_work: bool,
) -> Place<'a> {
    let chosen = place(&decision.target, context, changes_work);
    let named = &decision.correct_target;
    let card = numbered(&named.choice, "card-", &context.cards);
    let (Place::New | Place::Unsure, Some(card)) = (chosen, card) else {
        return chosen;
    };
    let enough = if changes_work {
        SURE_NAMED_CHANGE
    } else {
        SURE_NAMED
    };
    if card.named && named.confidence >= enough {
        Place::Other(card)
    } else if changes_work && named.confidence >= SURE_CARD {
        Place::Unsure
    } else {
        chosen
    }
}

/// Asks which card is meant, naming those the model found likely.
fn ask(choice: &Choice, context: &RouteContext) -> Route {
    let chosen = (choice.choice.clone(), choice.confidence);
    let mut likely: Vec<(String, f64)> = if choice.probabilities.is_empty() {
        vec![chosen]
    } else {
        choice.probabilities.clone().into_iter().collect()
    };
    likely.sort_by(|a, b| b.1.total_cmp(&a.1));
    let candidates = likely
        .iter()
        .filter(|(_, sure)| *sure >= WORTH_ASKING)
        .filter_map(|(key, _)| match key.as_str() {
            "current" => context.open_card.as_ref(),
            key => numbered(key, "card-", &context.cards),
        })
        .take(MAX_CANDIDATES)
        .map(|card| card.chat_id.clone())
        .collect();
    Route::Ask { candidates }
}

/// The card of the request that this sentence changes, unless the sentence names another card.
fn amended_card<'a>(decision: &Decision, context: &'a RouteContext) -> Option<&'a RouteCard> {
    let amends = decision.amends?.noul;
    let other = |found| matches!(found, Place::Other(_));
    let wrong_card = decision.correction.noul >= IS_CORRECTION
        && (decision.correction.noul > amends
            || other(place(&decision.correct_target, context, true)));
    let elsewhere = other(sentence_place(decision, context, true));
    if amends < AMENDS_LAST || wrong_card || elsewhere {
        return None;
    }
    context.open_card.as_ref()
}

fn project_of_new_work(decision: &Decision, context: &RouteContext) -> Option<String> {
    let sure = decision.project.confidence >= SURE_PROJECT;
    if sure && decision.project.choice == "general" {
        return None;
    }
    let named = sure
        .then(|| numbered(&decision.project.choice, "project-", &context.projects))
        .flatten();
    named.or(context.picked_project.as_ref()).cloned()
}

fn part(place: Place<'_>, text: &str, project: Option<String>, corrected: bool) -> RoutePart {
    let (target, card, change) = match place {
        Place::Open(card) => (Target::Card, Some(card), Change::Stays),
        Place::Other(card) => (Target::Card, Some(card), Change::Moves),
        Place::New | Place::Unsure => (Target::New, None, Change::Started),
        Place::Conversation => (Target::Conversation, None, Change::Stays),
    };
    RoutePart {
        text: text.trim().to_owned(),
        target,
        card_id: card.map(|card| card.chat_id.clone()),
        project_id: match target {
            Target::Card => card.and_then(|card| card.project_id.clone()),
            Target::New => project,
            Target::Conversation => None,
        },
        change: if corrected && target != Target::Conversation {
            Change::Corrected
        } else {
            change
        },
    }
}

fn halves<'a>(message: &'a str, split: Split) -> Option<(&'a str, &'a str)> {
    let byte = |chars: usize| message.char_indices().nth(chars).map(|(at, _)| at);
    Some((
        message.get(..byte(split.first_end)?)?,
        message.get(byte(split.second_start)?..)?,
    ))
}

/// The two requests of a sentence that clearly names two different places.
fn two_parts(decision: &Decision, context: &RouteContext, changes_work: bool) -> Option<Route> {
    let split = decision.split.as_ref()?;
    if split.confidence < SURE_SPLIT {
        return None;
    }
    let at = *numbered(&split.choice, "split-", &split_points(&context.message))?;
    let (first, second) = halves(&context.message, at)?;
    let answer = |half: &str| decision.halves.get(&format!("{half}-{}", split.choice));
    let (first_answer, second_answer) = (answer("first")?, answer("second")?);
    let first_place = place(first_answer, context, changes_work);
    let second_place = place(second_answer, context, changes_work);
    if first_place == second_place && first_place != Place::New {
        return None;
    }
    if first_place == Place::Unsure {
        return Some(ask(first_answer, context));
    }
    if second_place == Place::Unsure {
        return Some(ask(second_answer, context));
    }
    let project = project_of_new_work(decision, context);
    let parts = [(first_place, first), (second_place, second)]
        .into_iter()
        // "Thanks, and how large is the moon?": only the request needs a card.
        .filter(|(place, _)| *place != Place::Conversation)
        .map(|(place, text)| part(place, text, project.clone(), false))
        .collect();
    Some(Route::Send { parts })
}

fn corrected_place<'a>(decision: &Decision, context: &'a RouteContext) -> Place<'a> {
    let named = place(&decision.target, context, false);
    if matches!(named, Place::Other(_)) {
        return named;
    }
    match place(&decision.correct_target, context, false) {
        found @ Place::Other(_) => found,
        // "No, that is something else" names no card, so a new one takes the sentence.
        _ => Place::New,
    }
}

/// Decides where the sentence goes.
///
/// `decision` is `None` when the model failed or was too late. Then only a clear follow-up
/// stays in the open card and everything else becomes a new card, so nothing is ever written
/// into another existing card on a guess.
pub fn resolve(context: &RouteContext, decision: Option<&Decision>) -> Route {
    let message = context.message.as_str();
    let send = |part| Route::Send { parts: vec![part] };
    let Some(decision) = decision else {
        let open = context.open_card.as_ref().filter(|_| refers_back(message));
        let place = open.map_or(Place::New, Place::Open);
        return send(part(place, message, context.picked_project.clone(), false));
    };
    let project = project_of_new_work(decision, context);
    let amended = amended_card(decision, context);
    if amended.is_none() && decision.correction.noul >= IS_CORRECTION {
        return send(part(
            corrected_place(decision, context),
            message,
            project,
            true,
        ));
    }
    let changes_work = decision.changes_work.noul >= CHANGES_WORK;
    if let Some(route) = two_parts(decision, context, changes_work) {
        return route;
    }
    if let Some(card) = amended {
        return send(part(Place::Open(card), message, None, false));
    }
    let place = sentence_place(decision, context, changes_work);
    if place == Place::Unsure {
        return ask(&decision.target, context);
    }
    send(part(place, message, project, false))
}

/// True for a sentence that clearly continues the open card, judged by its words alone.
///
/// Used only when no decision is available. It misses many follow-ups on purpose: a needless
/// new card is easy to correct, a sentence in the wrong card is not.
pub fn refers_back(message: &str) -> bool {
    message
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(REFERENCE_WITHIN_WORDS)
        .any(|word| REFERENCES.contains(&word.to_lowercase().as_str()))
}

/// The places at which the sentence may hold a second request, at most [`MAX_SPLITS`]:
/// after a sentence end or a comma, and around "and" or "und". Both sides need two words.
pub fn split_points(message: &str) -> Vec<Split> {
    let chars: Vec<char> = message.chars().collect();
    let mut points = Vec::new();
    let mut at = 0;
    while at < chars.len() && points.len() < MAX_SPLITS {
        let Some(second_start) = break_after(&chars, at) else {
            at += 1;
            continue;
        };
        // The sign that ends a question stays with it; a comma belongs to neither side.
        let first_end = if matches!(chars[at], '.' | '?' | '!') {
            at + 1
        } else {
            at
        };
        if word_count(&chars[..first_end]) > 1 && word_count(&chars[second_start..]) > 1 {
            points.push(Split {
                first_end,
                second_start,
            });
        }
        at = second_start;
    }
    points
}

fn word_count(chars: &[char]) -> usize {
    chars
        .split(|c| c.is_whitespace())
        .filter(|word| word.iter().any(|c| c.is_alphanumeric()))
        .count()
}

/// Start of the text after a break at `at`, or `None` when there is no break there.
fn break_after(chars: &[char], at: usize) -> Option<usize> {
    let mark = matches!(chars[at], '.' | '?' | '!' | ',' | ';');
    if !mark && !chars[at].is_whitespace() {
        return None;
    }
    let skip_spaces = |from: usize| {
        (from..chars.len())
            .find(|&i| !chars[i].is_whitespace())
            .unwrap_or(chars.len())
    };
    let next = skip_spaces(at + 1);
    if mark && next == at + 1 {
        // "3.5" or "v2,1": no space, so no break.
        return None;
    }
    let word_end = (next..chars.len())
        .find(|&i| chars[i].is_whitespace())
        .unwrap_or(chars.len());
    let word: String = chars[next..word_end]
        .iter()
        .collect::<String>()
        .to_lowercase();
    if word == "and" || word == "und" {
        return Some(skip_spaces(word_end));
    }
    (mark && next < chars.len()).then_some(next)
}

#[cfg(test)]
#[path = "orchestrator_route_tests.rs"]
mod tests;
