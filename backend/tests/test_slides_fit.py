"""Slide text that does not fit its box is grown, shrunk or split, never cut off."""

from backend.shared.python_utils.slides_fit import fit_deck_text
from backend.shared.python_utils.slides_markup import normalise_slides_markup

THEME = '<theme heading="Arial" body="Arial" background="#031202" foreground="#dfeed5" accent="#75b54b"/>'


def _deck(*slides: str) -> str:
    return f'<deck title="Workshop" aspect="16:9">{THEME}{"".join(slides)}</deck>'


def _items(count: int) -> str:
    return "".join(f"<li>Install the command line tool and run the server setup, part {n}</li>" for n in range(count))


# contract-test: supporting surface=gui.web assertions=slides.fit.text
def test_text_that_fits_is_left_unchanged():
    deck = normalise_slides_markup(_deck(
        '<slide layout="content"><text x="64" y="64" w="1792" h="140" role="title" size="72">Short title</text>'
        '<notes>n</notes></slide>'))
    fitted, report = fit_deck_text(deck)
    assert fitted.markup == deck.markup and not report.changed


# contract-test: supporting surface=gui.web assertions=slides.fit.text
def test_box_grows_into_free_space_before_type_shrinks():
    deck = normalise_slides_markup(_deck(
        '<slide layout="content"><text x="64" y="300" w="800" h="60" role="body" size="40">'
        'A sentence that is a little too long for this narrow box but has room below</text><notes>n</notes></slide>'))
    fitted, report = fit_deck_text(deck)
    assert report.grown == ["s1/e1"] and not report.shrunk
    assert 'size="40"' in fitted.markup and 'h="60"' not in fitted.markup


# contract-test: supporting surface=gui.web assertions=slides.fit.text
def test_title_blocked_by_body_shrinks_to_fit():
    deck = normalise_slides_markup(_deck(
        '<slide layout="content"><text x="64" y="64" w="1792" h="120" role="title" size="72" weight="bold">'
        'Your own private AI assistant: self-host an open alternative</text>'
        '<text x="64" y="220" w="1792" h="200" role="body" size="36">Bring a laptop.</text><notes>n</notes></slide>'))
    fitted, report = fit_deck_text(deck)
    assert report.shrunk == ["s1/e1"] and not report.still_overflowing
    assert 'size="72"' not in fitted.markup


# contract-test: supporting surface=gui.web assertions=slides.fit.text
def test_text_below_the_room_readable_size_is_raised_and_still_fits():
    deck = normalise_slides_markup(_deck(
        '<slide layout="content"><text x="64" y="300" w="1792" h="40" role="body" size="16">'
        'Bring your laptop and an OpenRouter key</text><notes>n</notes></slide>'))
    fitted, report = fit_deck_text(deck)
    assert report.enlarged == ["s1/e1"] and not report.still_overflowing
    assert 'size="24"' in fitted.markup and 'size="16"' not in fitted.markup


# contract-test: supporting surface=gui.web assertions=slides.fit.text
def test_long_list_moves_remaining_items_to_a_continuation_slide():
    deck = normalise_slides_markup(_deck(
        f'<slide layout="content"><text x="64" y="64" w="1792" h="120" role="title" size="64">Prepare</text>'
        f'<text x="64" y="220" w="1000" h="300" role="body" size="36"><ul>{_items(24)}</ul></text>'
        f'<notes>Intro.</notes></slide>'))
    fitted, report = fit_deck_text(deck)
    assert set(report.split) == {"s1/e2"} and fitted.slide_count == 1 + len(report.split)
    assert 'id="s1-c1"' in fitted.markup and "Continued from the previous slide." in fitted.markup
    assert fitted.markup.count("<li>") == 24
    again, second = fit_deck_text(fitted)
    assert again.markup == fitted.markup and not second.changed
    assert normalise_slides_markup(fitted.markup).markup == fitted.markup
