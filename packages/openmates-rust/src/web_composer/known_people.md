# `known_people.txt`: names of well-known people

One lowercased name per line, sorted, letters and digits joined by single blanks. It is compiled into the
client core and looked up on the device (`known_people.rs`); no text is ever sent anywhere for it.

**Source and licence.** Wikidata (<https://www.wikidata.org>), structured data under CC0 1.0
(<https://creativecommons.org/publicdomain/zero/1.0/>), read once through the public query service
(<https://query.wikidata.org>) on 24 December 2026. No attribution is required; this note records the origin.

**Selection**
- humans (`wdt:P31 wd:Q5`) with articles in at least 70 language editions (`wikibase:sitelinks`);
- their English, German and language-neutral labels and their English and German article titles, plus the
  spelling without accents (not for ä, ö, ü, ß);
- only names of two to six words in Latin letters; a name ending in a single letter is left out;
- left out: a name that Wikidata knows for many people, because it is then also a common private name. The limit
  is 5 people, or a fifteenth of the number of languages when that is more;
- single names only from a short list chosen by hand, when nobody else is meant by them ("Einstein", "Mozart").
  Surnames and given names that private people commonly carry are not on it.

When in doubt a name is left out: it is then marked as private, as before.
