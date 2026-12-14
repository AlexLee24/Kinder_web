"""Auto exposure plans for a typical night (CASTOR #63): the telescope's typical delivered FWHM and Lulin's typical
transparency by default, or what the person set for the target (obs.targets.auto_conditions)."""
from datetime import datetime, timezone

import pytest

from app.services.planning import auto_exposure as ae

WHEN = datetime(2026, 12, 20, 15, 0, tzinfo=timezone.utc)


def test_the_defaults_are_each_telescopes_typical_night():
    fwhm, transparency, d = ae.conditions('SLT')
    assert (fwhm, transparency) == (2.3, 0.91) and d == {'fwhm': 2.3, 'transparency': 0.91}
    assert ae.conditions('LOT')[0] == 1.6


@pytest.mark.parametrize('raw, want', [
    ({'fwhm': '1.8', 'transparency': 0.7}, {'fwhm': 1.8, 'transparency': 0.7}),
    ({'fwhm': '', 'transparency': None}, {}),
    ({'fwhm': 40, 'transparency': 1.5}, {}),               # out of range: the defaults
    (None, {}),
])
def test_what_a_person_types_is_kept_only_when_sensible(raw, want):
    assert ae.clean_conditions(raw) == want


def test_worse_conditions_mean_lower_snr():
    args = ('Sloan_r', 30.0, 20.0, 19.5, 300, 3, WHEN)
    typical = ae.snr_for(*args, telescope='SLT', moon=False)
    clear_sharp = ae.snr_for(*args, telescope='SLT', moon=False, cond={'fwhm': 1.4, 'transparency': 1.0})
    cloudy = ae.snr_for(*args, telescope='SLT', moon=False, cond={'transparency': 0.5})
    assert clear_sharp > typical > cloudy


def test_a_plan_says_what_it_assumed():
    out = ae._conditions_out('SLT', {'transparency': 0.8})
    assert out == {'fwhm': 2.3, 'transparency': 0.8, 'default': {'fwhm': 2.3, 'transparency': 0.91}, 'custom': True}
