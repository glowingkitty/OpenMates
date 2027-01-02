//! One spoken question from its first words to its answer.
//!
//! Each turn is one task with its own inbox, so nothing of one question can
//! reach another. Preparation starts with the first words and stays silent.
//! Words are released only when all of these hold, whatever order they arrive
//! in: the turn was admitted in the call's own chat with exactly these words,
//! the API's decision permits a prepared answer, the conversation is unchanged,
//! the answer was written for the decided Mate and language, and its first
//! clause passed the safety check. Credit and the claiming sealed copy follow
//! in `speech`. A question that needs more than the call itself may answer is
//! handed over aloud: the model's own short sentence, or a ready-made one when it
//! has none, passes the same conditions, and the worker gives the answer. Every
//! other outcome leaves the turn to the ordinary path.
//!
//! A typed question goes through the same gate. Its words come finished, so no
//! model is asked before the API's decision about exactly these words permits an
//! answer, and the approved text goes to the worker, which shows it.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::sleep;

use crate::clauses::{first_cut, private_shape, speakable};
use crate::decision::{Decision, questions};
use crate::history::History;
use crate::host::Host;
use crate::picture::Picture;
use crate::prompt::Prompt;
use crate::protocol::{Event, Request, Usage};
use crate::routes::report;
use crate::speech::{End, Progress, Speech};
use crate::suggestion::Suggestion;
use crate::wire::{Admission, Model};
use crate::words::spoken_words;

/// The ordinary path takes over when the decision takes longer than this.
const DECISION: Duration = Duration::from_secs(1);
/// After the decision the short opening waits this long for checked words.
const FIRST_WORDS: Duration = Duration::from_millis(900);
/// The same for a typed question. Beginning again would take longer, and the
/// worker stops waiting by itself.
const FIRST_TYPED_WORDS: Duration = Duration::from_millis(2500);
/// A sentence sorted into another chat is never admitted here; its prepared
/// answer is thrown away after this time.
const ADMISSION: Duration = Duration::from_secs(10);
/// The data of a picture may take this long. Then the answer ends without it,
/// before the worker takes its silence for an answer that broke off.
const PICTURE_DATA: Duration = Duration::from_secs(8);
/// Early guesses of the Mate and language per turn, and the words they need.
const MAX_GUESSES: usize = 4;
const MIN_GUESS_WORDS: usize = 3;
/// More guesses after a confirmed pause: the last words can change the Mate.
const QUIET_GUESSES: usize = 2;

/// What all turns of the call share.
pub(crate) struct Shared {
    pub(crate) host: Host,
    pub(crate) prompt: Prompt,
    pub(crate) chat: String,
    /// One typed question: nothing is spoken, and a question that the engine may
    /// not answer is left to the ordinary path without a word.
    pub(crate) typed: bool,
    pub(crate) models: Vec<Model>,
    pub(crate) session: mpsc::UnboundedSender<Request>,
    /// Mate category and language of the latest answer.
    pub(crate) voice: Mutex<(String, String)>,
    /// Models that answered their warm-up request.
    pub(crate) usable: Mutex<Vec<String>>,
}

/// Input of one turn.
pub(crate) enum Step {
    /// Unfinished words, and whether the microphone confirmed a pause.
    Heard(String, bool),
    Finished(String),
    Admitted(Box<Admission>),
    Saved(bool),
    /// The data of this answer's picture took too long.
    Undrawn(String),
    /// Forget the turn unless it is already being spoken.
    Drop,
    /// Event of the model session.
    Model(Event),
    History(Result<History, &'static str>),
    Guessed(Option<Decision>),
    Decided(Option<Decision>),
    /// The conversation is still the one the answer was written for.
    Unchanged(bool),
    /// Safety verdict about the first words of the named answer.
    Safe(String, Option<String>),
    Begun(Option<String>),
    /// A time limit passed; false is the one for the decision.
    Late(bool),
    /// The time for the admission is over.
    Unplaced,
}

/// First words of the answer.
enum First {
    Waiting,
    Checking(String),
    Allowed(String),
}

/// How far the turn is.
#[derive(PartialEq, Eq)]
enum Stage {
    Preparing,
    Beginning,
    Speaking,
    Over,
}

pub(crate) struct Turn {
    id: String,
    shared: Arc<Shared>,
    inbox: mpsc::UnboundedSender<Step>,
    stage: Stage,
    text: String,
    quiet: bool,
    finished: bool,
    history: Option<History>,
    reloaded: bool,
    voice: (String, String),
    context_sent: bool,
    guessing: bool,
    guesses: usize,
    /// The decision about the finished words of a typed question.
    permitted: Option<Decision>,
    /// Words of the latest guess, which need no second one.
    guessed_words: String,
    /// Name of the answer in the model session; a new Mate needs a new one.
    answer_id: String,
    asked: bool,
    filter: Suggestion,
    suggestion: Option<String>,
    picture: Picture,
    progress: watch::Sender<Progress>,
    first: First,
    admission: Option<Box<Admission>>,
    decision: Option<Decision>,
    unchanged: bool,
    /// The model said that it hands over; its sentence may still follow.
    wanted: bool,
    /// The first words are the sentence of a hand-over and nothing follows them.
    handed: bool,
    /// That sentence is the ready-made one.
    ready_made: bool,
    /// The model ended without words that can be used.
    silent: bool,
    speaking: Option<JoinHandle<()>>,
}

impl Turn {
    /// Follow one question until it is answered or left to the ordinary path.
    pub(crate) async fn run(
        id: String,
        shared: Arc<Shared>,
        inbox: mpsc::UnboundedSender<Step>,
        mut steps: mpsc::UnboundedReceiver<Step>,
    ) {
        let voice = shared
            .voice
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let typed = shared.typed;
        let mut turn = Self {
            answer_id: id.clone(),
            id,
            shared,
            inbox,
            stage: Stage::Preparing,
            text: String::new(),
            quiet: false,
            finished: false,
            history: None,
            reloaded: false,
            voice,
            context_sent: false,
            guessing: false,
            guesses: 0,
            permitted: None,
            guessed_words: String::new(),
            asked: false,
            filter: Suggestion::default(),
            suggestion: None,
            picture: Picture::new(typed),
            progress: watch::Sender::default(),
            first: First::Waiting,
            admission: None,
            decision: None,
            unchanged: false,
            wanted: false,
            handed: false,
            ready_made: false,
            silent: false,
            speaking: None,
        };
        turn.load_history();
        while turn.stage != Stage::Over {
            let Some(step) = steps.recv().await else {
                break;
            };
            turn.step(step);
        }
        if let Some(speaking) = turn.speaking.take() {
            // The final copy is still on its way to the worker. A panic there
            // leaves the turn to the worker, which continues after a pause.
            let _ = speaking.await;
        }
    }

    fn mark(&self, name: &str) {
        self.shared.host.mark(&self.id, name);
    }

    /// Run `work` beside the turn; its result comes back as a step.
    fn beside(&self, work: impl Future<Output = Step> + Send + 'static) {
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            // The turn may be over; its late results are not needed.
            let _ = inbox.send(work.await);
        });
    }

    /// Ask the API and turn its answer into a step.
    fn ask(
        &self,
        name: &'static str,
        args: Value,
        read: impl FnOnce(Value) -> Step + Send + 'static,
    ) {
        let (host, id) = (self.shared.host.clone(), self.id.clone());
        self.beside(async move { read(host.call(name, &id, args).await) });
    }

    fn request(&self, request: Request) {
        // The session ends only together with the call.
        let _ = self.shared.session.send(request);
    }

    fn load_history(&self) {
        self.ask("history", Value::Null, |value| {
            Step::History(History::accept(value))
        });
    }

    /// Leave the turn to the ordinary path.
    fn leave(&mut self, reason: &str) {
        self.mark(reason);
        self.shared.host.verdict(&self.id, false);
        self.request(Request::Cancel {
            turn: self.answer_id.clone(),
        });
        self.stage = Stage::Over;
    }

    fn step(&mut self, step: Step) {
        match step {
            Step::Model(event) => self.model(event),
            Step::Saved(false) => self.unsaved(),
            Step::Begun(begun) => self.begun(begun),
            Step::Undrawn(answer) => self.undrawn(&answer),
            _ if self.stage != Stage::Preparing => {}
            Step::Heard(text, quiet) => self.heard(text, quiet),
            Step::Finished(text) => self.finish(text),
            Step::History(history) => self.loaded(history),
            Step::Guessed(guess) => self.guessed(guess),
            Step::Admitted(admission) => self.admitted(admission),
            Step::Decided(decision) => self.decided(decision),
            Step::Unchanged(unchanged) => {
                if !unchanged {
                    return self.leave("voice_direct_history_changed");
                }
                self.unchanged = true;
                self.release();
            }
            Step::Safe(answer, text) => self.checked(&answer, text),
            Step::Late(true) if self.unchanged && self.handed => {}
            Step::Late(true) if self.unchanged && !matches!(self.first, First::Allowed(_)) => {
                self.say_ready_made();
            }
            Step::Late(decided) if decided || self.decision.is_none() => {
                self.leave("voice_direct_too_late");
            }
            Step::Drop => self.leave("voice_direct_dropped"),
            Step::Unplaced if self.admission.is_none() => {
                self.leave("voice_direct_never_admitted");
            }
            Step::Late(_) | Step::Saved(true) | Step::Unplaced => {}
        }
    }

    fn heard(&mut self, text: String, quiet: bool) {
        if private_shape(&text) {
            return self.leave("voice_direct_private_shape");
        }
        if self.finished || spoken_words(&text).is_empty() {
            return;
        }
        self.text = text;
        self.quiet = quiet;
        self.prepare();
    }

    fn finish(&mut self, text: String) {
        if private_shape(&text) {
            return self.leave("voice_direct_private_shape");
        }
        self.text = text;
        self.finished = true;
        self.beside(async {
            sleep(ADMISSION).await;
            Step::Unplaced
        });
        if self.history.is_some() {
            self.prepare();
            // Usually known before the browser's admission arrives.
            self.decide_early();
        }
    }

    fn loaded(&mut self, history: Result<History, &'static str>) {
        let problem = history.as_ref().err().copied();
        self.history = history.ok();
        if self.history.is_some() {
            self.prepare();
            if self.decision.is_some() {
                self.compare_history();
            } else if self.finished {
                self.decide_early();
            }
        } else if self.reloaded {
            self.leave(problem.unwrap_or("voice_direct_history_unreadable"));
        } else {
            // The previous answer may be saved only while the user speaks.
            self.reloaded = true;
            self.load_history();
        }
    }

    /// Hand the current words to the models. Nothing of it can be heard yet.
    fn prepare(&mut self) {
        if self.history.is_none() || self.text.is_empty() {
            return;
        }
        if self.shared.typed && self.permitted.is_none() {
            return;
        }
        if !self.context_sent && !self.send_context() {
            return self.leave("voice_direct_unknown_mate");
        }
        let (turn, text) = (self.answer_id.clone(), self.text.clone());
        if self.finished {
            if !self.asked {
                self.asked = true;
                self.request(Request::Final { turn, text });
            }
            return;
        }
        let quiet = self.quiet;
        self.request(Request::Partial { turn, text, quiet });
        let guesses = MAX_GUESSES + if quiet { QUIET_GUESSES } else { 0 };
        if !self.guessing
            && self.guesses < guesses
            && self.guessed_words != self.text
            && spoken_words(&self.text).len() >= MIN_GUESS_WORDS
        {
            self.guessing = true;
            self.guesses += 1;
            self.guessed_words.clone_from(&self.text);
            self.decide_early();
        }
    }

    fn send_context(&mut self) -> bool {
        let (category, language) = &self.voice;
        let context = self
            .shared
            .prompt
            .context(category, language, self.history.as_ref());
        let Some(context) = context else { return false };
        self.request(Request::Context {
            turn: self.answer_id.clone(),
            context,
        });
        self.context_sent = true;
        true
    }

    /// Learn the Mate and language early, so the prepared answer has the right
    /// voice. The API reuses the result when the admitted turn is identical.
    fn decide_early(&self) {
        let Some(history) = &self.history else { return };
        let args = json!({
            "utterance": self.text, "history": history.decision_rows(&self.text),
            "previous_category": history.category, "wellbeing_scores": null, "extra": questions(),
        });
        self.ask("decide", args, |value| {
            Step::Guessed(serde_json::from_value(value).ok())
        });
    }

    fn guessed(&mut self, guess: Option<Decision>) {
        self.guessing = false;
        if self.shared.typed {
            return self.typed_decision(guess);
        }
        let Some(guess) = guess else { return };
        // The admitted turn has its own decision, which replaces this guess.
        if self.decision.is_none() && self.revoice(&guess) {
            self.mark("voice_direct_mate_prepared");
        }
        // Words that came meanwhile may be the last ones and need their own guess.
        if self.quiet && !self.finished && self.decision.is_none() {
            self.prepare();
        }
    }

    /// Ask the model about a typed question only now that an answer is permitted.
    fn typed_decision(&mut self, decision: Option<Decision>) {
        if self.permitted.is_some() {
            return;
        }
        let Some(decision) = decision.filter(|decision| decision.permits(true)) else {
            return self.leave("voice_direct_not_permitted");
        };
        self.voice = (decision.category.clone(), decision.language.clone());
        self.permitted = Some(decision.clone());
        self.prepare();
        if self.admission.is_some() {
            self.decided(Some(decision));
        }
    }

    /// Write the answer for another Mate or language; true when that is new.
    fn revoice(&mut self, decision: &Decision) -> bool {
        let voice = (decision.category.clone(), decision.language.clone());
        if voice == self.voice {
            return false;
        }
        let spoken_alike = voice.1 == self.voice.1;
        self.voice = voice;
        self.context_sent = false;
        if spoken_alike && (self.handed || self.wanted || self.silent) {
            // What is being started does not depend on the Mate.
            return false;
        }
        if self.asked {
            self.request(Request::Cancel {
                turn: self.answer_id.clone(),
            });
            self.answer_id.push('+');
            self.asked = false;
            self.first = First::Waiting;
            self.filter = Suggestion::default();
            (self.suggestion, self.picture) = (None, Picture::new(self.shared.typed));
            self.progress = watch::Sender::default();
            (self.wanted, self.handed) = (false, false);
            (self.ready_made, self.silent) = (false, false);
        }
        self.prepare();
        true
    }

    fn admitted(&mut self, admission: Box<Admission>) {
        // A sentence sorted into another chat is answered there, never here.
        if admission.chat != self.shared.chat {
            return self.leave("voice_direct_other_chat");
        }
        if !self.finished || admission.utterance != self.text {
            return self.leave("voice_direct_not_eligible");
        }
        if self.shared.typed {
            if admission.special {
                return self.leave("voice_direct_not_eligible");
            }
            self.admission = Some(admission);
            // Made from the same words and messages; `compare_history` proves that they still hold.
            if let Some(decision) = self.permitted.clone() {
                self.decided(Some(decision));
            }
            return;
        }
        let args = json!({
            "utterance": admission.utterance, "history": admission.history,
            "previous_category": admission.previous_category,
            "wellbeing_scores": admission.wellbeing_scores, "extra": questions(),
        });
        self.admission = Some(admission);
        self.ask("decide", args, |value| {
            Step::Decided(serde_json::from_value(value).ok())
        });
        self.beside(async {
            sleep(DECISION).await;
            Step::Late(false)
        });
    }

    fn decided(&mut self, decision: Option<Decision>) {
        let Some(decision) = decision.filter(|decision| !decision.supportive()) else {
            return self.leave("voice_direct_not_permitted");
        };
        self.mark("voice_direct_decided");
        if self.revoice(&decision) {
            self.mark("voice_direct_context_replaced");
        }
        if self.stage != Stage::Preparing {
            return;
        }
        *self
            .shared
            .voice
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = self.voice.clone();
        // Only the names of the questions, never what was asked.
        for name in decision.refusals(self.shared.typed) {
            self.mark(&format!("voice_direct_refused_by_{name}"));
        }
        if self.admission.as_ref().is_some_and(|turn| turn.special) {
            self.mark("voice_direct_refused_by_special");
        }
        self.decision = Some(decision);
        let wait = if self.shared.typed {
            FIRST_TYPED_WORDS
        } else {
            FIRST_WORDS
        };
        self.beside(async move {
            sleep(wait).await;
            Step::Late(true)
        });
        self.compare_history();
        if self.silent || !(self.may_answer() || self.wanted) {
            // The worker answers this one. Waiting for the model's own sentence would only be silence.
            return self.say_ready_made();
        }
        self.voice_ahead();
        self.release();
    }

    /// The call itself may answer this question, not only hand it over.
    fn may_answer(&self) -> bool {
        self.admission.as_ref().is_some_and(|turn| !turn.special)
            && self
                .decision
                .as_ref()
                .is_some_and(|decision| decision.permits(self.shared.typed))
    }

    fn blank(&self) -> bool {
        self.progress.borrow().text.trim().is_empty()
    }

    /// Stop the model; its late events no longer belong to this turn.
    fn stop_model(&mut self) {
        self.request(Request::Cancel {
            turn: self.answer_id.clone(),
        });
        self.answer_id.push('+');
    }

    /// Say this sentence and leave the answer to the worker.
    fn hand_over(&mut self, sentence: String) {
        self.stop_model();
        self.handed = true;
        self.first = First::Waiting;
        self.progress = watch::Sender::new(Progress {
            text: sentence,
            end: Some(End::Handed),
            ..Progress::default()
        });
        self.check_first();
    }

    /// Never leave a silence: the app's own sentence starts the hand-over.
    fn say_ready_made(&mut self) {
        if self.shared.typed {
            return self.leave("voice_direct_handed_over");
        }
        let sentence = self.shared.prompt.start(&self.voice.1).map(str::to_owned);
        let Some(sentence) = sentence.filter(|_| !self.ready_made) else {
            return self.leave("voice_direct_handed_over");
        };
        self.mark("voice_direct_ready_made");
        self.ready_made = true;
        self.hand_over(sentence);
    }

    /// The model hands over. What it said before the marker is its sentence.
    fn model_hands_over(&mut self) {
        self.mark("voice_direct_model_hands_over");
        if self.shared.typed && self.stage == Stage::Preparing {
            return self.leave("voice_direct_handed_over");
        }
        self.wanted = true;
        if self.stage == Stage::Preparing {
            return self.take_sentence(false);
        }
        self.stop_model();
        self.progress.send_modify(|now| now.end = Some(End::Handed));
        if self.stage == Stage::Speaking {
            self.stage = Stage::Over;
        }
    }

    /// Use the first complete sentence of a hand-over, or its end.
    fn take_sentence(&mut self, ended: bool) {
        let sentence = {
            let now = self.progress.borrow();
            let end = first_cut(&now.text).or(ended.then_some(now.text.len()));
            end.map(|end| now.text[..end].trim().to_owned())
        };
        match sentence {
            Some(sentence) if speakable(&sentence) => self.hand_over(sentence),
            _ if ended => self.nothing_to_say(),
            _ => {}
        }
    }

    /// The model gave no usable words. The language is certain with the decision.
    fn nothing_to_say(&mut self) {
        self.silent = true;
        if self.decision.is_some() {
            self.say_ready_made();
        }
    }

    fn compare_history(&mut self) {
        // Still loading: `loaded` compares it, within the time for the first words.
        let Some(history) = self.history.take() else {
            return;
        };
        let turn = self.id.clone();
        // The context is already with the models; only the identities matter now.
        self.ask("message_ids", Value::Null, move |stored| {
            Step::Unchanged(history.unchanged(&stored, &turn))
        });
    }

    fn model(&mut self, event: Event) {
        let end = match event {
            Event::Route { .. } => return,
            Event::Speculated { .. } => return self.mark("voice_direct_speculated"),
            Event::Selected { turn, early, ahead } if turn == self.answer_id => {
                if early {
                    let host = &self.shared.host;
                    host.mark_past(&self.id, "voice_direct_prepared", ahead);
                }
                return self.mark(if early {
                    "voice_direct_early_reused"
                } else {
                    "voice_direct_selected"
                });
            }
            Event::Delta { turn, text } if turn == self.answer_id => {
                self.write(&text);
                // Longer details may follow the picture of an answer that is only read.
                if !self.shared.typed && self.picture.begun() {
                    self.complete_text();
                }
                if self.stage == Stage::Preparing && self.wanted {
                    let complete = self.progress.borrow().complete;
                    return self.take_sentence(complete);
                }
                if self.stage == Stage::Preparing
                    && self.decision.is_some()
                    && !self.may_answer()
                    && !self.blank()
                {
                    return self.say_ready_made();
                }
                return self.check_first();
            }
            Event::Handoff { turn } if turn == self.answer_id => return self.model_hands_over(),
            Event::Done { turn, route, usage } if turn == self.answer_id => {
                let (rest, picture) = self.picture.finish();
                if picture.is_none() && self.shared.prompt.picture_tokens > 0 {
                    self.mark(if self.picture.begun() {
                        "voice_direct_picture_broken"
                    } else {
                        "voice_direct_picture_left_out"
                    });
                }
                let visible = self.filter.push(&rest);
                self.progress.send_modify(|now| now.text.push_str(&visible));
                self.complete_text();
                match self.shared.models.iter().find(|model| model.id == route) {
                    Some(model) => End::Done {
                        usage: report(model, &self.paid(model, usage)),
                        model: route,
                        suggestion: self.suggestion.take(),
                        picture,
                    },
                    None => End::Broken,
                }
            }
            Event::Failed { turn, .. } if turn == self.answer_id => self.broken(),
            // A replaced answer of this turn.
            _ => return,
        };
        self.end(end);
    }

    /// The model wrote everything that it is going to write.
    fn end(&mut self, end: End) {
        if self.stage == Stage::Preparing && self.wanted {
            return self.take_sentence(true);
        }
        if self.stage == Stage::Preparing && (matches!(end, End::Broken) || self.blank()) {
            return self.nothing_to_say();
        }
        self.progress.send_modify(|now| now.end = Some(end));
        match self.stage {
            Stage::Preparing => self.check_first(),
            // The speech reads the end itself and records the final copy.
            Stage::Speaking => self.stage = Stage::Over,
            Stage::Beginning | Stage::Over => {}
        }
    }

    /// The data of the picture may not hold up the end of its answer.
    fn limit_picture(&self) {
        let answer = self.answer_id.clone();
        self.beside(async move {
            sleep(PICTURE_DATA).await;
            Step::Undrawn(answer)
        });
    }

    fn undrawn(&mut self, answer: &str) {
        if answer != self.answer_id || self.progress.borrow().end.is_some() {
            return;
        }
        self.mark("voice_direct_picture_late");
        let end = self.broken();
        self.stop_model();
        self.end(end);
    }

    /// How an answer ends whose model broke off. A spoken one that only lacks its picture is whole. The provider
    /// gave no report for it, so the person does not pay.
    fn broken(&self) -> End {
        let whole = !self.shared.typed && self.progress.borrow().complete;
        match self.model_in_use().filter(|_| whole) {
            Some(model) => End::Done {
                usage: report(model, &Usage::default()),
                model: model.id.clone(),
                suggestion: self.suggestion.clone(),
                picture: None,
            },
            None => End::Broken,
        }
    }

    /// The first model that answered its warm-up request.
    fn model_in_use(&self) -> Option<&Model> {
        let usable = self
            .shared
            .usable
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let models = &self.shared.models;
        models
            .iter()
            .find(|model| usable.contains(&model.id))
            .or(models.first())
    }

    fn paid(&self, model: &Model, usage: Usage) -> Usage {
        let instruction = self.shared.prompt.picture_tokens;
        if instruction == 0 {
            return usage;
        }
        usage.without_picture(
            instruction,
            self.picture.sizes(),
            model.server != "anthropic",
        )
    }

    /// Add model text to the answer, without the data of its picture.
    fn write(&mut self, text: &str) {
        if self.picture.sizes().1 == 0 {
            self.mark("voice_direct_model_began");
        }
        // The lines around the data stay apart, so each part of the answer has a filter of its own.
        for line in text.split_inclusive('\n') {
            let begun = self.picture.begun();
            let line = self.picture.push(line);
            let mut visible = self.filter.push(&line);
            if !begun && self.picture.begun() {
                self.mark("voice_direct_picture_begun");
                self.limit_picture();
            }
            if self.shared.typed && !begun && self.picture.begun() {
                let (rest, suggestion) = self.filter.finish();
                visible.push_str(&rest);
                self.suggestion = suggestion;
                self.filter = Suggestion::default();
            }
            self.progress.send_modify(|now| now.text.push_str(&visible));
        }
    }

    /// Nothing that is spoken or shown follows any more; the voice need not wait for the rest.
    fn complete_text(&mut self) {
        if self.progress.borrow().complete {
            return;
        }
        let (rest, suggestion) = self.filter.finish();
        self.suggestion = suggestion.or(self.suggestion.take());
        self.progress.send_modify(|now| {
            now.text.push_str(&rest);
            now.complete = true;
        });
    }

    /// Have the first clause checked as soon as it exists.
    fn check_first(&mut self) {
        if self.stage != Stage::Preparing || !matches!(self.first, First::Waiting) {
            return;
        }
        let first = {
            let now = self.progress.borrow();
            match first_cut(&now.text) {
                Some(end) => now.text[..end].to_owned(),
                None if (now.complete || now.end.is_some()) && speakable(&now.text) => {
                    now.text.clone()
                }
                None => return,
            }
        };
        self.mark("voice_direct_first_clause");
        self.first = First::Checking(first.clone());
        let (answer, args) = (
            self.answer_id.clone(),
            json!({"utterance": self.text, "text": first}),
        );
        self.ask("safe", args, move |allowed| {
            Step::Safe(answer, (allowed == Value::Bool(true)).then_some(first))
        });
        self.voice_ahead();
    }

    /// Have the first clause voiced while it is still being checked.
    ///
    /// Only for a turn that may be spoken. The sound stays in the API until
    /// `release`; without it the API throws the sound away unheard.
    fn voice_ahead(&self) {
        let (First::Checking(first), Some(_), Some(decision)) =
            (&self.first, &self.admission, &self.decision)
        else {
            return;
        };
        if self.shared.typed || !(self.handed || self.may_answer()) {
            return;
        }
        let args =
            json!({"mate_id": decision.mate_id, "language": decision.language, "text": first});
        let (host, turn) = (self.shared.host.clone(), self.id.clone());
        tokio::spawn(async move { host.call("voice_ahead", &turn, args).await });
    }

    fn checked(&mut self, answer: &str, text: Option<String>) {
        if answer != self.answer_id {
            return;
        }
        let Some(text) = text else {
            self.mark("voice_direct_first_clause_withheld");
            if self.handed && self.decision.is_some() {
                return self.say_ready_made();
            }
            return self.leave("voice_direct_not_allowed");
        };
        self.mark("voice_direct_first_clause_allowed");
        self.first = First::Allowed(text);
        self.release();
    }

    /// Begin to speak once every condition of the module description holds.
    fn release(&mut self) {
        let (Some(admission), Some(decision), true) =
            (&self.admission, &self.decision, self.unchanged)
        else {
            return;
        };
        let First::Allowed(first) = &self.first else {
            return;
        };
        if !(self.handed || self.may_answer()) {
            return;
        }
        let model = self
            .model_in_use()
            .map_or_else(String::new, |model| model.id.clone());
        let speech = Speech {
            host: self.shared.host.clone(),
            turn: self.id.clone(),
            utterance: admission.utterance.clone(),
            track: json!({"mate_id": decision.mate_id, "language": decision.language,
                          "source_version": admission.source_version}),
            model,
            typed: self.shared.typed,
            progress: self.progress.subscribe(),
        };
        let first = first.clone();
        self.stage = Stage::Beginning;
        let inbox = self.inbox.clone();
        self.speaking = Some(tokio::spawn(async move {
            let begun = speech.begin(&first).await;
            // The turn waits for this step, so its inbox is still open.
            let _ = inbox.send(Step::Begun(begun.then(|| first.clone())));
            if begun {
                speech.follow(first).await;
            }
        }));
    }

    fn begun(&mut self, begun: Option<String>) {
        if begun.is_none() {
            return self.leave("voice_direct_not_begun");
        }
        self.shared.host.verdict(&self.id, true);
        let ended = self.progress.borrow().end.is_some();
        self.stage = if ended { Stage::Over } else { Stage::Speaking };
    }

    /// The question could not be stored: its answer must not go on either.
    fn unsaved(&mut self) {
        self.request(Request::Cancel {
            turn: self.answer_id.clone(),
        });
        match self.stage {
            Stage::Preparing => self.leave("voice_direct_unsaved"),
            Stage::Beginning | Stage::Speaking => {
                self.mark("voice_direct_unsaved");
                self.progress.send_modify(|now| now.end = Some(End::Broken));
                if self.stage == Stage::Speaking {
                    self.stage = Stage::Over;
                }
            }
            Stage::Over => {}
        }
    }
}
